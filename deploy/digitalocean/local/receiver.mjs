// Stands in for the product's server in the local rehearsal: takes the signed verification
// results the backend sends, checks each signature the way a product should, and prints one line
// per message (rehearse.sh results shows them).
//
// What a product's server should do with each message: check the signature over the body's raw
// bytes and refuse old messages. A message it has already taken (the same
// X-Verification-Event-Id again: a retry, or a replay) gets a 2xx answer, so it is not sent
// again, but is not acted on twice.
//
// The signing secret is read from /secret/signing-secret on every message, so a new one
// (kyc-setup new-signing-secret) applies at once.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

// Older than this, a message could be a replay: products should refuse it.
const MAX_AGE_SECONDS = 300;
// Results are small; anything bigger is not one.
const MAX_BODY_BYTES = 64 * 1024;
// Event ids already taken. The backend retries a message for about a day (each try signed
// afresh, so the age check does not catch it), so ids are kept for two days: a repeat in that
// time is a retry of one already handled, or a replay. A real product keeps them in its database.
const KEEP_IDS_SECONDS = 2 * 24 * 60 * 60;
const seen = new Map();

const secret = () => {
  try {
    return readFileSync('/secret/signing-secret', 'utf8').trim();
  } catch {
    return '';
  }
};

// The header is `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<seconds>.<body>">`.
const check = (header, body, eventId) => {
  const parts = Object.fromEntries(
    String(header ?? '')
      .split(',')
      .map(part => part.split('=', 2)),
  );
  const seconds = Number(parts.t);

  if (!Number.isInteger(seconds) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? '')) return 'NO SIGNATURE';

  const key = secret();

  if (!key) return 'NO SECRET TO CHECK WITH';

  const expected = createHmac('sha256', key).update(`${seconds}.`).update(body).digest();

  if (!timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'))) return 'BAD SIGNATURE';

  const now = Date.now() / 1000;

  if (Math.abs(now - seconds) > MAX_AGE_SECONDS) return 'TOO OLD';

  for (const [id, at] of seen) if (now - at > KEEP_IDS_SECONDS) seen.delete(id);

  if (eventId) {
    if (seen.has(eventId)) return 'already taken';

    seen.set(eventId, now);
  }

  return 'signature ok';
};

createServer((request, response) => {
  const chunks = [];
  let size = 0;
  let tooBig = false;

  request.on('data', chunk => {
    if (tooBig) return;

    size += chunk.length;

    if (size > MAX_BODY_BYTES) {
      tooBig = true;
      // Answered first, then the connection is closed: the rest is never read.
      response.writeHead(413, { Connection: 'close' }).end(() => request.destroy());
    } else {
      chunks.push(chunk);
    }
  });
  request.on('end', () => {
    if (tooBig) return;

    const raw = Buffer.concat(chunks);
    const verdict = check(
      request.headers['x-verification-signature'],
      raw,
      request.headers['x-verification-event-id'],
    );
    const body = raw.toString('utf8');
    let summary = body.slice(0, 300);

    try {
      const message = JSON.parse(body);
      const verification = message.verification ?? message.data ?? {};

      // What the person is asked to do again, when new photos are wanted.
      const retake = (Array.isArray(verification.retake) ? verification.retake : [])
        .map(({ document, reason }) => `${document}: ${reason ?? 'no reason given'}`)
        .join(' | ');

      summary = `${message.type ?? message.event ?? 'message'}: verification ${
        verification.id ?? '?'
      } is ${verification.status ?? '?'}${retake && ` (${retake})`}`;
    } catch {
      // Not JSON: shown as it came.
    }

    console.log(`${new Date().toISOString()}  ${verdict.padEnd(12)}  ${summary}`);
    const accepted = verdict === 'signature ok' || verdict === 'already taken';

    response.writeHead(accepted ? 200 : 401).end();
  });
}).listen(9000, () => console.log('Waiting for results on port 9000.'));
