# Verification service

Reads identity documents and compares faces. It is a small, stateless HTTP service that the
backend (`services/workflows-service`) calls; it is not reachable by end users.

| Endpoint | Input (multipart) | Result |
|---|---|---|
| `POST /v1/documents/read` | `image` (front or only page), optional `back` | Identity data from the MRZ or barcode, printed text, cross-checks, whether a portrait was found |
| `POST /v1/faces/match` | `selfie`, `document` | Similarity of the selfie to the document portrait, and a decision: `match`, `review`, `no-match` or `unusable` |
| `GET /health` | | Liveness probe, no token |

Both `POST` endpoints require `Authorization: Bearer $VERIFICATION_API_TOKEN`; the token is
checked before any of the request body is read. Images must be JPEG, PNG or WebP, at most 12 MB
and 25 megapixels each. Oversized uploads get `413`, unusable images `422`.

Results are for the backend and reviewers only. Do not return the similarity or the decision
to the person being verified: it would let an attacker tune their attempts.

## What it does

- **Machine-readable zone** (passports, most ID cards): read with FastMRZ. `valid` means the
  reading passes the format and every check digit. FastMRZ may correct characters it is unsure
  of to reach that, so `valid` is a statement about the reading, not proof that nothing on the
  document was altered.
- **Cross-checks**: check digits protect the document number, birth date and expiry date only.
  Names are compared with the printed text of both sides. Issuing country, nationality and sex
  are returned unchecked.
- **Barcodes**: PDF417 (North American licences, parsed as AAMVA) and QR codes, with zxing-cpp.
- **Printed text**: RapidOCR (PP-OCR models). Returned as lines; it is not mapped to fields,
  because that needs per-country knowledge of each document layout.
- **Face match**: YuNet finds and aligns the face, AuraFace v1 compares. A photo that arrives
  sideways or upside down is turned first, when the face detector is confident of the turned
  face. A face the detector is unsure of (cut off, badly lit, possibly turned) is flagged, and
  such a comparison ends in `review`, never in `match` or `no-match`.

## What it does not do

- It does not judge whether a document is genuine.
- It does not detect spoofing: a photo of a photo, a replayed video, a deepfake.
- The face-match thresholds (`FACE_PASS_THRESHOLD`, `FACE_REVIEW_THRESHOLD`) are starting
  values, not calibrated on real selfie and document pairs. Responses say `"calibrated": false`
  until `FACE_THRESHOLDS_CALIBRATED=true` is set. A caller must not approve anyone automatically
  on a `match` while that is false.
- Documents with neither an MRZ nor an AAMVA barcode give printed text only, no identity fields.
- Only faces are corrected for orientation; the MRZ and text readers expect an upright document.
- Older AAMVA barcode versions (before version 4) store names differently and are not parsed
  fully.

## Measuring it on your own photos

`app/measure.py` runs a folder of test photos through the face match and the document reader
and reports how often each is wrong: same person not matched, different people matched, at
every threshold, and how many documents were read correctly. Use it to choose
`FACE_PASS_THRESHOLD` and `FACE_REVIEW_THRESHOLD` before setting
`FACE_THRESHOLDS_CALIBRATED=true`.

One folder per person, holding `document.jpg` (and `document_back.jpg`), one or more
`selfie*.jpg`, and optionally `expected.json` with what the document says (`surname`,
`givenNames`, `birthDate`, `expiryDate`, `documentNumber`, `sex`, `nationality`,
`issuingCountry`).

```sh
docker run --rm --network none -v /path/to/photos:/data:ro lydia-verification:local \
  python -m app.measure /data --target-fmr 0.001
```

The container has no network; the photos are mounted read-only and nothing is kept. The report
offers thresholds only when the set is large enough to back the target: showing that different
people are matched in at most 1 of 1,000 comparisons takes about 3,000 such comparisons without
a false match, which is what about 60 people give (each selfie against every other document).

## Licences

Everything shipped is permissively licensed. Three things to keep that way:

- **Face models**: only `glintr100.onnx` is taken from the AuraFace repository. The other files
  there are InsightFace models, which are for non-commercial research only.
- **FastMRZ** must stay at 3.1.1 or later (earlier versions are AGPL-3.0) and is installed
  without dependencies, because it lists PyMuPDF (AGPL-3.0), which it only uses for PDF input.
  The image build fails if PyMuPDF is present.
- **Model files** are pinned by SHA-256 in `scripts/fetch_models.py`.

Only the top-level Python packages are pinned by version. Pinning every package by hash, and
the base image by digest, is still to do.

## Privacy and deployment

- Images and results are never logged, and nothing is kept after a request. The access log
  records the caller's address, the path and the status; an internal error logs a stack trace.
- Uploads over 1 MB pass through a temporary file under `/tmp` while the request is handled.
  Mount `/tmp` as a memory-backed tmpfs with a size limit, as the local demo does; with that the
  rest of the file system can be read-only. Without a writable `/tmp` such uploads fail.
- The container runs as a non-root user and needs no capabilities.
- It needs no outbound network access, and deployments should deny it. The model runtime's
  telemetry is switched off by environment variable and again in code, but a network rule is
  the control to rely on.
- Set memory and process limits on the container; requests are limited to 16 at a time.

## Run and test

```sh
deploy/local-demo/run.sh verification
```

```sh
docker build --target dev -t lydia-verification:dev services/verification-service
docker run --rm lydia-verification:dev python -m pytest -q -p no:cacheprovider tests
```
