#!/usr/bin/env bash
# A dress rehearsal of the DigitalOcean deployment on this machine: the same images, the same
# docker-compose.yml and the same deploy.sh, with local stand-ins for what DigitalOcean provides.
#
#   rehearse.sh up        Build the images from this checkout and deploy them (first run: also
#                         makes the secrets, the local certificates and the product's setup).
#   rehearse.sh link [email]
#                         Create a verification for a new test user and print its link. As the
#                         product does it: with an email address and no name.
#   rehearse.sh details <verification id>
#                         What the product's server reads about the person: name, date of birth,
#                         document data, decision and check results.
#   rehearse.sh reviewer <email> <first name> <last name>
#                         Create a Back Office account; prints its password and two-factor secret.
#   rehearse.sh results   The signed results the product's server received.
#   rehearse.sh checks    The outside checks (smoke-check.sh) and the photo-encryption check.
#   rehearse.sh security  The security checks (deploy/local-demo/security-check.sh) against it.
#   rehearse.sh behind-proxy
#                         Run the release the way it runs behind another web server (nginx, see
#                         bin/setup-behind-nginx.sh), check whose address it believes, put it back.
#   rehearse.sh backup    Back up the database to the local bucket, then restore-check it.
#   rehearse.sh status    What is running.            rehearse.sh logs [service]   Follow logs.
#   rehearse.sh rollback  deploy.sh rollback (after two different commits were deployed).
#   rehearse.sh down      Stop everything and delete all rehearsal data and secrets.
#
# What stands in for DigitalOcean (all on this machine, nothing leaves it):
#   - the managed database: PostgreSQL 17 in a container, the app as a non-superuser owning its
#     database, as on DigitalOcean;
#   - Spaces: Versity Gateway (S3, checks request signatures) over HTTPS with a local CA;
#   - Let's Encrypt: Caddy's own local certificates (the browser warns once per address);
#   - the product's server: a receiver that checks each result's signature (receiver.mjs).
# Differences from a real server: KYC_WEBHOOK_ALLOW_LOCAL is on (results go to the local
# receiver over http), one storage key serves both buckets, and the backend trusts the local CA.
#
# Addresses: the verification page on this machine's network address (so a phone on the same
# network can open links), the Back Office on https://backoffice.localhost and the server API on
# https://api.localhost, both reachable from this machine only.
#
# Needs these images already on this machine (nothing is downloaded): caddy:2-alpine (pinned in
# web.Dockerfile), registry:2, versity/versitygw:v1.12.0, postgres:17, node:24-bookworm-slim,
# lydia-verification:local (built by deploy/local-demo/run.sh verification), the pinned Back
# Office image and the backend's dependencies image (pinned in Dockerfile.source). Also openssl,
# curl and python3. Ports 80, 443 and, on 127.0.0.1 only, 5000, 7070 and 55432 must be free.
# KYC_ADDRESS sets the verification page's address, if the network address found is not the one.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DO_DIR="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$DO_DIR/../.." && pwd)"
STATE="${KYC_REHEARSAL_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/kyc-rehearsal}"
KYC="$STATE/kyc"
OVERRIDE="$STATE/local.yml"
# These paths end up in YAML and in options split on spaces.
awkward_path='[[:space:]$#:"\\]'
if [[ "$STATE$HERE" =~ $awkward_path || "$STATE$HERE" == *"'"* ]]; then
  echo "ERROR: use folders without spaces, quotes, \$, # or backslashes in their path." >&2
  exit 1
fi

REGISTRY_CONTAINER=kyc-rehearsal-registry
REGISTRY=localhost:5000
REGISTRY_IMAGE=registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373
GATEWAY_IMAGE=versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158
POSTGRES_IMAGE=postgres:17@sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf
NODE_IMAGE=node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
VERIFICATION_BASE=lydia-verification:local
BACKOFFICE_IMAGE=ghcr.io/ballerine-io/backoffice@sha256:5e62ca76156c4bae9f6f8ef4a7c062b09357721a714cda54cfd832584ef5734b
CADDY_IMAGE="$(sed -n 's/^ARG CADDY_IMAGE=//p' "$DO_DIR/web.Dockerfile")"
DEPENDENCIES_IMAGE="$(sed -n 's/^ARG DEPENDENCIES_IMAGE=//p' "$REPO/services/workflows-service/Dockerfile.source")"
# Marks a folder as this script's: down deletes only such a folder.
MARKER=.kyc-rehearsal

REGION=fra1
PHOTOS_BUCKET=kyc-photos
BACKUPS_BUCKET=kyc-backups
S3_HOST=s3.local.test
BACKOFFICE_DOMAIN=backoffice.localhost
API_DOMAIN=api.localhost

log() { printf '\n== %s\n' "$*" >&2; }
# Leaves out compose's line per container; keeps the exit status of what it filters (pipefail).
quiet() { grep -vE '^ (Container|Network|Volume) ' || true; }
# Compose by project name only, from a folder with no compose file of its own to pick up.
compose_kyc() { (cd / && docker compose -p kyc "$@"); }
fail() {
  echo "ERROR: $*" >&2
  exit 1
}

# This machine's address on the local network (not the VPN's or Docker's). KYC_ADDRESS overrides.
lan_address() {
  if [ -n "${KYC_ADDRESS:-}" ]; then
    echo "$KYC_ADDRESS"
    return
  fi
  ip -4 -o addr show scope global | awk '$2 ~ /^(en|wl|eth)/ { split($4, a, "/"); print a[1]; exit }'
}

setting() { sed -n "s/^$2=//p" "$1" | tail -n1; }

put_setting() { # <file> <name> <value>: sets a line, adding it when the file has none
  VALUE="$3" python3 -I - "$1" "$2" <<'EOF'
import os, re, sys
path, name = sys.argv[1:]
line = f"{name}={os.environ['VALUE']}"
text = open(path).read()
text, count = re.subn(rf'^{re.escape(name)}=.*$', lambda _: line, text, flags=re.M)
if count == 0:
    text = text.rstrip('\n') + f'\n{line}\n'
open(path, 'w').write(text)
EOF
}

# Switches the decisions the backend takes without a reviewer, the way it is done on a server:
# the setting in backend.env, then deploy.sh apply.
automatic_decisions() { # <on|off>
  put_setting "$KYC/secrets/backend.env" KYC_AUTOMATIC_DECISIONS "$1"
  deploy_sh apply 2>&1 | quiet
}

# A throwaway forwarder on 127.0.0.1:3300 that stands in for Caddy in front of the backend and
# tells it the connection was HTTPS. For checks that call the backend itself: through Caddy most
# of their calls would stop at the split between the three addresses.
start_direct() {
  docker rm -f kyc-rehearsal-direct >/dev/null 2>&1 || true
  docker run -d --name kyc-rehearsal-direct --network kyc_edge -p 127.0.0.1:3300:3300 \
    --entrypoint caddy "$CADDY_IMAGE" reverse-proxy --from :3300 --to backend:3000 \
    --header-up 'X-Forwarded-Proto: https' >/dev/null
  sleep 2
}

# Whether a value of KYC_AUTOMATIC_DECISIONS switches them off, as the backend reads it.
is_off() {
  case "$(printf '%s' "$1" | tr 'A-Z' 'a-z' | tr -d '[:space:]')" in
    off | false | 0 | no | disabled) return 0 ;;
    *) return 1 ;;
  esac
}

need_images() {
  local image missing=()
  for image in "$CADDY_IMAGE" "$REGISTRY_IMAGE" "$GATEWAY_IMAGE" "$POSTGRES_IMAGE" "$NODE_IMAGE" \
    "$VERIFICATION_BASE" "$BACKOFFICE_IMAGE" "$DEPENDENCIES_IMAGE"; do
    docker image inspect "$image" >/dev/null 2>&1 || missing+=("$image")
  done
  [ ${#missing[@]} = 0 ] || fail "Not on this machine (this script downloads nothing): ${missing[*]}"
}

# The local CA the backend and the backup scripts trust for the storage stand-in.
make_certificates() {
  local ca="$STATE/ca"
  if [ -f "$ca/s3.pem" ] && openssl x509 -checkend 86400 -noout -in "$ca/s3.pem" >/dev/null; then
    return
  fi
  mkdir -p "$ca"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 90 \
    -subj '/CN=KYC rehearsal local CA' -keyout "$ca/ca.key" -out "$ca/ca.pem" \
    -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign' 2>/dev/null
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=$S3_HOST" \
    -keyout "$ca/s3.key" -out "$ca/s3.csr" 2>/dev/null
  openssl x509 -req -in "$ca/s3.csr" -CA "$ca/ca.pem" -CAkey "$ca/ca.key" -CAcreateserial \
    -days 90 -out "$ca/s3.pem" -extfile <(printf '%s\n' \
      "subjectAltName=DNS:$S3_HOST,DNS:*.$S3_HOST,IP:127.0.0.1" \
      'extendedKeyUsage=serverAuth' 'basicConstraints=CA:FALSE') 2>/dev/null
  rm -f "$ca/s3.csr"
}

set_value() { # <file> <name> <value>: fills in a CHANGE_ME line
  # The value goes through the environment, not the command line, where other users can see it.
  VALUE="$3" python3 -I - "$1" "$2" <<'EOF'
import os, re, sys
path, name = sys.argv[1:]
value = os.environ['VALUE']
text = open(path).read()
text, count = re.subn(rf'^{re.escape(name)}=CHANGE_ME$', lambda _: f'{name}={value}', text, flags=re.M)
if count != 1:
    sys.exit(f'{path}: no {name}=CHANGE_ME line')
open(path, 'w').write(text)
EOF
}

# First run: the secrets, made by the same make-secrets.sh a server uses, then filled in with the
# stand-ins' settings instead of terraform output.
write_release_conf() {
  local address="$1"
  # Back Office and API: this machine only (172.31.240.1 is how Docker shows connections that
  # come from this machine).
  local own="127.0.0.1/32 172.31.240.1/32 $address/32"
  cat >"$KYC/release.conf" <<EOF
REGISTRY=$REGISTRY
ENVIRONMENT=staging
KYC_DOMAIN=$address
BACKOFFICE_DOMAIN=$BACKOFFICE_DOMAIN
API_DOMAIN=$API_DOMAIN
ACME_EMAIL=ops@example.com
BACKOFFICE_ALLOWED_IPS=$own
API_ALLOWED_IPS=$own
EOF
}

# A folder this script made: its marker is in it, or (made before there was a marker) its settings.
own_state() {
  [ -f "$STATE/$MARKER" ] && return 0
  [ -f "$STATE/local.yml" ] && [ -f "$STATE/stand-ins.env" ] && [ -d "$STATE/kyc" ] || return 1
  touch "$STATE/$MARKER"
}

make_state() {
  local address="$1"
  if [ -d "$STATE" ] && ! own_state; then
    fail "$STATE exists and is not this script's folder: set KYC_REHEARSAL_DIR to another one."
  fi
  mkdir -p "$STATE" "$KYC" "$STATE/db" "$STATE/bucket" "$STATE/receiver"
  chmod 700 "$STATE"
  touch "$STATE/$MARKER"
  write_release_conf "$address"
  # Written last on the first run: without it, that run stopped partway.
  [ -f "$STATE/stand-ins.env" ] && return
  [ ! -f "$KYC/secrets/backend.env" ] ||
    fail "An earlier first run stopped partway. Start again: $0 down, then $0 up."
  log "First run: making secrets and settings in $STATE"
  docker run --rm --network none --user root --entrypoint bash -v "$KYC:/opt/kyc" \
    -v "$DO_DIR/bin:/b:ro" "$POSTGRES_IMAGE" \
    -c "groupadd deploy && chgrp deploy /opt/kyc && /b/make-secrets.sh >/dev/null && chown -R $(id -u):$(id -g) /opt/kyc"

  local db_password storage_key storage_secret
  db_password="$(openssl rand -hex 24)"
  storage_key="$(openssl rand -hex 10)"
  storage_secret="$(openssl rand -hex 20)"
  # Read by the database container's own user when it first starts.
  printf "CREATE ROLE kyc_app LOGIN PASSWORD '%s';\nCREATE DATABASE kyc OWNER kyc_app;\n" \
    "$db_password" >"$STATE/db/init.sql"
  chmod 644 "$STATE/db/init.sql"

  local backend="$KYC/secrets/backend.env" backup="$KYC/secrets/backup.env"
  set_value "$backend" DB_URL "postgresql://kyc_app:$db_password@db:5432/kyc?schema=public"
  set_value "$backend" AWS_S3_BUCKET_NAME "$PHOTOS_BUCKET"
  set_value "$backend" AWS_S3_BUCKET_KEY "$storage_key"
  set_value "$backend" AWS_S3_BUCKET_SECRET "$storage_secret"
  set_value "$backend" AWS_S3_ENDPOINT "https://$S3_HOST:7070"
  set_value "$backend" AWS_REGION "$REGION"
  set_value "$backend" KYC_RETURN_URL_ALLOWLIST "https://example.com,lydiaone://"
  set_value "$backend" KYC_PRIVACY_NOTICE_URL "https://lydiaone.com/privacy-policy"
  set_value "$backup" BACKUP_DATABASE_URL "postgresql://kyc_app:$db_password@127.0.0.1:55432/kyc"
  set_value "$backup" SPACES_ENDPOINT "https://127.0.0.1:7070"
  set_value "$backup" SPACES_REGION "$REGION"
  set_value "$backup" BACKUP_BUCKET "$BACKUPS_BUCKET"
  set_value "$backup" BACKUP_ACCESS_KEY "$storage_key"
  set_value "$backup" BACKUP_SECRET_KEY "$storage_secret"
  ! grep -q CHANGE_ME "$KYC/secrets/"*.env || fail "make-secrets.sh asks for a value this script does not fill in."

  # The backup key pair. On a real server only the certificate is there; the key stays offline.
  openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj '/CN=KYC rehearsal backups' \
    -keyout "$STATE/backup-key.pem" -out "$KYC/secrets/backup-recipient.pem" 2>/dev/null
  chmod 600 "$STATE/backup-key.pem"
  chmod 640 "$KYC/secrets/backup-recipient.pem"
  # What restore-check.sh needs, and nothing else (as on the machine that holds the key).
  {
    echo "ENVIRONMENT=staging"
    grep -E '^(SPACES_ENDPOINT|SPACES_REGION|BACKUP_BUCKET|BACKUP_ACCESS_KEY|BACKUP_SECRET_KEY)=' "$backup"
  } >"$STATE/restore.env"
  chmod 600 "$STATE/restore.env"
  (
    umask 077
    printf 'STORAGE_KEY=%s\nSTORAGE_SECRET=%s\nDB_ADMIN_PASSWORD=%s\n' \
      "$storage_key" "$storage_secret" "$(openssl rand -hex 24)" >"$STATE/stand-ins.env"
  )
}

# The stand-ins, added to the production compose file through deploy.sh's KYC_COMPOSE_OVERRIDE.
write_override() {
  # shellcheck disable=SC1091
  . "$STATE/stand-ins.env"
  local user
  user="$(id -u):$(id -g)"
  cat >"$OVERRIDE" <<EOF
# Written by rehearse.sh: the local stand-ins for DigitalOcean. Not for a server.
services:
  backend:
    environment:
      NODE_EXTRA_CA_CERTS: /local-ca/ca.pem
      KYC_WEBHOOK_ALLOW_LOCAL: 'true'
    volumes:
      - $STATE/ca/ca.pem:/local-ca/ca.pem:ro
    depends_on:
      db:
        condition: service_healthy
      s3:
        condition: service_started

  db:
    image: $POSTGRES_IMAGE
    restart: unless-stopped
    environment:
      POSTGRES_USER: kyc_admin
      POSTGRES_PASSWORD: $DB_ADMIN_PASSWORD
      POSTGRES_DB: postgres
    volumes:
      - db-data:/var/lib/postgresql/data
      - $STATE/db/init.sql:/docker-entrypoint-initdb.d/10-kyc.sql:ro
    ports:
      - 127.0.0.1:55432:5432
    healthcheck:
      test: [CMD, pg_isready, -U, kyc_admin, -d, postgres]
      interval: 2s
      retries: 60
    networks:
      - edge

  s3:
    image: $GATEWAY_IMAGE
    restart: unless-stopped
    user: '$user'
    command: [--port, ':7070', --cert, /certs/s3.pem, --key, /certs/s3.key, --region, $REGION,
      --virtual-domain, $S3_HOST, --quiet, posix, /data]
    environment:
      ROOT_ACCESS_KEY: $STORAGE_KEY
      ROOT_SECRET_KEY: $STORAGE_SECRET
    volumes:
      - $STATE/bucket:/data
      - $STATE/ca/s3.pem:/certs/s3.pem:ro
      - $STATE/ca/s3.key:/certs/s3.key:ro
    ports:
      - 127.0.0.1:7070:7070
    networks:
      edge:
        aliases: [$S3_HOST, $PHOTOS_BUCKET.$S3_HOST, $BACKUPS_BUCKET.$S3_HOST]

  receiver:
    image: $NODE_IMAGE
    restart: unless-stopped
    user: '$user'
    command: [node, /app/receiver.mjs]
    read_only: true
    volumes:
      - $HERE/receiver.mjs:/app/receiver.mjs:ro
      - $STATE/receiver:/secret:ro
    networks:
      - edge

volumes:
  db-data: {}
EOF
  chmod 600 "$OVERRIDE"
}

deploy_sh() {
  KYC_DIR="$KYC" KYC_COMPOSE_OVERRIDE="$OVERRIDE" bash "$DO_DIR/bin/deploy.sh" "$@"
}

start_registry() {
  if [ "$(docker inspect -f '{{.State.Running}}' "$REGISTRY_CONTAINER" 2>/dev/null)" != true ]; then
    docker rm -f "$REGISTRY_CONTAINER" >/dev/null 2>&1 || true
    docker run -d --name "$REGISTRY_CONTAINER" --restart unless-stopped -p 127.0.0.1:5000:5000 \
      "$REGISTRY_IMAGE" >/dev/null
    sleep 2
  fi
}

# Builds the three images the way the pipeline does, offline, labelled with the commit.
build_release() {
  local commit="$1" label="org.opencontainers.image.revision=$1"
  log "Building the backend"
  docker build --network none -q -f "$REPO/services/workflows-service/Dockerfile.source" \
    --label "$label" -t "$REGISTRY/kyc-backend:$commit" "$REPO/services/workflows-service" >/dev/null
  log "Building the verification service (on $VERIFICATION_BASE: its packages need a download)"
  printf 'FROM %s\nCOPY app /srv/app\n' "$VERIFICATION_BASE" |
    docker build --network none -q --label "$label" -t "$REGISTRY/kyc-verification:$commit" \
      -f - "$REPO/services/verification-service" >/dev/null
  log "Building the verification page"
  rm -rf "$STATE/web-context"
  mkdir -p "$STATE/web-context/deploy/digitalocean" "$STATE/web-context/sdks/web-ui-sdk"
  # VITE_SCAN_DEBUG: the scan screens show their measurements, for tuning on real phones.
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -e VITE_SCAN_DEBUG=true \
    -v "$REPO:$REPO" -v "$STATE/web-context/sdks/web-ui-sdk:/out" -w "$REPO/sdks/web-ui-sdk" \
    "$NODE_IMAGE" node_modules/.bin/vite build -c vite.dev.config.ts --outDir /out/dist-hosted \
    --emptyOutDir --logLevel warn
  cp -r "$DO_DIR/Caddyfile" "$DO_DIR/Caddyfile.sites" "$DO_DIR/Caddyfile.behind-proxy" \
    "$DO_DIR/docker-compose.yml" "$DO_DIR/docker-compose.behind-proxy.yml" "$DO_DIR/bin" "$DO_DIR/web.Dockerfile" \
    "$DO_DIR/web.Dockerfile.dockerignore" "$STATE/web-context/deploy/digitalocean/"
  docker build --network none -q -f "$STATE/web-context/deploy/digitalocean/web.Dockerfile" \
    --label "$label" -t "$REGISTRY/kyc-web:$commit" "$STATE/web-context" >/dev/null

  local name digests=()
  for name in web backend verification; do
    docker push -q "$REGISTRY/kyc-$name:$commit" >/dev/null
    digests+=("$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' \
      "$REGISTRY/kyc-$name:$commit" | sed -n "s|^$REGISTRY/kyc-$name@||p" | head -n1)")
  done
  echo "${digests[*]}"
}

storage() { # <method> <path> [curl args]: a signed request to the storage stand-in
  # shellcheck disable=SC1091
  . "$STATE/stand-ins.env"
  local method="$1" path="$2"
  shift 2
  printf 'user = "%s:%s"\n' "$STORAGE_KEY" "$STORAGE_SECRET" |
    curl -sS -m 30 --config - --cacert "$STATE/ca/ca.pem" --aws-sigv4 "aws:amz:$REGION:s3" \
      -X "$method" "$@" "https://127.0.0.1:7070$path"
}

make_buckets() {
  local bucket
  for bucket in "$PHOTOS_BUCKET" "$BACKUPS_BUCKET"; do
    storage GET "/$bucket" -o /dev/null -w '%{http_code}' | grep -q 200 ||
      storage PUT "/$bucket" -o /dev/null --fail-with-body -H 'Content-Type: application/xml' \
        --data-binary "<CreateBucketConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><LocationConstraint>$REGION</LocationConstraint></CreateBucketConfiguration>"
  done
}

# The product: one customer with an API key, a signing secret and the receiver as its address.
setup_product() {
  if docker exec kyc-backend-1 node dist/scripts/kyc-setup.js show >/dev/null 2>&1; then
    [ -s "$STATE/product.env" ] && return
    fail "The database is set up but $STATE/product.env is missing. Start again: $0 down, then $0 up."
  fi
  [ ! -s "$STATE/product.env" ] ||
    fail "$STATE/product.env belongs to a database that is gone. Start again: $0 down, then $0 up."
  log "Setting up the product (kyc-setup.js init)"
  local output="$STATE/kyc-setup-output.txt" api_key secret
  # Kept before it is read: the key and secret are printed once.
  (umask 077 && docker exec kyc-backend-1 node dist/scripts/kyc-setup.js init \
    --name 'Local rehearsal' --webhook-url http://receiver:9000/results >"$output")
  api_key="$(awk '/^API key/ { getline; getline; print $1; exit }' "$output")"
  secret="$(awk '/^Signing secret/ { getline; getline; print $1; exit }' "$output")"
  [ -n "$api_key" ] && [ -n "$secret" ] ||
    fail "Could not read the key and secret from kyc-setup.js; its output is in $output."
  printf 'API_KEY=%s\n' "$api_key" >"$STATE/product.env"
  chmod 600 "$STATE/product.env"
  printf '%s\n' "$secret" >"$STATE/receiver/signing-secret"
  chmod 600 "$STATE/receiver/signing-secret"
  rm -f -- "$output"
}

# Caddy's local root certificate: import it into Firefox to stop the warnings (optional).
export_caddy_root() {
  docker cp kyc-web-1:/data/caddy/pki/authorities/local/root.crt "$STATE/caddy-root.crt" 2>/dev/null || true
}

api() { # <method> <path> [json]: the product's server calling the API with its key
  curl -sS -m 30 --cacert "$STATE/caddy-root.crt" -X "$1" "https://$API_DOMAIN/api/v1$2" \
    -H 'Content-Type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$(setting "$STATE/product.env" API_KEY)") ${3:+-d "$3"}
}

up() {
  need_images
  local address commit
  address="$(lan_address)"
  [ -n "$address" ] || fail "Could not find this machine's network address: set KYC_ADDRESS."
  commit="$(git -C "$REPO" rev-parse HEAD)"
  if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
    echo "Note: uncommitted changes are built too; the release is labelled $commit."
  fi
  make_state "$address"
  make_certificates
  write_override
  start_registry
  local digests
  digests="$(build_release "$commit" | tail -n1)"
  log "Deploying with deploy.sh"
  # shellcheck disable=SC2086
  deploy_sh "$commit" $digests 2>&1 | quiet || fail "The deploy failed (see above)."
  make_buckets
  setup_product
  export_caddy_root
  cat <<EOF

The rehearsal is running.

  Verification page:  https://$address  (also from a phone on this network)
  Back Office:        https://$BACKOFFICE_DOMAIN  (this machine only)
  Server API:         https://$API_DOMAIN  (this machine only)

Browsers warn about the local certificates once per address. To stop that in Firefox, import
$STATE/caddy-root.crt (Settings, Certificates, Authorities, Import, "identify websites").

Next:
  $0 reviewer <your email> <first name> <last name>
  $0 link
  $0 details <verification id>
  $0 results
EOF
}

case "${1:-}" in
  up) up ;;
  link)
    [ -s "$STATE/product.env" ] || fail "Run $0 up first."
    [ $# -le 2 ] || fail "Usage: $0 link [email]"
    user="rehearsal-$(date +%s)"
    email="${2:-$user@example.test}"
    case "$email" in *[\"\\]*) fail "Not an email address: $email" ;; esac
    body="$(api POST /external/verifications "{\"userId\":\"$user\",\"email\":\"$email\"}")"
    link="$(sed -n 's/.*"link":"\([^"]*\)".*/\1/p' <<<"$body")"
    id="$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' <<<"$body")"
    [ -n "$link" ] || fail "The API answered: $body"
    echo "Verification $id. Open this link (valid 24 hours) in Firefox or on your phone:"
    echo
    echo "  $link"
    echo
    echo "What was read from the ID, once it is handed in:  $0 details $id"
    ;;
  details)
    [ -s "$STATE/product.env" ] || fail "Run $0 up first."
    case "${2:-}" in '' | *[!A-Za-z0-9_-]*) fail "Usage: $0 details <verification id>" ;; esac
    body="$(api GET "/external/verifications/$2/details")"
    python3 -m json.tool --no-ensure-ascii <<<"$body" 2>/dev/null || echo "$body"
    ;;
  reviewer)
    [ $# = 4 ] || fail "Usage: $0 reviewer <email> <first name> <last name>"
    docker exec kyc-backend-1 node dist/scripts/reviewer.js add "$2" --first-name "$3" --last-name "$4"
    ;;
  results) docker logs kyc-receiver-1 2>&1 ;;
  checks)
    [ -s "$STATE/caddy-root.crt" ] || fail "Run $0 up first."
    address="$(setting "$KYC/release.conf" KYC_DOMAIN)"
    log "Outside checks (smoke-check.sh)"
    CURL_EXTRA="--cacert $STATE/caddy-root.crt" \
      bash "$DO_DIR/bin/smoke-check.sh" "$address" "$BACKOFFICE_DOMAIN" "$API_DOMAIN" || status=1
    log "Photos in the bucket"
    stored=0 readable=0
    while IFS= read -r -d '' file; do
      stored=$((stored + 1))
      # JPEG, PNG, WebP (RIFF) and PDF start with these bytes; encrypted files do not.
      case "$(head -c 4 "$file" | od -An -tx1 | tr -d ' \n')" in
        ffd8ff* | 89504e47 | 52494646 | 25504446) readable=$((readable + 1)); echo "READABLE: $file" ;;
      esac
    done < <(find "$STATE/bucket/$PHOTOS_BUCKET" -type f -print0 2>/dev/null)
    echo "$stored stored file(s), $readable readable without the key."
    [ "$stored" != 0 ] || echo "Nothing to check yet: hand in a verification first (or run security)."
    [ "$readable" = 0 ] || status=1
    exit "${status:-0}"
    ;;
  decisions)
    # decisions-check.sh: what the backend decides without a reviewer, on documents drawn for
    # the purpose. Run against the backend itself (see start_direct).
    [ -s "$STATE/product.env" ] || fail "Run $0 up first."
    ! is_off "$(setting "$KYC/secrets/backend.env" KYC_AUTOMATIC_DECISIONS)" ||
      fail "Automatic decisions are off (KYC_AUTOMATIC_DECISIONS in $KYC/secrets/backend.env)."
    trap 'docker rm -f kyc-rehearsal-direct >/dev/null 2>&1' EXIT
    start_direct
    API_URL=http://localhost:3300/api/v1 API_KEY="$(setting "$STATE/product.env" API_KEY)" \
      bash "$HERE/decisions-check.sh"
    ;;
  security)
    # deploy/local-demo/security-check.sh, run against the backend itself (see start_direct).
    [ -s "$STATE/product.env" ] || fail "Run $0 up first."
    creds="$STATE/check-reviewer.env"
    if [ ! -s "$creds" ]; then
      output="$STATE/check-reviewer-output.txt"
      (umask 077 && docker exec kyc-backend-1 node dist/scripts/reviewer.js add \
        check-reviewer@rehearsal.test --first-name Check --last-name Reviewer >"$output")
      password="$(awk '/Password:/ { print $2; exit }' "$output")"
      totp="$(awk '/Two-factor secret:/ { print $3; exit }' "$output")"
      [ -n "$password" ] && [ -n "$totp" ] ||
        fail "Could not read the check reviewer's sign-in from $output."
      (umask 077 && printf 'REVIEWER_PASSWORD=%s\nREVIEWER_TOTP_SECRET=%s\n' "$password" "$totp" >"$creds")
      rm -f -- "$output"
    fi
    # The check walks a case through a reviewer's hands: the reviewer approves, rejects and asks
    # for new photos. With automatic decisions on, its test photos, which are no pictures, would
    # be sent back to the person before a reviewer saw them. So they are off while it runs.
    decisions="$(setting "$KYC/secrets/backend.env" KYC_AUTOMATIC_DECISIONS)"
    restore() {
      # Runs to its end whatever fails or is pressed: a setting left off would go unnoticed.
      trap '' INT TERM
      set +e
      docker rm -f kyc-rehearsal-direct >/dev/null 2>&1
      if ! is_off "${decisions:-on}"; then
        log "Switching automatic decisions back on"
        automatic_decisions "${decisions:-on}" ||
          echo "ERROR: could not restart the backend: run $0 up." >&2
      fi
      echo "KYC_AUTOMATIC_DECISIONS is now: $(setting "$KYC/secrets/backend.env" KYC_AUTOMATIC_DECISIONS)"
    }
    trap restore EXIT
    if ! is_off "${decisions:-on}"; then
      log "Switching automatic decisions off for the check"
      automatic_decisions off || fail "Could not restart the backend with automatic decisions off."
    fi
    start_direct
    API_URL=http://localhost:3300/api/v1 BACKEND=kyc-backend-1 POSTGRES=kyc-db-1 SQL_USER=kyc_admin \
      SQL_DB=kyc SINK_NETWORK=kyc_edge STORED_FILES_DIR="$STATE/bucket/$PHOTOS_BUCKET" \
      API_KEY="$(setting "$STATE/product.env" API_KEY)" REVIEWER_EMAIL=check-reviewer@rehearsal.test \
      REVIEWER_PASSWORD="$(setting "$creds" REVIEWER_PASSWORD)" \
      REVIEWER_TOTP_SECRET="$(setting "$creds" REVIEWER_TOTP_SECRET)" \
      bash "$REPO/deploy/local-demo/security-check.sh"
    ;;
  backup)
    log "Backup (backup-db.sh, as the nightly timer runs it)"
    CURL_CA_BUNDLE="$STATE/ca/ca.pem" KYC_DIR="$KYC" bash "$DO_DIR/bin/backup-db.sh"
    log "Restore check (restore-check.sh, with the offline key)"
    CURL_CA_BUNDLE="$STATE/ca/ca.pem" bash "$DO_DIR/bin/restore-check.sh" \
      --settings "$STATE/restore.env" --key "$STATE/backup-key.pem" \
      --cert "$KYC/secrets/backup-recipient.pem"
    ;;
  behind-proxy)
    # As on a server set up with bin/setup-behind-nginx.sh: Caddy on a port of 127.0.0.1, without
    # certificates, believing the client address that the web server in front passes on. Started
    # through deploy.sh, asked what that web server would ask, then put back as it was.
    [ -s "$STATE/caddy-root.crt" ] || fail "Run $0 up first."
    address="$(setting "$KYC/release.conf" KYC_DOMAIN)"
    port=18480
    # Left behind by a run that was killed: the settings from before it.
    if [ -e "$KYC/release.conf.before" ]; then mv "$KYC/release.conf.before" "$KYC/release.conf"; fi
    cp "$KYC/release.conf" "$KYC/release.conf.before"
    put_back() {
      trap '' INT TERM
      mv "$KYC/release.conf.before" "$KYC/release.conf"
      log "Back to the usual setup"
      deploy_sh apply 2>&1 | quiet
    }
    trap put_back EXIT
    echo "BEHIND_PROXY_PORT=$port" >>"$KYC/release.conf"
    log "Starting the release behind port $port"
    deploy_sh apply 2>&1 | quiet

    # from <client address> <domain> <path> [curl options]: the answer's status, asked the way
    # the web server in front passes a request on.
    from() {
      local client="$1" domain="$2" path="$3"
      shift 3
      curl -s -m 10 -o /dev/null -w '%{http_code}' -H "Host: $domain" -H "X-Forwarded-For: $client" \
        -H 'X-Forwarded-Proto: https' "$@" "http://127.0.0.1:$port$path"
    }
    status=0
    expect() { # expect <what> <wanted statuses> <got>
      if [[ "$3" =~ ^($2)$ ]]; then echo "ok    $1 ($3)"; else
        echo "FAIL  $1: expected $2, got $3"
        status=1
      fi
    }
    post=(-X POST -H 'Content-Type: application/json' -d '{}')
    log "Whose address it believes (the lists allow this machine only)"
    expect "health check, from anywhere" '204|200' "$(from 203.0.113.9 "$API_DOMAIN" /api/v1/_health/ready)"
    expect "verification page, from anywhere" 200 "$(from 203.0.113.9 "$address" /)"
    expect "server API from an allowed address: asks for a key" 401 \
      "$(from 127.0.0.1 "$API_DOMAIN" /api/v1/external/verifications "${post[@]}")"
    expect "server API from another address: closed" 403 \
      "$(from 203.0.113.9 "$API_DOMAIN" /api/v1/external/verifications "${post[@]}")"
    expect "an allowed address put in front of another one does not open it" 403 \
      "$(from '127.0.0.1, 203.0.113.9' "$API_DOMAIN" /api/v1/external/verifications "${post[@]}")"
    expect "a private address is a client like any other, not the web server" 403 \
      "$(from 10.1.2.3 "$API_DOMAIN" /api/v1/external/verifications "${post[@]}")"
    expect "Back Office from an allowed address" 200 "$(from 127.0.0.1 "$BACKOFFICE_DOMAIN" /)"
    expect "Back Office from another address: closed" 403 "$(from 203.0.113.9 "$BACKOFFICE_DOMAIN" /)"
    expect "Back Office sign-in reaches the backend (wrong password)" 401 \
      "$(from 127.0.0.1 "$BACKOFFICE_DOMAIN" /api/v1/internal/auth/login -X POST \
        -H 'Content-Type: application/json' -H "Origin: https://$BACKOFFICE_DOMAIN" \
        -d '{"email":"nobody@example.com","password":"wrong-password"}')"
    # Another container of the stack names an allowed address; only the machine itself is believed.
    expect "a request from another container is not believed" 403 "$(docker exec kyc-backend-1 node -e '
      require("http").request({ host: "web", port: 8080, path: "/api/v1/external/verifications", method: "POST",
        headers: { Host: process.argv[1], "X-Forwarded-For": "127.0.0.1", "Content-Type": "application/json" } },
        answer => console.log(answer.statusCode)).end("{}")' "$API_DOMAIN")"
    from 203.0.113.77 "$API_DOMAIN" /api/v1/_health/ready >/dev/null
    if docker logs --since 20s kyc-web-1 2>&1 | grep -q '"client_ip":"203.0.113.77"'; then
      echo "ok    the log names the client, not the web server in front"
    else
      echo "FAIL  the log does not name the client 203.0.113.77"
      status=1
    fi
    exit "$status"
    ;;
  status) deploy_sh status ;;
  rollback) deploy_sh rollback 2>&1 | quiet ;;
  logs) compose_kyc logs -f --tail 100 ${2:+"$2"} ;;
  down)
    compose_kyc down -v --remove-orphans
    docker rm -fv "$REGISTRY_CONTAINER" >/dev/null 2>&1 || true
    # Only a folder this script made (its marker is in it). The bucket's files were written with
    # this user's id.
    if own_state; then
      rm -rf -- "${STATE:?}"
      echo "Stopped, and deleted $STATE."
    elif [ -e "$STATE" ]; then
      echo "Stopped. $STATE was left: it is not this script's folder." >&2
    else
      echo "Stopped."
    fi
    ;;
  *) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//' && exit 1 ;;
esac
