# Running the KYC system on DigitalOcean

How the KYC system runs in staging and production: what is where, how to set up a new
environment, how releases reach it, and how backups are made and restored.

## What runs where

One droplet per environment runs four containers (see [docker-compose.yml](docker-compose.yml)):

| Container | What it does | Reachable from |
| --- | --- | --- |
| `web` (Caddy) | HTTPS for the three addresses below, Let's Encrypt certificates, the verification page's files | the internet, ports 80 and 443 |
| `backend` | the API, the Back Office's API and the verification flow | `web` only |
| `verification` | document reading and face match | `backend` only; it has no internet access |
| `backoffice` | the Back Office's files | `web` only |

Outside the droplet, all private to the environment:

- **Managed PostgreSQL 17**, reachable only from the droplet over the private network.
- **Spaces bucket for photos.** The backend encrypts every photo before storing it. Versioned, so a deleted or overwritten photo can be recovered for 30 days.
- **Spaces bucket for database backups.** Encrypted dumps, kept 35 days.

The three addresses each pass on only their own part of the API ([Caddyfile](Caddyfile)):

| Address | Serves | API paths passed on |
| --- | --- | --- |
| `KYC_DOMAIN`, e.g. verify.example.com | the verification page that people open from their link | `/api/v1/collection-flow/*` |
| `BACKOFFICE_DOMAIN`, e.g. review.example.com | the Back Office, for reviewers | the parts it calls: `internal`, `case-management`, `metrics`, `external`. Can be limited to office addresses |
| `API_DOMAIN`, e.g. api.example.com | your servers creating verifications | `/api/v1/external/*`, and the health check. Can be limited to your servers' addresses |

The API documentation is not reachable on any of them. On the Back Office address, Caddy refuses
any change (anything but a read) sent from another page, by its `Origin` header: reviewers' sessions
are cookies, and this stops other sites, and your other subdomains, from acting for them.

The allow lists are `BACKOFFICE_ALLOWED_IPS` and `API_ALLOWED_IPS` in `/opt/kyc/release.conf`
(space-separated address ranges). The Back Office itself calls the server API (`external`), so
narrowing `API_ALLOWED_IPS` only closes the server API to others if `BACKOFFICE_ALLOWED_IPS` is
narrowed too. After editing release.conf, run `sudo -u deploy /opt/kyc/bin/deploy.sh apply`.

## Setting up an environment

Do this for staging first, then for production. The two share nothing: not keys, not
secrets, not data.

1. **Create the infrastructure** with Terraform, as described in
   [terraform/README-terraform.md](terraform/README-terraform.md). This makes the droplet, the
   database, both buckets with their own keys, the firewall, the alerts and the uptime checks.
   The droplet sets itself up on first boot (Docker, users, SSH hardening, backup timer).

2. **Point DNS** for the three addresses at `terraform output reserved_ip`, unless Terraform
   manages your DNS zone.

3. **Give the app's database user its database.** On PostgreSQL 15 and later, a new user can't
   create tables. From the droplet, run once, connected as the admin user
   (`terraform output -raw database_admin_private_uri`):
   `ALTER DATABASE kyc OWNER TO kyc_app;`
   For example: `docker run --rm -it postgres:17 psql "<admin uri, with /kyc instead of /defaultdb>"`.

4. **Make the backup key pair**, once for both environments, on a trusted computer, not a server:

   ```sh
   openssl req -x509 -newkey rsa:4096 -nodes -days 3650 -subj /CN=kyc-backups \
     -keyout backup-private.pem -out backup-recipient.pem
   ```

   `backup-recipient.pem` goes on the servers. It can only lock backups, not open them.
   `backup-private.pem` opens every backup. Store it offline, in at least two places that two
   different people control (for example a password manager and a sealed envelope in a safe).
   Then delete it from the computer you made it on.

5. **Write the secrets.** SSH to the droplet as `ops`, then:

   ```sh
   sudo /opt/kyc/bin/make-secrets.sh
   sudoedit /opt/kyc/secrets/backend.env    # fill in every CHANGE_ME from terraform output
   sudoedit /opt/kyc/secrets/backup.env
   sudo install -m 640 -g deploy /dev/stdin /opt/kyc/secrets/backup-recipient.pem < backup-recipient.pem
   ```

   The script generates every random secret. **Copy the `FILE_ENCRYPTION_KEYS` line from
   `backend.env` into the offline record next to the backup key.** Without it, every stored
   photo is unreadable. The backups don't contain it: they only contain the database.

6. **Let the server pull images.** If the images in GitHub's registry are private, log in once
   as the deploy user with a GitHub token that can only read packages:
   `sudo -u deploy docker login ghcr.io -u <github user>`.

7. **Deploy a release** (next section). Then set up the product once, and add the first
   reviewers (see "The product's setup" and "Reviewer accounts").

8. **Set up the pipeline's access**, so later releases deploy themselves:
   - Make an SSH key pair for the pipeline, and set its public half as Terraform's
     `ci_deploy_public_key`. That key can only run `deploy.sh`: deploy a release, roll back, or
     show the status. It cannot open a shell.
   - Make a DigitalOcean token that can only read and update firewalls. The pipeline uses it to
     open SSH for its own address during a deploy, and closes it again afterwards.
   - In GitHub, under Settings > Environments, create `staging` and `production`, with the
     secrets and variables listed at the top of
     [.github/workflows/kyc-release.yml](../../.github/workflows/kyc-release.yml). Give
     `production` required reviewers, and limit both to deployments from the `dev` branch.
   - A DigitalOcean token can't be limited to one firewall. Keep production in its own
     DigitalOcean team, so staging's token can't change production's firewall.
   - Disable upstream Ballerine's workflows in this repository (Actions > each workflow >
     Disable workflow): several run on pushes to `dev`, publish their own images under your
     account, and target infrastructure you don't own. Keep only `KYC release`.

## Releases

A release is a commit. The pipeline ([kyc-release.yml](../../.github/workflows/kyc-release.yml))
runs on every push to `dev`:

1. It runs the backend, verification service and verification page tests.
2. It builds three images from the commit, labelled with it, and pushes them to GitHub's
   registry: `kyc-backend`, `kyc-verification` and `kyc-web`. It notes each image's digest.
3. It deploys to staging and runs [bin/smoke-check.sh](bin/smoke-check.sh) from outside.
4. It waits for approval in GitHub, then deploys to production and checks it the same way.

Both deploys name the images by digest, so the approved images are the ones that run, even if
someone pushes the same tag again in between.

On the server, [bin/deploy.sh](bin/deploy.sh) does the work:

1. It pulls the images by digest and refuses any whose label names another commit.
2. It takes the compose file and scripts from that release's web image, so they always match.
3. It starts the release and waits until every container is healthy.
4. It checks the three addresses.
5. If anything fails, it starts the previous release again.

From an `ops` session you can run it as the deploy user:

```sh
sudo -u deploy /opt/kyc/bin/deploy.sh status
sudo -u deploy /opt/kyc/bin/deploy.sh apply
sudo -u deploy /opt/kyc/bin/deploy.sh <commit> <web digest> <backend digest> <verification digest>
```

Rolling back is a separate command, in its own block so it isn't run by accident:

```sh
sudo -u deploy /opt/kyc/bin/deploy.sh rollback
```

**Database migrations aren't rolled back.** They run when the backend starts. Write each one so
the release before it still works with the database: add columns and tables in one release,
and stop using old ones before dropping them in a later one.

## The product's setup

A new database has no product, no verification workflow and no API key. Make them once per
environment, with the backend's own command (never with the demo seed, which makes accounts with
known passwords):

```sh
sudo -u deploy docker exec -it kyc-backend-1 node dist/scripts/kyc-setup.js init --name "Example App" --webhook-url https://api.example.com/kyc/results
```

It prints the product's API key and the secret its results are signed with, once. Put them
straight into the product server's own secret settings. Results are posted to the webhook address
as `verification.status_changed` messages, with an `X-Verification-Signature` header of the form
`t=<seconds>,v1=<hex>`: the HMAC-SHA256 of `<seconds>.<body>` with that secret. The product
should check it over the body's raw bytes, and refuse messages older than a few minutes. Each
message has an `X-Verification-Event-Id`: a message with an id the product has already taken is a
retry or a replay, so it should answer it with 2xx without acting on it again. Failed messages are
retried for about a day, so the product keeps the ids it has taken for at least two days.
[local/receiver.mjs](local/receiver.mjs) is a short example of all three.

`show` prints the setup without secrets, with the id of each API key: the audit log names a key
by that id. `webhook <address>`, `new-api-key` and `new-signing-secret` change one thing each;
the old key or secret stops working at once.

The keys `kyc-setup.js` makes have no end. A key that was given one (`validUntil` in the
`ApiKey` table) is refused from that moment on, like a key that does not exist; `show` says
which keys have ended.

## The person's data, for the product's server

The status messages and `GET /external/verifications/{id}` say where a verification stands and
nothing about the person. The product's server reads the rest with its API key:

```sh
curl -H "Authorization: Bearer $API_KEY" https://api.example.com/api/v1/external/verifications/$ID/details
```

```json
{
  "id": "cmxy...",
  "userId": "user-42",
  "status": "approved",
  "createdAt": "2026-12-23T09:58:11.000Z",
  "submittedAt": "2026-12-23T10:00:02.000Z",
  "linkExpiresAt": null,
  "email": "anna@example.com",
  "consent": { "givenAt": "2026-12-23T09:58:40.000Z", "version": "2026-12-11" },
  "automaticDecision": { "outcome": "review", "reasons": [], "decidedAt": "2026-12-23T10:00:09.000Z" },
  "documents": [
    {
      "type": "passport",
      "firstName": "ANNA MARIA",
      "lastName": "ERIKSSON",
      "documentNumber": "L898902C3",
      "dateOfBirth": "1974-08-12",
      "expirationDate": "2032-04-15",
      "nationality": "UTO",
      "issuingCountry": "UTO",
      "sex": "F",
      "correctedByReviewer": [],
      "decision": { "status": "approved", "reason": null },
      "checks": {
        "checkedAt": "2026-12-23T10:00:09.000Z",
        "readFrom": "mrz",
        "machineReadableZoneValid": true,
        "findings": [],
        "face": { "result": "match", "similarity": 0.61, "calibrated": true }
      }
    }
  ]
}
```

- **When to call it.** On the `approved` and `rejected` messages, for the verification the
  message names. **Not on `submitted`:** that message is sent the moment the person hands in,
  before the document is read, and no further message follows until a decision. A product that
  wants the data while a reviewer still has the case asks again a few times, some seconds
  apart at first and then minutes, and gives up after half an hour: the checks usually take
  under a minute, and up to about 20 minutes when the verification service has to be tried
  again. One verification is given out about 60 times an hour (see below), which a dozen
  such requests stay far under. The checks are over when `checks` is no longer `null`. That does not mean anything was read:
  with the finding `automatic-checks-not-run` or `document-not-machine-readable` the values
  stay `null` until a reviewer types them in.
- **Only `approved` says the data belongs to the person who handed it in.** Before that it is
  what a photo showed, and after `rejected` it may be someone else's document.
- **`documents`** lists the identity documents of the case, usually one; it is empty until the
  person has taken a photo. The values are read from the document's machine-readable zone or
  barcode. From a zone, names are in capital Latin letters ("OZTURK" for Öztürk) and countries
  are the document's own codes of up to three letters (`D` for Germany); dates are
  `YYYY-MM-DD`. What was not read is `null`: a document without a zone or barcode has values
  only once a reviewer typed them in.
- **A reviewer can correct a value**, and the corrected one is what is given, in the reviewer's
  spelling. `correctedByReviewer` names those fields: the ones whose value is not what the
  machine read from the photos, because a reviewer changed it, typed it in where nothing was
  read, or took it out. `[]` says every value is as it was read. `checks` goes on describing
  what the machine read, so `machineReadableZoneValid` does not vouch for a field named there.
  It is `null` while `checks` is `null`, and for a verification checked before this was kept.
- **`decision`** is what a reviewer or the service decided about the document: `approved`,
  `rejected` or `revision` (new photos asked for), with the reason given, which for a reviewer
  is their own words. `automaticDecision` is what the service decided on its own when the checks
  ran (`approve`, `reject`, `retake`, or `review` when it left the case to a reviewer), with the
  findings behind it.
- **`checks`** is what the automatic checks found in the photos the document holds now.
  `findings` are the codes of the table below with a sentence each. `face.result` is `match`,
  `no-match`, `uncertain` or `not-comparable`; while `calibrated` is `false` it is a hint only.
  After the person sent new photos, `checks` and `automaticDecision` are `null` until those are
  checked: what was found in the photos before them is not passed off as being about these.
- **`consent`** is when the person agreed to the photos being taken and compared, and to which
  wording. With `resubmission_requested` there is also `retake`, as in the status request.
- **The photos are not given out.** Reviewers see them in the Back Office.
- **Every read that is given out is recorded** in the audit log (`verification.details_read`)
  with the API key that made it: `actorId` is the key's id, which `kyc-setup.js show` lists next to when the key
  was made and replaced. A deletion by the product is recorded the same way. The id is not the
  key and cannot be used as one.
- **One verification is given out about 60 times an hour.** The next request is answered `429`
  with a `Retry-After` header that says in how many seconds to ask again. It gives nothing out
  and is not written to the audit log; the backend's own log has it as an error. The reads are
  counted in the audit log, so a restart does not start the count over. The limit is per
  verification: the status request and other verifications are not affected. It keeps a server
  that asks in a loop from filling the log. It is not an exact quota, since requests sent at the
  same moment can pass together, and not a limit on how many verifications a key can read.
- After a deletion (`DELETE /external/verifications/{id}`) the answer is 404: what the product
  copied is then the product's to delete.

## Decisions without a reviewer

Once a person hands in, the checks read the document and compare the selfie with its portrait,
and the service decides what it can on its own. The product hears of it like any other change:
a `verification.status_changed` message.

| What was found | What happens | Status the product gets |
|---|---|---|
| The document has expired | Rejected | `rejected` |
| Its name has nothing in common with the name the product gave | Rejected | `rejected` |
| A photo may be at fault: the document could not be read, its two sides differ, no face in the selfie, the face does not match or is a borderline match, a photo was sent a second time | The person is asked for new photos, up to twice | `resubmission_requested`, with what to do better |
| The face still does not match after two requests, the last of them for that reason | Rejected | `rejected` |
| Anything else that is still there after two requests | Left to a reviewer | `submitted` until they decide |
| The name is partly the one the product gave, spelled differently, or could not be compared | Left to a reviewer | `submitted` until they decide |
| Read from a barcode only, or the checks could not run | Left to a reviewer | `submitted` until they decide |
| Nothing | Left to a reviewer; approved if approval is on | `submitted`, or `approved` |

After `resubmission_requested` the person needs a new link: the product asks for one with
`POST /external/verifications/{id}/link`. The person takes every photo again, whichever one
was at fault. A case a reviewer has had stays with the reviewers: once they approved or
rejected one of its documents, or sent it back for new photos, nothing is decided for it here.

The name is compared when the product gave one and the document has a machine-readable zone.
It is the name of the product's latest `POST /external/verifications` for the person, so a
product can correct it while the verification is open.

- A match: every word of the last name and the first given name are on the document. "Öztürk"
  and "OZTURK", middle names the product does not know, and one misread letter in a word of
  four letters or more all match.
- Rejected: nothing of the name is on the document, not even in another spelling, and the
  document prints the same name its zone holds (a name is not covered by the zone's check
  digits, so this is the sign that it was read right).
- Everything else goes to a reviewer: "Dmitry" and "DMITRII", "Alex" and "ALEXANDER", a second
  surname the document lacks, a name the zone cut short, names of one or two letters ("Lee" and
  "YI"), and a name given in other letters than Latin ones, which cannot be compared.
- Only the parts the product gave are compared: with a first name alone, any document with
  that first name matches. Send both.
- **No name given, no name checked.** A product that knows only an email address when the
  verification starts sends `userId` and `email` and leaves the name out. `userId` can be the
  address itself; it then also travels in every webhook message, so the product's own id of
  the person is the better choice where there is one. The person is listed in the back office
  under the name read from their document, and the product's server reads that name, with
  everything else on the document, from `GET /external/verifications/{id}/details` (above).
  Such a verification says that the person holds a valid document and looks like its portrait;
  who they are is what the document says.

Two settings in `backend.env` control this. Change one, then run `deploy.sh apply`.

- `KYC_AUTOMATIC_DECISIONS=on`. `off` sends every case to a reviewer. Any other value, and no
  line at all, means on: a server whose `backend.env` was made before this setting existed
  starts deciding with the release that brings it. The backend logs which it is when it starts.
- `KYC_AUTOMATIC_APPROVAL=off`. `on` approves cases in which nothing was found. **Keep it off
  until there is a liveness check.** The checks tell whether the selfie shows the person on the
  document. They do not tell whether a live person took it: a printed photo of the document's
  owner, held up to the camera, passes. Rejections and requests for new photos do not have that
  weakness; approvals do.

Whatever these say, nothing is approved, and nobody is rejected for a face that does not match,
while the verification service runs with `FACE_THRESHOLDS_CALIBRATED=false`: its thresholds are
then guesses. Measure them on your own pairs of documents and selfies first (see
`services/verification-service/README.md`).

Every decision is in the audit log (`VerificationAuditEvent`, action
`verification.decided_automatically`) with its outcome and the findings behind it, and on the
case in the Back Office as "Decided automatically". A person who objects to a rejection needs a
way to have someone look again; where the GDPR applies that is a right (Article 22).
Reopening a decided case is not built: for a second look, the product creates a new
verification for the person, which a reviewer decides if the checks leave it to one.

## Reviewer accounts

Reviewers sign in with a password and a code from an authenticator app. Accounts are made
only on the server, with the backend's own command. Run it from an `ops` session:

```sh
sudo -u deploy docker exec -it kyc-backend-1 node dist/scripts/reviewer.js add jane@example.com --first-name Jane --last-name Doe
sudo -u deploy docker exec -it kyc-backend-1 node dist/scripts/reviewer.js list
```

`add` prints a generated password and the authenticator secret once; hand them to the reviewer
in person or over a channel you trust. Until the Back Office is built with a field for the code,
reviewers type the six-digit code straight after their password, in the password field.
`reset`, `unlock`, `sign-out`, `disable` and `enable` cover the rest.

## Backups and restoring

- **The managed database's own backups.** DigitalOcean keeps daily backups and allows a restore
  to any moment in the last 7 days, into a new cluster (Databases > the cluster > Backups).
  This is the first choice after a mistake in the data.
- **The nightly encrypted dump.** [bin/backup-db.sh](bin/backup-db.sh) runs at 02:30 UTC
  (`kyc-backup.timer`). It writes `db/<environment>/…` to the backups bucket, kept 35 days. This
  covers what the managed backups don't: older mistakes, or losing the cluster or the account.
  Check that it ran: `systemctl status kyc-backup.service` and `journalctl -u kyc-backup.service`.
  Set `BACKUP_PING_URL` to a dead man's switch (such as healthchecks.io) to be told when it stops.
- **Photos.** The photos bucket keeps old versions for 30 days. The bucket has no copy in a
  second region. If losing the region is a risk you need covered, copy the bucket elsewhere on
  a schedule: the photos are already encrypted.
- **Keys.** `FILE_ENCRYPTION_KEYS` and `backup-private.pem` live only in the offline record and
  on the servers. Losing them loses the data, however good the backups are.

**Test a restore every month**, and after any change to backups. Use a trusted computer with
Docker, the private key, and a `restore.env`. That file holds the lines of the server's
`backup.env` other than `BACKUP_DATABASE_URL`, which stays on the server:

```sh
deploy/digitalocean/bin/restore-check.sh --settings restore.env --key backup-private.pem
```

It downloads the newest dump and checks that the whole file decrypts. A changed or truncated
file is refused. It then restores the dump into a throwaway database, and prints what it holds:
migrations, reviewers, cases and the newest case. The decrypted dump never touches the disk.
With `--into <database url>`, it restores into a new, empty database instead, for a real
recovery. It asks first.

The server's backup key can write and delete in the backups bucket; versioning keeps a deleted
or overwritten backup for 7 days. Anyone with the public certificate could also make a backup
file of their own. So restore only from this bucket. If an attacker on the server is a risk you
need covered, copy the backups regularly to a second account that the server can't write to.

## Monitoring

Terraform sets these up, and they email `alert_emails`:

- **Uptime checks** on the three addresses: down for 2 minutes, or a certificate expiring
  within 14 days.
- **Droplet alerts**: CPU above 80% or memory above 85% for 10 minutes, disk above 80%.
- **Database alerts**: CPU, memory and disk.

Logs stay on the droplet, rotated at 5 × 20 MB per container:
`sudo -u deploy docker compose -p kyc logs -f backend`. The backend's log has no photos,
passwords or tokens; it does have case and user ids. To keep logs longer, or to search them
across releases, ship them to a log service. Choose one that may hold personal data under
your contracts.

## Before going live

- [ ] The local rehearsal (below) has passed, and a person has completed verifications in it on
      a phone and in a browser.
- [ ] Staging runs the release that goes to production, and has passed the smoke check.
- [ ] On staging, Caddy's log (`docker logs kyc-web-1`) shows the real addresses of outside
      clients as `remote_ip`, not Docker's 172.31.240.1. The allow lists and the backend's
      sign-in limits depend on it.
- [ ] A restore from staging's backup has been tested with `restore-check.sh`.
- [ ] The offline record holds `FILE_ENCRYPTION_KEYS` for each environment, and
      `backup-private.pem`. Two people know where they are.
- [ ] The load test ([load-test/README.md](load-test/README.md)) has run against staging.
- [ ] A penetration test of staging by an outside firm, before real users. Scope:
  - the three addresses;
  - the verification page and its API;
  - the Back Office with a reviewer account;
  - the server-to-server API with a customer key.

  `deploy/local-demo/security-check.sh` is our own check of the same things. An outside
  test is still needed.
- [ ] `BACKOFFICE_ALLOWED_IPS` and `API_ALLOWED_IPS` in `/opt/kyc/release.conf` are narrowed
      to your office and server addresses, if those are fixed.
- [ ] Production's GitHub environment has required reviewers.
- [ ] The repository is private. It holds the system's design and security checks.

## Local rehearsal

[local/rehearse.sh](local/rehearse.sh) runs this setup on a developer machine: the same images,
compose file and `deploy.sh`. A local PostgreSQL 17, an S3 server over HTTPS (Versity Gateway)
and a receiver for the signed results stand in for DigitalOcean and the product. It downloads
nothing: the images it needs are listed at the top of the script, and it also needs openssl,
curl and python3. Its data and secrets are kept in `~/.cache/kyc-rehearsal`.

```sh
deploy/digitalocean/local/rehearse.sh up
deploy/digitalocean/local/rehearse.sh reviewer you@example.com Your Name
deploy/digitalocean/local/rehearse.sh link
deploy/digitalocean/local/rehearse.sh details <verification id>
deploy/digitalocean/local/rehearse.sh results
deploy/digitalocean/local/rehearse.sh checks
deploy/digitalocean/local/rehearse.sh security
deploy/digitalocean/local/rehearse.sh backup
```

The verification page is on the machine's network address, so a phone on the same network can
open the links (`KYC_ADDRESS=<address>` picks another address). The Back Office is at
https://backoffice.localhost, on that machine only.

Stopping it deletes all its data and secrets:

```sh
deploy/digitalocean/local/rehearse.sh down
```

## Known limits

- **Outdated Node.js in the backend image.** The backend runs on Node.js 18.17, taken with its
  dependencies from Ballerine's last published image. Node 18 no longer gets security fixes;
  Caddy in front re-parses every request, which blunts the HTTP parser issues, but not the rest.
  Rebuilding the backend on a current Node.js with a committed lockfile is the fix. It needs the
  dependencies downloaded once, and a full test run.

- **Back Office image.** It is Ballerine's last published one, pinned. It has no field for the
  two-factor code (reviewers type the code after the password), and it can't be patched until
  it is built from source.
- **Automatic checks run one at a time**, about 5 seconds each. A burst of 20 people at once
  waits up to about 2 minutes for a result. That is plenty for 5,000 verifications a year.
- **Dependency lockfile.** The verification page's dependencies are installed without a frozen
  lockfile (the committed lockfile is out of date), so two builds can resolve different
  versions. Commit an updated `pnpm-lock.yaml` and switch the pipeline to a frozen install.
- **The backend's dependencies** come from Ballerine's last published image, pinned by digest
  ([Dockerfile.source](../../services/workflows-service/Dockerfile.source)). Keep a copy of that
  image in a registry of your own; if it disappears upstream, the backend can't be built.
