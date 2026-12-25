#!/usr/bin/env bash
# Restores a database backup made by backup-db.sh, to prove it can be read, or to recover.
# Run it on a machine that holds the backup private key, not on the servers (they never get it).
#
#   restore-check.sh --settings restore.env --key backup-private.pem [--cert backup-recipient.pem]
#                    [--object db/production/kyc-production-<time>.dump.cms] [--into <database url>]
#
# Without --into: restores into a throwaway PostgreSQL container on this machine, prints what it
# holds, and removes it. Do this every month and after any change to the backups.
# With --into: restores into that database, which must be empty (for example a new managed
# cluster). It asks for confirmation first.
#
# restore.env holds only what reaching the backups needs: ENVIRONMENT, SPACES_ENDPOINT,
# SPACES_REGION, BACKUP_BUCKET, BACKUP_ACCESS_KEY, BACKUP_SECRET_KEY (copy those lines from the
# server's backup.env; not the database URL, which stays on the server).
#
# Needs: docker, curl (7.75 or newer), openssl 3. The decrypted dump only ever exists inside the
# database it is restored into: it is passed through a pipe, never written to a file.
set -euo pipefail

PG_IMAGE="${PG_IMAGE:-postgres:17@sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf}"
settings='' key='' cert='' object='' into=''

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}
fail() {
  echo "ERROR: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --settings) settings="$2" ;;
    --key) key="$2" ;;
    --cert) cert="$2" ;;
    --object) object="$2" ;;
    --into) into="$2" ;;
    *) usage ;;
  esac
  shift 2 || usage
done
[ -n "$settings" ] && [ -n "$key" ] || usage
[ -r "$key" ] || fail "Cannot read $key."

while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in '' | '#'*) continue ;; esac
  [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || continue
  case "${BASH_REMATCH[1]}" in
    SPACES_ENDPOINT | SPACES_REGION | BACKUP_BUCKET | BACKUP_ACCESS_KEY | BACKUP_SECRET_KEY | ENVIRONMENT)
      value="${BASH_REMATCH[2]}"
      value="${value#\"}" value="${value%\"}"
      export "${BASH_REMATCH[1]}=$value"
      ;;
  esac
done <"$settings"
for name in SPACES_ENDPOINT SPACES_REGION BACKUP_BUCKET BACKUP_ACCESS_KEY BACKUP_SECRET_KEY ENVIRONMENT; do
  [ -n "${!name:-}" ] || fail "$settings: $name is empty."
done

work="$(mktemp -d)"
container="kyc-restore-check-$$"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

spaces_get() {
  printf 'user = "%s:%s"\n' "$BACKUP_ACCESS_KEY" "$BACKUP_SECRET_KEY" |
    curl --config - -sS --fail-with-body -m 600 --aws-sigv4 "aws:amz:$SPACES_REGION:s3" \
      -H 'x-amz-content-sha256: UNSIGNED-PAYLOAD' "$@"
}

if [ -z "$object" ]; then
  object="$(spaces_get "${SPACES_ENDPOINT%/}/$BACKUP_BUCKET/db/$ENVIRONMENT/latest" | head -n1)"
fi
[[ "$object" =~ ^db/[a-z]+/kyc-[a-z]+-[0-9]{8}T[0-9]{6}Z\.dump\.cms$ ]] || fail "Not a backup name: $object"

echo "Downloading $object."
spaces_get -D "$work/headers" -o "$work/dump.cms" "${SPACES_ENDPOINT%/}/$BACKUP_BUCKET/$object"
expected="$(tr -d '\r' <"$work/headers" | sed -n 's/^[Xx]-[Aa]mz-[Mm]eta-[Ss]ha256: //p')"
actual="$(sha256sum "$work/dump.cms" | cut -d' ' -f1)"
if [ -n "$expected" ] && [ "$expected" != "$actual" ]; then
  fail "The download does not match the checksum stored with it."
fi

recipient=()
[ -n "$cert" ] && recipient=(-recip "$cert")
# Decrypts to standard output. AES-GCM: a changed or truncated file fails here.
decrypt() {
  openssl cms -decrypt -binary -inform DER -inkey "$key" "${recipient[@]}" -in "$work/dump.cms"
}
echo "Checking the whole file with the key, before restoring any of it."
# openssl writes out what it decrypted before it checks the file's tag, so check it all first.
decrypt >/dev/null 2>&1 || fail "Could not decrypt it: wrong key, or the file was changed or cut short."
magic="$(
  set +o pipefail
  decrypt 2>/dev/null | head -c 5
)"
[ "$magic" = PGDMP ] || fail "Could not decrypt it, or it is not a database dump: wrong key?"

# Takes a database address apart into libpq's own variables and starts the given command with
# them. The address holds the password, and a command line can be read by every account on the
# machine: this way it reaches the container by the environment only, and the command is
# started without it. "--dbname=FROM_URL" among the arguments becomes the database's name.
URL_TO_ENV='
my $url = delete $ENV{DATABASE_URL};
defined $url && $url =~ m{^postgres(?:ql)?://([^:/@]+)(?::([^/@]*))?@([^:/?]+)(?::(\d+))?/([^?]+)(?:\?(.*))?$}
  or die "The database address must look like postgresql://user:password\@host:port/database\n";
my %set = (PGUSER => $1, PGPASSWORD => $2 // "", PGHOST => $3, PGPORT => $4 // 5432, PGDATABASE => $5);
for my $pair (split /&/, $6 // "") {
  my ($name, $value) = split /=/, $pair, 2;
  $name eq "sslmode" or die "The database address has a setting this script does not pass on: $name\n";
  $set{PGSSLMODE} = $value;
}
s/%([0-9A-Fa-f]{2})/chr(hex($1))/ge for values %set;
@ENV{keys %set} = values %set;
exec map { $_ eq "--dbname=FROM_URL" ? "--dbname=$set{PGDATABASE}" : $_ } @ARGV or die "Cannot run $ARGV[0]\n";'

if [ -n "$into" ]; then
  echo "This restores $object into the database at ${into##*@} (user and password not shown)."
  read -r -p "Type the environment's name ($ENVIRONMENT) to go on: " answer
  [ "$answer" = "$ENVIRONMENT" ] || fail "Stopped."
  decrypt | DATABASE_URL="$into" docker run --rm -i --network host -e DATABASE_URL "$PG_IMAGE" \
    perl -e "$URL_TO_ENV" pg_restore --no-owner --no-privileges --exit-on-error --dbname=FROM_URL
  echo "Restored. Point DB_URL in backend.env at it and deploy the current release again."
  exit 0
fi

echo "Restoring into a throwaway database."
docker run -d --name "$container" -e POSTGRES_PASSWORD=restore-check --tmpfs /var/lib/postgresql/data \
  "$PG_IMAGE" >/dev/null
for _ in $(seq 60); do
  docker exec "$container" pg_isready -U postgres >/dev/null 2>&1 && break
  sleep 1
done
sleep 2
decrypt | docker exec -i "$container" pg_restore -U postgres --no-owner --no-privileges --exit-on-error \
  --dbname postgres

echo
echo "The backup restores. What it holds:"
docker exec "$container" psql -U postgres -At -F ' ' -c "
  SELECT 'migrations applied', count(*)::text FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL
  UNION ALL SELECT 'last migration', max(migration_name) FROM \"_prisma_migrations\"
  UNION ALL SELECT 'reviewers', count(*)::text FROM \"User\"
  UNION ALL SELECT 'customers', count(*)::text FROM \"Customer\"
  UNION ALL SELECT 'end users', count(*)::text FROM \"EndUser\"
  UNION ALL SELECT 'cases', count(*)::text FROM \"WorkflowRuntimeData\"
  UNION ALL SELECT 'newest case', coalesce(max(\"createdAt\")::text, '-') FROM \"WorkflowRuntimeData\""
