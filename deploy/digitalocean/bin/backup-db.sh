#!/usr/bin/env bash
# Backs up the database to the backups Space, encrypted so that only the holders of the backup
# private key can read it. Run daily by kyc-backup.timer, as the deploy user.
#
# This is the second line of defence: DigitalOcean's managed database keeps its own daily backups
# and point-in-time recovery for 7 days. These copies outlive that (35 days, set on the bucket),
# survive the loss of the database cluster, and are restored with restore-check.sh.
#
# Settings: /opt/kyc/secrets/backup.env (see README.md) and the backup key holders' certificate,
# /opt/kyc/secrets/backup-recipient.pem. The dump is encrypted as it is made: no readable copy of
# the database is ever written to disk. AES-GCM, so a changed file fails to decrypt. (Anyone with
# the public certificate can still make a backup of their own: only restore files from this bucket.)
#
# openssl holds the whole dump in memory while encrypting. At this system's size (thousands of
# verifications, photos stored elsewhere) the dump stays far below the droplet's memory; check
# its size now and then (it is logged).
set -euo pipefail

KYC_DIR="${KYC_DIR:-/opt/kyc}"
SECRETS_DIR="${SECRETS_DIR:-$KYC_DIR/secrets}"
SETTINGS="$SECRETS_DIR/backup.env"
RECIPIENT="$SECRETS_DIR/backup-recipient.pem"
# pg_dump must be at least the server's major version (17). Pinned: it receives the database URL.
PG_IMAGE="${PG_IMAGE:-postgres:17@sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf}"

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() {
  log "ERROR: $*" >&2
  exit 1
}

# backup.env is read as data, not run as a script.
[ -r "$SETTINGS" ] || fail "$SETTINGS is missing."
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in '' | '#'*) continue ;; esac
  [[ "$line" =~ ^(BACKUP_DATABASE_URL|SPACES_ENDPOINT|SPACES_REGION|BACKUP_BUCKET|BACKUP_ACCESS_KEY|BACKUP_SECRET_KEY|BACKUP_PING_URL|ENVIRONMENT)=(.*)$ ]] ||
    fail "$SETTINGS: unknown or unreadable line: ${line%%=*}"
  value="${BASH_REMATCH[2]}"
  value="${value#\"}" value="${value%\"}"
  export "${BASH_REMATCH[1]}=$value"
done <"$SETTINGS"
for name in BACKUP_DATABASE_URL SPACES_ENDPOINT SPACES_REGION BACKUP_BUCKET BACKUP_ACCESS_KEY \
  BACKUP_SECRET_KEY ENVIRONMENT; do
  [ -n "${!name:-}" ] || fail "$SETTINGS: $name is empty."
done
[ -r "$RECIPIENT" ] || fail "$RECIPIENT is missing."
openssl x509 -in "$RECIPIENT" -noout -checkend $((30 * 86400)) >/dev/null ||
  log "WARNING: the backup certificate expires within 30 days; make a new key pair (README.md)."

work="$(mktemp -d "${TMPDIR:-/var/tmp}/kyc-backup.XXXXXX")"
trap 'rm -rf "$work"' EXIT
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
key="db/$ENVIRONMENT/kyc-$ENVIRONMENT-$stamp.dump.cms"

# S3 request signed with the backup key, which can only reach the backups bucket. The key is passed
# to curl on its standard input, never on its command line.
spaces() {
  local method="$1" object="$2"
  shift 2
  printf 'user = "%s:%s"\n' "$BACKUP_ACCESS_KEY" "$BACKUP_SECRET_KEY" |
    curl --config - -sS --fail-with-body -m 600 --aws-sigv4 "aws:amz:$SPACES_REGION:s3" \
      -X "$method" "$@" "${SPACES_ENDPOINT%/}/$BACKUP_BUCKET/$object"
}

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

log "Dumping the database."
# --network host: the database is reached over the server's private network.
if ! DATABASE_URL="$BACKUP_DATABASE_URL" docker run --rm --network host -e DATABASE_URL "$PG_IMAGE" \
  perl -e "$URL_TO_ENV" pg_dump --format=custom --compress=6 --no-owner --no-privileges |
  openssl cms -encrypt -binary -aes-256-gcm -outform DER "$RECIPIENT" >"$work/dump.cms"; then
  fail "pg_dump or the encryption failed."
fi
size="$(stat -c %s "$work/dump.cms")"
[ "$size" -gt 1024 ] || fail "The encrypted dump is only $size bytes."
sha="$(sha256sum "$work/dump.cms" | cut -d' ' -f1)"

log "Uploading $key ($size bytes)."
spaces PUT "$key" -T "$work/dump.cms" -H "x-amz-content-sha256: $sha" \
  -H "x-amz-meta-sha256: $sha" -o /dev/null
printf '%s\n' "$key" >"$work/latest"
latest_sha="$(sha256sum "$work/latest" | cut -d' ' -f1)"
spaces PUT "db/$ENVIRONMENT/latest" -T "$work/latest" -H "x-amz-content-sha256: $latest_sha" -o /dev/null

# Read back what was stored.
stored="$(spaces HEAD "$key" -I -H 'x-amz-content-sha256: UNSIGNED-PAYLOAD' |
  tr -d '\r' | sed -n 's/^[Cc]ontent-[Ll]ength: //p')"
[ "$stored" = "$size" ] || fail "The stored backup has $stored bytes, not $size."

if [ -n "${BACKUP_PING_URL:-}" ]; then
  curl -fsS -m 10 -o /dev/null "$BACKUP_PING_URL" || log "WARNING: could not reach BACKUP_PING_URL."
fi
log "Backup done: $key"
