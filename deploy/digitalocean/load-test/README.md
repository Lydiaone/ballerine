# Load test

`load-test.mjs` plays many people verifying themselves at the same time: each virtual user
creates a verification (the call a product's server makes), then does what the hosted page does
(read the link, agree, upload the ID front, back and selfie, send the document list, hand in), then
waits until the automatic checks (document reading and face match) have finished.

Node 18 or newer, no install step.

## Run it

```sh
API_URL=https://api.example.com/api/v1 \
KYC_URL=https://verify.example.com/api/v1 \
API_KEY=... \
REVIEWER_EMAIL=... REVIEWER_PASSWORD=... \
node load-test.mjs --verifications 50 --concurrency 10 --images ./images \
  --i-know-this-creates-real-cases
```

- `API_URL`: where the server-to-server call goes (`/external/...`). `KYC_URL`: where the page's
  calls go (`/collection-flow/...`). They may be the same. The API key is read from the
  environment only and is never printed.
- `--images`: a folder with `id-front.jpg`, `selfie.jpg` and optionally `id-back.jpg` (`.png` also
  works). Without it the script uses the repo's sample photos (`apps/backoffice-v2/public/images/mock-documents`,
  set 1), which are real pictures of a document and a face. A fake or blank image makes the
  checks finish in a fraction of the time and says little about real load.
- `--timeout-seconds` (default 300): how long to wait for each result. `--max-p95-ms` (default 3000).
- Other than localhost, the script refuses to run without `--i-know-this-creates-real-cases`.
  **Every run on staging or production creates real cases**: end users, documents, stored photos.
  The ids are printed at the end. Delete them afterwards with the product's call, once per `userId`
  from the list: `DELETE $API_URL/external/verifications?userId=<userId>` with the API key.
- `REVIEWER_EMAIL` / `REVIEWER_PASSWORD`: the status call a product uses cannot tell "checks
  running" from "checks done" (both are `submitted`), so the script reads the case as a reviewer
  and waits for it to leave `automatic_checks`. Those reads appear in the audit log as views. The
  login must work with a password alone, so with two-factor sign-in turned on (staging and
  production) use a reviewer made for this test and set `ALLOW_LOGIN_WITHOUT_TWO_FACTOR` only on a
  throwaway stack. Without these two variables the script still runs the whole flow up to the
  hand-in and skips the wait; the result times are then not reported.

Exit code 1 if any verification failed, or the p95 of an end-user step is over `--max-p95-ms`.

## Reading the numbers

| Output | Meaning |
| --- | --- |
| step table | One row per request type. `count` is requests made, `errors` the ones that failed (non-2xx, timeout). p50/p95/max are milliseconds for one request. |
| `create verification`, `result poll` | Server side calls. Shown, but not held to the p95 limit. |
| other steps | What a person's phone waits for. These are held to `--max-p95-ms`. Uploads are the slowest because photos are large. |
| hand-in to result | How long the automatic checks take after the person hands in, including waiting for a free worker. The checks alone take several seconds. |
| start to result | The whole verification, from the create call. |
| throughput | Verifications handed in per second of wall time. |

## What to expect

The expected volume is at most 5,000 verifications a year, a few a day, with short bursts at most.
A sensible target is 20 people at once with p95 under 3 s for every end-user step and every
verification reaching a result. Time to result may grow with concurrency, because the checks queue
up behind each other; it only has to stay well inside the person's patience (they see a "we are
checking" screen) and the `--timeout-seconds`.

Suggested runs on staging: 5 verifications at concurrency 2 first, to see that everything works,
then 40 at 10, then 60 at 20.

## Running against a local stack

`docker-compose.load-test.yml` runs a stack of its own next to others (own ports, subnet and
container names). From the repo root:

```sh
export SESSION_SECRET=$(openssl rand -hex 32) MAGIC_LINK_AUTH_JWT_SECRET=$(openssl rand -hex 32) HASHING_KEY_SECRET=
COMPOSE="docker compose -p kycload --project-directory deploy -f deploy/docker-compose.yml \
  -f deploy/local-demo/docker-compose.local-demo.yml -f deploy/digitalocean/load-test/docker-compose.load-test.yml"
$COMPOSE up -d --no-build ballerine-postgres ballerine-workflow-service verification-service unified-api-stub
# Wait for: curl http://127.0.0.1:3105/api/v1/_health/ready  (204; about 5 minutes the first time)
API_URL=http://127.0.0.1:3105/api/v1 API_KEY=secret REVIEWER_EMAIL=admin@admin.com REVIEWER_PASSWORD=admin \
  node deploy/digitalocean/load-test/load-test.mjs --verifications 40 --concurrency 10
$COMPOSE down -v
```

`secret` and `admin@admin.com` / `admin` are the demo's values from `deploy/.env` and the demo seed.
