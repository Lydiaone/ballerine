#!/usr/bin/env bash
# Makes the secret settings files of a new server, with fresh random secrets, in
# /opt/kyc/secrets. Run once per server with sudo; it never overwrites a file.
#
#   sudo /opt/kyc/bin/make-secrets.sh
#   sudo /opt/kyc/bin/make-secrets.sh --fill <values file>
#
# Afterwards, fill in the values marked CHANGE_ME (from `terraform output`, see README.md), and
# put the backup key holders' certificate in /opt/kyc/secrets/backup-recipient.pem.
#
# --fill does that from a file of NAME=value lines, such as the one make-do-resources.sh writes:
# each value takes the place of that name's CHANGE_ME, never of a value already filled in. The
# values file is deleted afterwards, unless one of its values could not be placed because the
# secrets file holds another one: to take the new one, set that line back to NAME=CHANGE_ME
# (sudoedit) and run it again.
#
# Staging and production must not share any of these secrets.
set -euo pipefail

SECRETS_DIR="${SECRETS_DIR:-/opt/kyc/secrets}"
KYC_DIR="${KYC_DIR:-/opt/kyc}"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}
[ "$(id -u)" = 0 ] || fail "Run it with sudo: the files belong to root and are readable by the deploy group."
fill=""
if [ "${1:-}" = --fill ] && [ $# = 2 ]; then
  fill="$2"
  [ -f "$fill" ] && [ ! -L "$fill" ] && [ -r "$fill" ] || fail "$fill is not a readable file (a link is not accepted)."
  # It decides what goes into the secrets files: it must be root's or the caller's own.
  fill_owner="$(stat -c %u "$fill")"
  [ "$fill_owner" = 0 ] || [ "$fill_owner" = "${SUDO_UID:-0}" ] ||
    fail "$fill belongs to another account."
  command -v python3 >/dev/null || fail "--fill needs python3."
elif [ $# -gt 0 ]; then
  fail "Usage: $0 [--fill <values file>]"
fi

environment="$(sed -n 's/^ENVIRONMENT=//p' "$KYC_DIR/release.conf" 2>/dev/null | tr -d '"' || true)"
[ -n "$environment" ] || fail "$KYC_DIR/release.conf has no ENVIRONMENT."

# The group of whoever runs the deploys: "deploy" on a server Terraform made, another account's
# on a server set up by hand. It owns the KYC directory.
group="$(stat -c %G "$KYC_DIR")"
[ -n "$group" ] && [ "$group" != root ] && [ "$group" != UNKNOWN ] ||
  fail "$KYC_DIR does not belong to the account that runs the deploys."

random() { openssl rand -base64 "$1" | tr -d '\n=' | tr '+/' '-_'; }
# A fixed bcrypt salt for hashing customers' API keys (hashed on every API call, so cost 10, as
# upstream uses): "$2b$10$" and 22 characters of bcrypt's
# alphabet, the last one with its unused bits at zero.
bcrypt_salt() {
  local alphabet='./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789' body='' i byte
  for i in $(seq 21); do
    byte=$(od -An -N1 -tu1 /dev/urandom | tr -d ' ')
    body+="${alphabet:$((byte % 64)):1}"
  done
  byte=$(od -An -N1 -tu1 /dev/urandom | tr -d ' ')
  body+="${alphabet:$((byte % 4 * 16)):1}"
  printf '$2b$10$%s' "$body"
}

write_new() {
  local file="$SECRETS_DIR/$1"
  if [ -e "$file" ]; then
    echo "Kept $file (it exists already)."
    cat >/dev/null
    return
  fi
  umask 027
  cat >"$file"
  chown "root:$group" "$file"
  chmod 640 "$file"
  echo "Wrote $file."
}

mkdir -p "$SECRETS_DIR"
chown "root:$group" "$SECRETS_DIR"
chmod 750 "$SECRETS_DIR"

verification_token="$(random 32)"
year="$(date -u +%Y)"

write_new backend.env <<EOF
# Secrets of the backend ($environment). Not in git, not shared with any other server.
# docker-compose.yml sets everything that is the same on every server; don't repeat it here.

# From: terraform output -raw backend_database_url
DB_URL=CHANGE_ME

# Photos, in the photos Space. From terraform output (the app key can reach only that bucket).
AWS_S3_BUCKET_NAME=CHANGE_ME
AWS_S3_BUCKET_KEY=CHANGE_ME
AWS_S3_BUCKET_SECRET=CHANGE_ME
# For example https://fra1.digitaloceanspaces.com and fra1.
AWS_S3_ENDPOINT=CHANGE_ME
AWS_REGION=CHANGE_ME

# Encrypts every photo before it is stored. COPY THIS LINE TO THE OFFLINE KEY RECORD NOW: without
# it every stored photo is lost. To change keys later, put a new id:key in front and keep the old.
FILE_ENCRYPTION_KEYS=${year}a:$(openssl rand -base64 32 | tr -d '\n')

SESSION_SECRET=$(random 48)
MAGIC_LINK_AUTH_JWT_SECRET=$(random 48)
# Opens the admin-only routes (customers, users). Keep it with the operators only.
ADMIN_API_KEY=$(random 36)
# Not used by this system, but the backend requires a value.
API_KEY=$(random 36)
NOTION_API_KEY=unused
# Cost factor for reviewers' password hashes.
BCRYPT_SALT=12
# Salt for customers' API keys. Changing it invalidates every customer API key.
HASHING_KEY_SECRET_BASE64=$(bcrypt_salt | base64 -w0)
MAIL_ADAPTER=log

# Shared with the verification service (same value in verification.env).
VERIFICATION_SERVICE_TOKEN=$verification_token

# Decisions without a reviewer. With decisions on, the service rejects what new photos cannot
# change, asks for new photos when a photo may be at fault, and leaves the rest to a reviewer.
# Approval "on" also approves clean cases; keep it off until there is a liveness check and the
# face thresholds are measured.
KYC_AUTOMATIC_DECISIONS=on
KYC_AUTOMATIC_APPROVAL=off

# Where the page may send people after they hand in (your apps' addresses), comma-separated.
KYC_RETURN_URL_ALLOWLIST=CHANGE_ME
# Your privacy notice, linked from the consent step.
KYC_PRIVACY_NOTICE_URL=CHANGE_ME
# Unfinished verifications are deleted after this many days; decided ones after
# KYC_DELETE_DECIDED_AFTER_DAYS, if set (your retention policy).
KYC_DELETE_UNFINISHED_AFTER_DAYS=30
KYC_DELETE_DECIDED_AFTER_DAYS=

# Optional: error reports. Sentry receives request data; check what it may hold before setting it.
SENTRY_DSN=
EOF

write_new verification.env <<EOF
# Secret of the verification service ($environment): the same value as VERIFICATION_SERVICE_TOKEN
# in backend.env.
VERIFICATION_API_TOKEN=$verification_token
EOF

write_new backup.env <<EOF
# Database backups ($environment), used by backup-db.sh. Also needed, with the private key, by
# whoever runs restore-check.sh.
ENVIRONMENT=$environment
# From: terraform output -raw backup_database_url
BACKUP_DATABASE_URL=CHANGE_ME
# For example https://fra1.digitaloceanspaces.com and fra1.
SPACES_ENDPOINT=CHANGE_ME
SPACES_REGION=CHANGE_ME
# The backups bucket and its own key (from terraform output; it can reach only that bucket).
BACKUP_BUCKET=CHANGE_ME
BACKUP_ACCESS_KEY=CHANGE_ME
BACKUP_SECRET_KEY=CHANGE_ME
# Optional: an address pinged after every successful backup (a dead man's switch, such as
# healthchecks.io), which alerts when the pings stop.
BACKUP_PING_URL=
EOF

if [ -n "$fill" ]; then
  fill_status=0
  python3 -I - "$fill" "$SECRETS_DIR/backend.env" "$SECRETS_DIR/backup.env" <<'EOF' || fill_status=$?
import os, re, sys

values = {}
for line in open(sys.argv[1]):
    match = re.match(r'([A-Z][A-Z0-9_]*)=(.*)$', line.rstrip('\r\n'))
    if match:
        values[match.group(1)] = match.group(2)
placed, differing = set(), set()
for path in sys.argv[2:]:
    filled = []
    lines = open(path).read().split('\n')
    for index, line in enumerate(lines):
        name, separator, value = line.partition('=')
        if not separator or name not in values:
            continue
        if value == 'CHANGE_ME':
            lines[index] = '%s=%s' % (name, values[name])
            filled.append(name)
        if value in ('CHANGE_ME', values[name]):
            placed.add(name)
        else:
            differing.add(name)
    if filled:
        # A whole new file, renamed into place: never a half-written secrets file.
        info = os.stat(path)
        new = path + '.new'
        with open(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as file:
            file.write('\n'.join(lines))
            file.flush()
            os.fsync(file.fileno())
        os.chown(new, info.st_uid, info.st_gid)
        os.chmod(new, info.st_mode & 0o7777)
        os.replace(new, path)
    print('Filled in %s: %s' % (path, ' '.join(filled) or 'nothing'))
unknown = sorted(set(values) - placed - differing)
if unknown:
    print('Not a setting of the secrets files, left out: ' + ' '.join(unknown))
if differing:
    print('NOT placed, the secrets file holds another value: ' + ' '.join(sorted(differing)))
    sys.exit(3)
EOF
  if [ "$fill_status" = 0 ]; then
    rm -f -- "$fill"
    echo "Deleted $fill."
  elif [ "$fill_status" = 3 ]; then
    echo "Kept $fill. To take its values for those names, set their lines back to NAME=CHANGE_ME" >&2
    echo "in the secrets file (sudoedit) and run this again; otherwise delete $fill yourself." >&2
  else
    fail "Filling in failed; $fill was kept."
  fi
fi

echo
left="$(grep -hoE '^[A-Z0-9_]+=CHANGE_ME' "$SECRETS_DIR"/*.env | cut -d= -f1 | tr '\n' ' ' || true)"
if [ -n "$left" ]; then
  echo "Still to fill in (CHANGE_ME): $left"
fi
echo "Next: add backup-recipient.pem, and keep FILE_ENCRYPTION_KEYS offline."
[ "${fill_status:-0}" = 0 ] || exit 1
