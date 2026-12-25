#!/usr/bin/env bash
# Makes what the KYC system needs from DigitalOcean besides its server, through DigitalOcean's
# API: the managed database and the two Spaces buckets with their keys. For a server that
# Terraform did not make (see README.md, "A droplet made by hand"); Terraform makes the same
# things for one it did.
#
#   make-do-resources.sh plan    Show what exists and what would be made. Changes nothing.
#   make-do-resources.sh apply   Make what is missing, then write the values the secrets files
#                                need to ~/.config/kyc/do-values.env, readable by you only.
#                                Nothing secret is printed.
#
# Run it on the server itself, as the account that runs the deploys: the database is put in the
# server's private network and accepts connections from this server only. What it makes costs
# money from the moment it exists: check DigitalOcean's prices for the database size first.
#
#   - PostgreSQL 17, one node (DB_SIZE, default db-s-1vcpu-2gb), named kyc-<environment>-pg, with
#     the database "kyc", in which the user "kyc_app" may make its tables;
#   - two private buckets in the server's region, kyc-<environment>-photos-<suffix> (old
#     versions of a photo kept 30 days) and kyc-<environment>-backups-<suffix> (database dumps
#     kept 35 days), both versioned;
#   - two Spaces keys, each limited to reading and writing one of the buckets.
#
# It needs a DigitalOcean API token in ~/.config/kyc/do-token (chmod 600) with the custom scopes
#   database: create, read, update, view_credentials    spaces_key: create_credentials, read, delete
#   droplet: read                                       vpc: read
# Delete the token in DigitalOcean's panel when this is done. Then, as root:
#   sudo /opt/kyc/bin/make-secrets.sh --fill ~/.config/kyc/do-values.env
#
# Running "apply" again makes only what is missing. An existing Spaces key cannot be read again:
# it stops there unless --replace-keys is given, which deletes the two keys and makes new ones.
# From that moment the running system cannot reach its photos or store backups, until the new
# values are in the secrets files and the release is started again (deploy.sh apply).
#
# The buckets are made before the database, so a refusal there (Spaces not switched on for the
# account, for example) comes before anything that costs money exists.
set -euo pipefail

KYC_DIR="${KYC_DIR:-/opt/kyc}"
CONFIG_DIR="$HOME/.config/kyc"
TOKEN_FILE="${TOKEN_FILE:-$CONFIG_DIR/do-token}"
NAMES_FILE="$CONFIG_DIR/do-resources.conf"
VALUES_FILE="$CONFIG_DIR/do-values.env"
DB_SIZE="${DB_SIZE:-db-s-1vcpu-2gb}"
DB_VERSION=17
PHOTO_NONCURRENT_DAYS=30
BACKUP_RETENTION_DAYS=35
# For the one SQL statement the API has no call for. The same image backup-db.sh uses.
PG_IMAGE="${PG_IMAGE:-postgres:17@sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf}"
API=https://api.digitalocean.com

fail() {
  echo "ERROR: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

mode="${1:-}"
replace_keys=""
case "$mode" in
  plan | apply) ;;
  *)
    sed -n '2,35p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --replace-keys) replace_keys=1 ;;
    *) fail "Unknown option $1." ;;
  esac
  shift
done

[ "$(id -u)" != 0 ] || fail "Run this as the account that runs the deploys, not as root."
for tool in curl python3 openssl; do
  command -v "$tool" >/dev/null || fail "$tool is not installed."
done
[ -r "$TOKEN_FILE" ] || fail "$TOKEN_FILE is missing: put the DigitalOcean API token there."
[ -z "$(find "$TOKEN_FILE" -perm /go=rwx)" ] || fail "$TOKEN_FILE is readable by others: chmod 600 it."
environment="$(sed -n 's/^ENVIRONMENT=//p' "$KYC_DIR/release.conf" 2>/dev/null | tr -d '"' || true)"
[ "$environment" = production ] || [ "$environment" = staging ] ||
  fail "$KYC_DIR/release.conf has no ENVIRONMENT: set the server up first."
prefix="kyc-$environment"

if [ "$mode" = apply ]; then
  docker info >/dev/null 2>&1 || fail "docker is not usable by this account (needed for one SQL statement)."
fi

umask 077
mkdir -p "$CONFIG_DIR"
# One run at a time: two would delete each other's temporary key.
exec 9>"$CONFIG_DIR/.do-resources.lock"
flock -n 9 || fail "Another run of this script is going on."
work="$(mktemp -d)"
# The key that may make buckets: asked for (it may exist even if its answer never arrived), and
# its id once known.
setup_key_requested=""
setup_key_id=""
delete_setup_key() {
  if [ -z "$setup_key_id" ] && [ -n "$setup_key_requested" ]; then
    api GET '/v2/spaces/keys?per_page=200' || true
    if [ "$status" = 200 ]; then setup_key_id="$(key_named "$work/body" "$prefix-setup")"; fi
  fi
  if [ -n "$setup_key_id" ]; then
    api DELETE "/v2/spaces/keys/$setup_key_id" || true
    if [ "$status" = 204 ]; then
      setup_key_id="" setup_key_requested=""
    else
      echo "WARNING: could not delete the temporary Spaces key $prefix-setup, which may do anything in Spaces: delete it in the panel." >&2
    fi
  elif [ -n "$setup_key_requested" ]; then
    echo "WARNING: a temporary Spaces key named $prefix-setup may exist: look in the panel and delete it." >&2
  fi
}
clean_up() {
  trap '' INT TERM HUP
  delete_setup_key
  rm -rf "$work"
}
trap clean_up EXIT
trap 'exit 130' INT TERM
key_named() { # key_named <file with a key list> <name>: its access key id, or nothing
  python3 -I -c "
import json,sys
print(next((k['access_key'] for k in json.load(open(sys.argv[1])).get('keys') or [] if k['name']==sys.argv[2]), ''))" "$1" "$2"
}

# api <method> <path> [json]: the answer goes to $work/body, its HTTP status to $status. The
# token reaches curl on its standard input, not on the command line.
status=""
api() {
  local method="$1" path="$2" body="${3:-}"
  local args=(-sS -m 60 -X "$method" -H 'Content-Type: application/json' -o "$work/body" -w '%{http_code}')
  if [ -n "$body" ]; then args+=(--data "$body"); fi
  : >"$work/body"
  status="$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' <"$TOKEN_FILE")" |
    curl --config - "${args[@]}" "$API$path")"
}
# read_body <python expression over d>: a value from the last answer.
read_body() { python3 -I -c "import json,sys; d=json.load(open(sys.argv[1])); print($1)" "$work/body"; }
# The API's own words for a refusal, never the whole answer (it can hold passwords).
refusal() { python3 -I -c "
import json,sys
try: print(json.load(open(sys.argv[1])).get('message', ''))
except Exception: print('')" "$work/body"; }
expect() { # expect <statuses> <what was tried>
  [[ "$status" =~ ^($1)$ ]] || fail "$2: DigitalOcean answered $status. $(refusal)"
}

# s3 <key> <secret> <method> <bucket> <query> [curl options]: a signed request to Spaces; the
# answer goes to $work/s3, its status to $status. A new key or bucket takes a moment to be known
# everywhere, so "not allowed", "not found" and server errors are asked again for a minute.
s3() {
  local key="$1" secret="$2" method="$3" bucket="$4" query="$5" try
  shift 5
  for try in $(seq 12); do
    status="$(printf 'user = "%s:%s"\n' "$key" "$secret" |
      curl -sS -m 60 --config - --aws-sigv4 "aws:amz:$region:s3" -X "$method" -o "$work/s3" \
        -w '%{http_code}' "$@" "https://$bucket.$region.digitaloceanspaces.com/$query")"
    [[ "$status" =~ ^(403|404|500|502|503)$ ]] || return 0
    sleep 5
  done
}
s3_put_xml() { # s3_put_xml <key> <secret> <bucket> <query> <xml>
  local md5
  md5="$(printf '%s' "$5" | openssl dgst -md5 -binary | base64)"
  s3 "$1" "$2" PUT "$3" "$4" -H 'Content-Type: application/xml' -H "Content-MD5: $md5" --data-binary "$5"
}

# This server, from DigitalOcean's metadata service, which only a droplet can reach.
droplet_id="$(curl -fsS -m 5 http://169.254.169.254/metadata/v1/id)" ||
  fail "This is not a DigitalOcean droplet (no metadata service): run it on the server."
[[ "$droplet_id" =~ ^[0-9]+$ ]] || fail "Could not read this droplet's id."
api GET "/v2/droplets/$droplet_id"
expect 200 "Reading this droplet"
region="$(read_body "d['droplet']['region']['slug']")"
vpc="$(read_body "d['droplet'].get('vpc_uuid') or ''")"
droplet_name="$(read_body "d['droplet']['name']")"
[[ "$region" =~ ^[a-z]{3}[0-9]$ ]] || fail "Unexpected region '$region'."
[[ "$vpc" =~ ^[0-9a-f-]{36}$ ]] || fail "This droplet is in no private network (VPC)."
endpoint="https://$region.digitaloceanspaces.com"

# Bucket names are shared by all of DigitalOcean's customers, hence the random suffix; kept, so
# that a second run names the same buckets.
suffix="$(sed -n 's/^NAME_SUFFIX=//p' "$NAMES_FILE" 2>/dev/null || true)"
new_suffix=""
if [ -z "$suffix" ]; then
  suffix="$(openssl rand -hex 3)"
  new_suffix=1
fi
[[ "$suffix" =~ ^[0-9a-f]{6}$ ]] || fail "$NAMES_FILE: NAME_SUFFIX is not six hex digits."
shown_suffix="$suffix"
# Not kept by "plan", so "apply" would draw another one.
if [ "$mode" = plan ] && [ -n "$new_suffix" ]; then shown_suffix='<six random characters>'; fi
cluster_name="$prefix-pg"
photos_bucket="$prefix-photos-$suffix"
backups_bucket="$prefix-backups-$suffix"
photos_key_name="$prefix-app-photos"
backups_key_name="$prefix-backup"

# What exists already.
api GET "/v2/databases?name=$cluster_name"
expect 200 "Listing database clusters"
cluster_id="$(read_body "next((x['id'] for x in d.get('databases') or [] if x['name']=='$cluster_name'), '')")"
api GET '/v2/spaces/keys?per_page=200'
expect 200 "Listing Spaces keys"
cp "$work/body" "$work/keys"
photos_key_id="$(key_named "$work/keys" "$photos_key_name")"
backups_key_id="$(key_named "$work/keys" "$backups_key_name")"

echo "This server:    droplet $droplet_name ($droplet_id), region $region, private network $vpc"
echo "Database:       $cluster_name, PostgreSQL $DB_VERSION, $DB_SIZE, 1 node - $([ -n "$cluster_id" ] && echo "exists" || echo "TO BE MADE")"
echo "                database kyc, user kyc_app, connections from this droplet only"
echo "Photos bucket:  $prefix-photos-$shown_suffix (private, versioned, old versions kept $PHOTO_NONCURRENT_DAYS days)"
echo "Backups bucket: $prefix-backups-$shown_suffix (private, versioned, dumps under db/ kept $BACKUP_RETENTION_DAYS days)"
echo "Spaces keys:    $photos_key_name - $([ -n "$photos_key_id" ] && echo "exists" || echo "TO BE MADE")"
echo "                $backups_key_name - $([ -n "$backups_key_id" ] && echo "exists" || echo "TO BE MADE")"
if [ "$mode" = plan ]; then
  echo
  echo "Nothing was changed. 'apply' makes what is missing; the buckets are made if they are not there."
  exit 0
fi

# A temporary key that an earlier, interrupted run left behind.
setup_key_id="$(key_named "$work/keys" "$prefix-setup")"
if [ -n "$setup_key_id" ]; then
  log "Deleting the temporary Spaces key an earlier run left"
  delete_setup_key
  [ -z "$setup_key_id" ] || fail "Could not delete it."
fi
if { [ -n "$photos_key_id" ] || [ -n "$backups_key_id" ]; } && [ -z "$replace_keys" ]; then
  if [ -e "$VALUES_FILE" ]; then
    fail "The Spaces keys exist, and their values are waiting in $VALUES_FILE: put them in place with 'sudo $KYC_DIR/bin/make-secrets.sh --fill $VALUES_FILE'. Nothing was changed."
  fi
  fail "A Spaces key of that name exists, and its secret cannot be read again. If its values are in the secrets files already, there is nothing to do. Otherwise run 'apply --replace-keys', which deletes both keys and makes new ones: the running system then has no photo storage until the new values are filled in and the release is started again."
fi
if [ -n "$new_suffix" ]; then
  # With keys but no stored names, new keys would be tied to new, empty buckets, and the system
  # would stop seeing the photos it has stored.
  if [ -n "$photos_key_id" ] || [ -n "$backups_key_id" ]; then
    fail "The Spaces keys exist, but $NAMES_FILE, which names their buckets, is missing. Write NAME_SUFFIX=<the six characters at the end of the bucket names> to it first. Nothing was changed."
  fi
  echo "NAME_SUFFIX=$suffix" >"$NAMES_FILE"
fi

make_key() { # make_key <name> <bucket, or "" for all> <permission>: sets key_id and key_secret
  api POST /v2/spaces/keys "$(python3 -I -c "
import json,sys
print(json.dumps({'name': sys.argv[1], 'grants': [{'bucket': sys.argv[2], 'permission': sys.argv[3]}]}))" "$1" "$2" "$3")"
  expect 201 "Making the Spaces key $1"
  key_id="$(read_body "d['key']['access_key']")"
  key_secret="$(read_body "d['key']['secret_key']")"
  [ -n "$key_id" ] && [ -n "$key_secret" ] || fail "DigitalOcean gave no secret for the Spaces key $1."
}

# --- The buckets
# Buckets are made through Spaces' own (S3) interface, which wants a key that may make them:
# one for this part only, deleted again as soon as the buckets are there.
log "Making a temporary Spaces key"
setup_key_requested=1
make_key "$prefix-setup" "" fullaccess
setup_key_id="$key_id"
setup_secret="$key_secret"

make_bucket() { # make_bucket <name>
  s3 "$setup_key_id" "$setup_secret" PUT "$1" '' -H 'x-amz-acl: private' -H 'Content-Type: application/xml' \
    --data-binary "<CreateBucketConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><LocationConstraint>$region</LocationConstraint></CreateBucketConfiguration>"
  if [ "$status" = 409 ]; then
    # The name is taken: by an earlier run of this script, if this account may read the bucket.
    s3 "$setup_key_id" "$setup_secret" GET "$1" '?versioning='
    [ "$status" = 200 ] || fail "The bucket name $1 is taken by someone else. Delete $NAMES_FILE and run 'apply' again for another name."
  fi
  [ "$status" = 200 ] || fail "Making the bucket $1: Spaces answered $status. $(head -c 300 "$work/s3")"
  s3_put_xml "$setup_key_id" "$setup_secret" "$1" '?versioning=' \
    '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>'
  [ "$status" = 200 ] || fail "Switching on versioning for $1: Spaces answered $status. $(head -c 300 "$work/s3")"
}
old_versions_rule() { # old_versions_rule <days> [extra XML]
  printf '<Rule><ID>expire-old-versions</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status><NoncurrentVersionExpiration><NoncurrentDays>%s</NoncurrentDays></NoncurrentVersionExpiration>%s</Rule>' "$1" "${2:-}"
}
put_rules() { # put_rules <bucket> <rules XML>
  s3_put_xml "$setup_key_id" "$setup_secret" "$1" '?lifecycle=' \
    "<LifecycleConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">$2</LifecycleConfiguration>"
  [ "$status" = 200 ] || fail "Setting the expiry rules of $1: Spaces answered $status. $(head -c 300 "$work/s3")"
}
check_bucket() { # check_bucket <name> <rule id>...: what Spaces now says about it
  local name="$1" rule
  shift
  s3 "$setup_key_id" "$setup_secret" GET "$name" '?versioning='
  [ "$status" = 200 ] && grep -q '<Status>Enabled</Status>' "$work/s3" ||
    fail "The bucket $name does not report versioning as switched on."
  s3 "$setup_key_id" "$setup_secret" GET "$name" '?lifecycle='
  for rule in "$@"; do
    [ "$status" = 200 ] && grep -q "<ID>$rule</ID>" "$work/s3" ||
      fail "The bucket $name does not report the expiry rule $rule."
  done
}

log "Making the bucket $photos_bucket"
make_bucket "$photos_bucket"
put_rules "$photos_bucket" "$(old_versions_rule "$PHOTO_NONCURRENT_DAYS" \
  '<AbortIncompleteMultipartUpload><DaysAfterInitiation>1</DaysAfterInitiation></AbortIncompleteMultipartUpload>')"
check_bucket "$photos_bucket" expire-old-versions
log "Making the bucket $backups_bucket"
make_bucket "$backups_bucket"
put_rules "$backups_bucket" "<Rule><ID>expire-db-dumps</ID><Filter><Prefix>db/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>$BACKUP_RETENTION_DAYS</Days></Expiration></Rule>$(old_versions_rule 7)"
check_bucket "$backups_bucket" expire-db-dumps expire-old-versions
log "Deleting the temporary Spaces key"
delete_setup_key
setup_secret=""

# --- The database
if [ -z "$cluster_id" ]; then
  log "Making the database cluster $cluster_name (takes about five minutes)"
  api POST /v2/databases "$(python3 -I -c "
import json,sys
print(json.dumps({'name': sys.argv[1], 'engine': 'pg', 'version': sys.argv[2], 'size': sys.argv[3],
  'region': sys.argv[4], 'num_nodes': 1, 'private_network_uuid': sys.argv[5],
  'rules': [{'type': 'droplet', 'value': sys.argv[6]}]}))" \
    "$cluster_name" "$DB_VERSION" "$DB_SIZE" "$region" "$vpc" "$droplet_id")"
  expect '201|202' "Making the database cluster"
  cluster_id="$(read_body "d['database']['id']")"
fi
[[ "$cluster_id" =~ ^[0-9a-f-]{36}$ ]] || fail "Could not read the database cluster's id."
log "Waiting for the database cluster to be online"
for _ in $(seq 90); do
  api GET "/v2/databases/$cluster_id"
  expect 200 "Reading the database cluster"
  cluster_status="$(read_body "d['database']['status']")"
  [ "$cluster_status" != online ] || break
  sleep 20
done
[ "$cluster_status" = online ] || fail "The database cluster is still '$cluster_status' after 30 minutes. Run 'apply' again later."
cp "$work/body" "$work/cluster"
cluster_value() { python3 -I -c "import json,sys; d=json.load(open(sys.argv[1]))['database']; print($1)" "$work/cluster"; }
[ "$(cluster_value "d['private_network_uuid']")" = "$vpc" ] ||
  fail "The database cluster $cluster_name is in another private network than this server."

# Trusted sources: this droplet. Others that someone added by hand are kept, and named.
api GET "/v2/databases/$cluster_id/firewall"
expect 200 "Reading the database's trusted sources"
others="$(read_body "' '.join('%s:%s' % (r['type'], r['value']) for r in d.get('rules') or [] if not (r['type']=='droplet' and str(r['value'])=='$droplet_id'))")"
if [ "$(read_body "any(r['type']=='droplet' and str(r['value'])=='$droplet_id' for r in d.get('rules') or [])")" != True ]; then
  log "Letting this droplet, and nothing new besides it, connect to the database"
  api PUT "/v2/databases/$cluster_id/firewall" "$(read_body "json.dumps({'rules': [{'type': r['type'], 'value': r['value']} for r in d.get('rules') or []] + [{'type': 'droplet', 'value': '$droplet_id'}]})")"
  expect 204 "Setting the database's trusted sources"
fi
[ -z "$others" ] || echo "NOTE: the database also accepts connections from: $others (not set by this script)."

api GET "/v2/databases/$cluster_id/dbs/kyc"
if [ "$status" = 404 ]; then
  log "Making the database kyc"
  api POST "/v2/databases/$cluster_id/dbs" '{"name":"kyc"}'
  expect 201 "Making the database kyc"
else
  expect 200 "Reading the database kyc"
fi
api GET "/v2/databases/$cluster_id/users/kyc_app"
if [ "$status" = 404 ]; then
  log "Making the database user kyc_app"
  api POST "/v2/databases/$cluster_id/users" '{"name":"kyc_app"}'
  expect 201 "Making the database user kyc_app"
else
  expect 200 "Reading the database user kyc_app"
fi
cp "$work/body" "$work/user"
[ -n "$(python3 -I -c "import json,sys; print(len(json.load(open(sys.argv[1]))['user'].get('password') or ''))" "$work/user" | grep -vx 0 || true)" ] ||
  fail "DigitalOcean did not give kyc_app's password: the token needs the scope database:view_credentials."

# A new user may not make tables in a database's "public" schema (PostgreSQL 15 and later). The
# API has no call for that right, so the admin user gives it in SQL, over the private network.
# Its password goes to psql by the environment: a command line can be read by every account.
log "Letting kyc_app make its tables in the database kyc"
[ -n "$(cluster_value "d['private_connection'].get('password') or ''" | head -c 1)" ] ||
  fail "DigitalOcean did not give the admin connection: the token needs database:view_credentials."
sql() { # sql <statement>: as the admin user, connected to the database kyc
  PGHOST="$(cluster_value "d['private_connection']['host']")" \
    PGPORT="$(cluster_value "d['private_connection']['port']")" \
    PGUSER="$(cluster_value "d['private_connection']['user']")" \
    PGPASSWORD="$(cluster_value "d['private_connection']['password']")" \
    PGDATABASE=kyc PGSSLMODE=require PGCONNECT_TIMEOUT=10 \
    docker run --rm --network host -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE \
    -e PGSSLMODE -e PGCONNECT_TIMEOUT "$PG_IMAGE" psql -v ON_ERROR_STOP=1 -q -At -c "$1"
}
# The new database and the rule for this droplet take a moment to be known.
granted=""
for _ in $(seq 6); do
  if sql 'GRANT ALL ON SCHEMA public TO kyc_app'; then
    granted=1
    break
  fi
  sleep 10
done
[ -n "$granted" ] || fail "Could not give kyc_app its rights (PostgreSQL's reason is above). Run 'apply' again once that is solved; nothing needs undoing."
[ "$(sql "SELECT has_schema_privilege('kyc_app', 'public', 'CREATE')")" = t ] ||
  fail "kyc_app still may not make tables in the database kyc."

# --- The two keys, last: their secrets are shown once, and go straight into the values file.
make_limited_key() { # make_limited_key <name> <its old key's id, or ""> <bucket>
  if [ -n "$2" ]; then
    log "Deleting the Spaces key $1 (--replace-keys)"
    api DELETE "/v2/spaces/keys/$2"
    expect 204 "Deleting the Spaces key $1"
  fi
  log "Making the Spaces key $1, for the bucket $3 only"
  make_key "$1" "$3" readwrite
}
make_limited_key "$photos_key_name" "$photos_key_id" "$photos_bucket"
photos_id="$key_id" photos_secret="$key_secret"
make_limited_key "$backups_key_name" "$backups_key_id" "$backups_bucket"
backups_id="$key_id" backups_secret="$key_secret"

# --- The values for the secrets files
log "Writing $VALUES_FILE"
PHOTOS_ID="$photos_id" PHOTOS_SECRET="$photos_secret" BACKUPS_ID="$backups_id" BACKUPS_SECRET="$backups_secret" \
  python3 -I - "$work/cluster" "$work/user" "$VALUES_FILE.new" "$photos_bucket" "$backups_bucket" "$endpoint" "$region" <<'EOF'
import json, os, sys
from urllib.parse import quote

cluster_file, user_file, out, photos_bucket, backups_bucket, endpoint, region = sys.argv[1:]
private = json.load(open(cluster_file))['database']['private_connection']
user = json.load(open(user_file))['user']
url = 'postgresql://%s:%s@%s:%s/kyc?sslmode=require' % (
    quote(user['name'], safe=''), quote(user['password'], safe=''), private['host'], private['port'])
values = {
    'DB_URL': url + '&connection_limit=5',
    'AWS_S3_BUCKET_NAME': photos_bucket,
    'AWS_S3_BUCKET_KEY': os.environ['PHOTOS_ID'],
    'AWS_S3_BUCKET_SECRET': os.environ['PHOTOS_SECRET'],
    'AWS_S3_ENDPOINT': endpoint,
    'AWS_REGION': region,
    'BACKUP_DATABASE_URL': url,
    'SPACES_ENDPOINT': endpoint,
    'SPACES_REGION': region,
    'BACKUP_BUCKET': backups_bucket,
    'BACKUP_ACCESS_KEY': os.environ['BACKUPS_ID'],
    'BACKUP_SECRET_KEY': os.environ['BACKUPS_SECRET'],
}
with open(out, 'w') as file:
    for name, value in values.items():
        file.write('%s=%s\n' % (name, value))
EOF
chmod 600 "$VALUES_FILE.new"
mv -f "$VALUES_FILE.new" "$VALUES_FILE"

echo
echo "Done. The values are in $VALUES_FILE (readable by you only). Next, as root:"
echo "  sudo $KYC_DIR/bin/make-secrets.sh --fill $VALUES_FILE"
echo "which puts them in place of the CHANGE_ME values and deletes that file."
if [ -n "$replace_keys" ]; then
  echo "The old Spaces keys are gone: in the secrets files, set the lines of the two keys and their"
  echo "secrets back to CHANGE_ME first, and start the release again afterwards (deploy.sh apply)."
fi
echo "Then delete the API token in DigitalOcean's panel, and $TOKEN_FILE here."
