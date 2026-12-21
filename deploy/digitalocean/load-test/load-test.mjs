#!/usr/bin/env node
// Load test for the KYC verification backend. No dependencies; needs Node 18 or newer.
//
//   API_URL=https://api.example.com/api/v1 KYC_URL=https://verify.example.com/api/v1 API_KEY=... \
//     node load-test.mjs --verifications 50 --concurrency 10 --images ./images
//
// Each virtual user creates a verification (server to server, API_URL), does what the hosted
// page does (KYC_URL), hands in, and waits for the automatic checks to finish.
// Options: --timeout-seconds 300  --max-p95-ms 3000  --i-know-this-creates-real-cases
// Environment: API_URL, KYC_URL (default: API_URL), API_KEY, and for the wait for the result
// REVIEWER_EMAIL and REVIEWER_PASSWORD (a reviewer's login; see README.md).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const REQUEST_TIMEOUT_MS = 30_000;
const CONSENT_VERSION = 'load-test';
const HERE = dirname(fileURLToPath(import.meta.url));
// Used when --images is not given: the sample photos the repo ships for the Back Office mocks.
const REPO_SAMPLES = resolve(HERE, '../../../apps/backoffice-v2/public/images/mock-documents');

const fail = message => {
  console.error(message);
  process.exit(2);
};

// ---- Options ----
const parseArgs = argv => {
  const options = {
    verifications: 10,
    concurrency: 2,
    images: undefined,
    timeoutSeconds: 300,
    maxP95Ms: 3000,
    allowRemote: false,
  };
  const numeric = {
    '--verifications': 'verifications',
    '--concurrency': 'concurrency',
    '--timeout-seconds': 'timeoutSeconds',
    '--max-p95-ms': 'maxP95Ms',
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];

    if (flag === '--i-know-this-creates-real-cases') {
      options.allowRemote = true;
    } else if (flag === '--images') {
      options.images = argv[++i];
      if (!options.images) fail('--images needs a folder.');
    } else if (numeric[flag]) {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) fail(`${flag} needs a positive number.`);
      options[numeric[flag]] = value;
    } else {
      fail(`Unknown option: ${flag}`);
    }
  }

  return options;
};

const options = parseArgs(process.argv.slice(2));
const API_URL = (process.env.API_URL ?? '').replace(/\/+$/, '');
const KYC_URL = (process.env.KYC_URL ?? API_URL).replace(/\/+$/, '');
const API_KEY = process.env.API_KEY ?? '';
const REVIEWER_EMAIL = process.env.REVIEWER_EMAIL ?? '';
const REVIEWER_PASSWORD = process.env.REVIEWER_PASSWORD ?? '';

if (!API_URL || !API_KEY) fail('Set API_URL and API_KEY (and KYC_URL if it differs from API_URL).');

// ---- Refuse anything but this machine unless told otherwise ----
const isLocal = url => {
  try {
    const { hostname } = new URL(url);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return fail(`Not a URL: ${url}`);
  }
};

if (!isLocal(API_URL) || !isLocal(KYC_URL)) {
  if (!options.allowRemote) {
    fail(
      'API_URL or KYC_URL is not localhost. Each run creates real cases there. ' +
        'Pass --i-know-this-creates-real-cases to go on.',
    );
  }
  console.warn(
    'WARNING: this run creates real verification cases (end users, documents, photos) at\n' +
      `  ${API_URL}\n  ${KYC_URL}\nThey stay there until deleted; their ids are printed at the end.\n`,
  );
}

// ---- Images ----
const loadImages = () => {
  const dir = options.images ? resolve(options.images) : undefined;
  const find = (names, label, required) => {
    for (const name of names) {
      const path = join(dir, name);
      if (existsSync(path)) return { path, name };
    }
    if (required) fail(`${label} not found in ${dir} (looked for ${names.join(', ')}).`);
    return undefined;
  };
  const read = (file, fallbackName) => {
    if (!file) return undefined;
    const name = file.name ?? fallbackName;
    const type = name.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return { bytes: readFileSync(file.path), type, name };
  };

  if (dir) {
    const stems = stem => [`${stem}.jpg`, `${stem}.jpeg`, `${stem}.png`];
    return {
      source: dir,
      front: read(find(stems('id-front'), 'id-front.jpg', true)),
      back: read(find(stems('id-back'), 'id-back.jpg', false)),
      selfie: read(find(stems('selfie'), 'selfie.jpg', true)),
    };
  }

  const sample = name => ({ path: join(REPO_SAMPLES, name), name });
  const files = ['set_1_doc_front.png', 'set_1_doc_back.png', 'set_1_selfie.png'];
  if (!files.every(name => existsSync(join(REPO_SAMPLES, name)))) {
    fail(`No --images given and the repo's sample photos are missing in ${REPO_SAMPLES}.`);
  }

  return {
    source: `${REPO_SAMPLES} (the repo's sample photos, set_1)`,
    front: read(sample(files[0])),
    back: read(sample(files[1])),
    selfie: read(sample(files[2])),
  };
};

const images = loadImages();

// ---- Requests and measurements ----
const steps = new Map(); // step name -> { times: [], errors: 0 }
const errorSamples = [];
const secrets = new Set([API_KEY, REVIEWER_PASSWORD].filter(Boolean));

const stepStats = name => {
  if (!steps.has(name)) steps.set(name, { times: [], errors: 0 });
  return steps.get(name);
};

// Keeps tokens and keys out of anything that is printed.
const scrub = text => {
  let out = String(text);
  for (const secret of secrets) out = out.split(secret).join('***');
  return out.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');
};

const sampleError = (step, status, body) => {
  if (errorSamples.filter(sample => sample.step === step).length >= 3) return;
  errorSamples.push({ step, status, body: scrub(body).slice(0, 200) });
};

// One timed request. Records the time under `step`; returns { ok, status, text, json }.
const call = async (step, url, init = {}) => {
  const started = performance.now();
  let status = 0;
  let text = '';

  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    status = response.status;
    text = await response.text();
  } catch (error) {
    text = `${error?.name ?? 'Error'}: ${error?.cause?.code ?? error?.message ?? error}`;
  }

  const ms = performance.now() - started;
  const ok = status >= 200 && status < 300;
  const stats = stepStats(step);
  stats.times.push(ms);

  if (!ok) {
    stats.errors++;
    sampleError(step, status, text);
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON; leave undefined.
  }

  return { ok, status, text, json };
};

const bearer = token => ({ Authorization: `Bearer ${token}` });
const jsonHeaders = token => ({ ...bearer(token), 'Content-Type': 'application/json' });

// ---- The reviewer's login, used only to see when the automatic checks are over ----
let reviewerCookie = '';

const reviewerLogin = async () => {
  const response = await fetch(`${API_URL}/internal/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: REVIEWER_EMAIL, password: REVIEWER_PASSWORD }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    fail(`Reviewer login failed (HTTP ${response.status}). Without a login the wait for the result is skipped.`);
  }

  const raw = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''];
  // Keep name=value of each cookie, drop its attributes.
  reviewerCookie = raw
    .flatMap(line => line.split(/,(?=\s*[^;,=\s]+=)/))
    .map(cookie => cookie.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
};

// ---- One virtual user ----
const results = [];

const upload = async (token, endUserId, category, type, documentType, documentVariant, image) => {
  const form = new FormData();
  form.append('file', new Blob([image.bytes], { type: image.type }), image.name);
  form.append('category', category);
  form.append('type', type);
  form.append('issuingVersion', JSON.stringify('1'));
  form.append('issuingCountry', 'ZZ');
  form.append('version', '1');
  form.append('status', 'provided');
  form.append('properties', '{}');
  form.append('endUserId', endUserId);
  form.append('documentType', documentType);
  form.append('documentVariant', documentVariant);
  form.append('page', '1');

  const created = await call('upload photo', `${KYC_URL}/collection-flow/documents`, {
    method: 'POST',
    headers: bearer(token),
    body: form,
  });
  if (!created.ok) return undefined;

  // The page reads the document back to learn the id of the stored file.
  const read = await call('read photo', `${KYC_URL}/collection-flow/documents/${created.json?.id}`, {
    headers: bearer(token),
  });

  return read.json?.files?.[0]?.fileId;
};

const runUser = async number => {
  const run = { number, userId: `loadtest-${runId}-${number}`, caseId: '', endUserId: '' };
  results.push(run);
  const started = performance.now();
  const stop = reason => {
    run.failed = reason;
    return run;
  };

  const created = await call('create verification', `${API_URL}/external/verifications`, {
    method: 'POST',
    headers: jsonHeaders(API_KEY),
    body: JSON.stringify({ userId: run.userId, firstName: 'Load', lastName: `Test${number}` }),
  });
  run.caseId = created.json?.id ?? '';
  const token = /#t=([^&]+)/.exec(created.json?.link ?? '')?.[1];
  if (!created.ok || !token) return stop('create verification');
  secrets.add(token);

  // What the page does, in its order: read the link, agree, read the person, upload, list, hand in.
  const link = await call('read link', `${KYC_URL}/collection-flow/link`, { headers: bearer(token) });
  if (!link.ok) return stop('read link');

  const consent = await call('consent', `${KYC_URL}/collection-flow/consent`, {
    method: 'POST',
    headers: jsonHeaders(token),
    body: JSON.stringify({ version: CONSENT_VERSION }),
  });
  if (!consent.ok) return stop('consent');

  const person = await call('read person', `${KYC_URL}/collection-flow/user`, { headers: bearer(token) });
  run.endUserId = person.json?.id ?? '';
  if (!person.ok || !run.endUserId) return stop('read person');

  // The page uploads all photos at the same time.
  const pages = [
    ['front', 'id_card', 'id_card_front', 'document', 'front', images.front],
    ['selfie', 'selfie', 'selfie', 'selfie', 'other', images.selfie],
    ...(images.back ? [['back', 'id_card', 'id_card_back', 'document', 'back', images.back]] : []),
  ];
  const fileIds = await Promise.all(
    pages.map(([, ...fields]) => upload(token, run.endUserId, ...fields)),
  );
  if (fileIds.some(id => !id)) return stop('upload photos');

  // The selfie is a page of the first document.
  const list = await call('send document list', `${KYC_URL}/collection-flow/sync/context`, {
    method: 'PATCH',
    headers: jsonHeaders(token),
    body: JSON.stringify({
      context: {
        documents: [
          {
            category: 'id_card',
            type: 'id_card',
            issuer: { country: 'ZZ' },
            issuingVersion: 1,
            version: 1,
            properties: {},
            metadata: {},
            pages: pages.map(([side], index) => ({
              ballerineFileId: fileIds[index],
              metadata: { side },
            })),
          },
        ],
      },
    }),
  });
  if (!list.ok) return stop('send document list');

  const submit = await call('hand in', `${KYC_URL}/collection-flow/submit`, {
    method: 'POST',
    headers: bearer(token),
  });
  if (!submit.ok) return stop('hand in');
  run.handedInAt = performance.now();

  if (!reviewerCookie) return run;

  // Wait for the automatic checks: the case leaves "automatic_checks" when they are done.
  const deadline = started + options.timeoutSeconds * 1000;
  let delay = 500;
  while (performance.now() < deadline) {
    const poll = await call('result poll', `${API_URL}/internal/workflows/${run.caseId}`, {
      headers: { Cookie: reviewerCookie },
    });
    if (poll.ok && poll.json?.state && poll.json.state !== 'automatic_checks') {
      run.state = poll.json.state;
      run.toResultMs = performance.now() - run.handedInAt;
      run.totalMs = performance.now() - started;
      return run;
    }
    await new Promise(done => setTimeout(done, delay));
    delay = Math.min(delay * 1.5, 5000);
  }

  return stop(`no result after ${options.timeoutSeconds} s`);
};

// ---- Run ----
const runId = Date.now().toString(36);
const percentile = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN;
const fmt = value => (Number.isNaN(value) ? '-' : String(Math.round(value)));

console.log(`Images: ${images.source}${images.back ? '' : ' (no back side)'}`);
console.log(
  `Run ${runId}: ${options.verifications} verifications, concurrency ${options.concurrency}, ` +
    `API ${API_URL}, pages ${KYC_URL}`,
);
if (REVIEWER_EMAIL && REVIEWER_PASSWORD) {
  await reviewerLogin();
} else {
  console.log('REVIEWER_EMAIL/REVIEWER_PASSWORD not set: the wait for the automatic checks is skipped.');
}

const wallStart = performance.now();
let next = 1;
const worker = async () => {
  while (next <= options.verifications) {
    const number = next++;
    try {
      await runUser(number);
    } catch (error) {
      const run = results.find(entry => entry.number === number);
      if (run) run.failed = `unexpected: ${scrub(error?.message ?? error)}`;
    }
  }
};
await Promise.all(Array.from({ length: Math.min(options.concurrency, options.verifications) }, worker));
const wallSeconds = (performance.now() - wallStart) / 1000;

// ---- Report ----
const SERVER_STEPS = new Set(['create verification', 'result poll']);
const rows = [...steps.entries()];
const line = (name, count, errors, p50, p95, max) =>
  `${name.padEnd(22)}${String(count).padStart(7)}${String(errors).padStart(8)}` +
  `${p50.padStart(9)}${p95.padStart(9)}${max.padStart(9)}`;

console.log('\n' + line('step', 'count', 'errors', 'p50 ms', 'p95 ms', 'max ms'));
let slow = false;
for (const [name, { times, errors }] of rows) {
  const sorted = [...times].sort((a, b) => a - b);
  const p95 = percentile(sorted, 95);
  const over = !SERVER_STEPS.has(name) && p95 > options.maxP95Ms;
  if (over) slow = true;
  console.log(
    line(name, times.length, errors, fmt(percentile(sorted, 50)), fmt(p95), fmt(sorted.at(-1) ?? NaN)) +
      (over ? '  <- over limit' : ''),
  );
}

const failed = results.filter(run => run.failed);
const done = results.filter(run => run.toResultMs !== undefined);
const handedIn = results.filter(run => run.handedInAt !== undefined);

console.log(`\nVerifications: ${results.length}, handed in: ${handedIn.length}, failed: ${failed.length}`);
console.log(`Wall time: ${wallSeconds.toFixed(1)} s, throughput: ${(handedIn.length / wallSeconds).toFixed(2)} handed in/s`);

if (reviewerCookie) {
  const toResult = done.map(run => run.toResultMs).sort((a, b) => a - b);
  const total = done.map(run => run.totalMs).sort((a, b) => a - b);
  console.log('\nTime to result (ms)     count      p50      p95      max');
  const resultLine = (name, sorted) =>
    `${name.padEnd(22)}${String(sorted.length).padStart(7)}${fmt(percentile(sorted, 50)).padStart(9)}` +
    `${fmt(percentile(sorted, 95)).padStart(9)}${fmt(sorted.at(-1) ?? NaN).padStart(9)}`;
  console.log(resultLine('hand-in to result', toResult));
  console.log(resultLine('start to result', total));
  const byState = {};
  for (const run of done) byState[run.state] = (byState[run.state] ?? 0) + 1;
  console.log(`Case states after the checks: ${JSON.stringify(byState)}`);
}

if (errorSamples.length) {
  console.log('\nError samples (status, first 200 characters of the answer):');
  for (const sample of errorSamples) console.log(`  ${sample.step}: HTTP ${sample.status || 'none'} ${JSON.stringify(sample.body)}`);
}
if (failed.length) {
  console.log('\nFailed verifications:');
  for (const run of failed.slice(0, 20)) console.log(`  #${run.number}: ${run.failed}`);
}

console.log('\nCreated (to clean up; DELETE /external/verifications?userId=<userId> removes a person and their cases):');
console.log('userId\tcaseId\tendUserId');
for (const run of results) console.log(`${run.userId}\t${run.caseId || '-'}\t${run.endUserId || '-'}`);

if (slow) console.log(`\nAn end-user step has a p95 over ${options.maxP95Ms} ms.`);
process.exit(failed.length || slow ? 1 : 0);
