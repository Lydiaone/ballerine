#!/usr/bin/env bash
# Writes the first-boot setup ("user data") for a droplet that is created by hand in the
# DigitalOcean panel instead of by Terraform. It fills in the same template Terraform uses
# (../terraform/cloud-init.yaml.tftpl), so the server ends up the same: Docker, the ops and
# deploy users, SSH hardening, the backup timer, /opt/kyc with deploy.sh and release.conf.
#
#   render-user-data.sh --environment production --registry ghcr.io/example-org \
#     --kyc-domain verify.example.com --backoffice-domain review.example.com \
#     --api-domain api.example.com --acme-email ops@example.com \
#     [--ci-deploy-key "ssh-ed25519 AAAA... ci-deploy"] > user-data.yaml
#
# Paste the output into "Advanced options > Add Initialization scripts" when creating the
# droplet (Ubuntu 24.04). It holds no secrets. A droplet that already exists does not run it.
#
# What Terraform would also have made, and now has to be made by hand: the reserved IP, the
# cloud firewall (80 and 443 open, 22 from your own addresses only), the managed PostgreSQL 17
# with the droplet as its only trusted source, and the two private Spaces buckets with a key
# each. See ../README.md, "A droplet made by hand".
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
template="$here/../terraform/cloud-init.yaml.tftpl"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

environment="" registry="" kyc_domain="" backoffice_domain="" api_domain="" acme_email="" ci_key=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || fail "$1 needs a value."
  case "$1" in
    --environment) environment="$2" ;;
    --registry) registry="$2" ;;
    --kyc-domain) kyc_domain="$2" ;;
    --backoffice-domain) backoffice_domain="$2" ;;
    --api-domain) api_domain="$2" ;;
    --acme-email) acme_email="$2" ;;
    --ci-deploy-key) ci_key="$2" ;;
    *) fail "Unknown option $1." ;;
  esac
  shift 2
done

case "$environment" in
  staging | production) ;;
  *) fail "--environment must be staging or production." ;;
esac
[[ "$registry" =~ ^[a-z0-9.-]+(/[a-z0-9._-]+)+$ ]] ||
  fail "--registry must look like ghcr.io/example-org, in lower case."
for name in "$kyc_domain" "$backoffice_domain" "$api_domain"; do
  [[ "$name" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] ||
    fail "'$name' is not a domain name. Give --kyc-domain, --backoffice-domain and --api-domain."
done
[ "$kyc_domain" != "$backoffice_domain" ] && [ "$kyc_domain" != "$api_domain" ] &&
  [ "$backoffice_domain" != "$api_domain" ] || fail "The three domains must differ."
[[ "$acme_email" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] ||
  fail "--acme-email must be an email address: Let's Encrypt writes to it about certificates."
[[ "$ci_key" != *$'\n'* ]] || fail "--ci-deploy-key must be one line."
[ -z "$ci_key" ] || [[ "$ci_key" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9-]+)\ [A-Za-z0-9+/=]+(\ .*)?$ ]] ||
  fail "--ci-deploy-key must be a public key line, such as 'ssh-ed25519 AAAA... ci-deploy'."

ENVIRONMENT="$environment" REGISTRY="$registry" KYC_DOMAIN="$kyc_domain" \
  BACKOFFICE_DOMAIN="$backoffice_domain" API_DOMAIN="$api_domain" ACME_EMAIL="$acme_email" \
  CI_KEY="$ci_key" python3 - "$template" "$here" <<'PY'
import os
import re
import sys

template_path, bin_dir = sys.argv[1], sys.argv[2]
text = open(template_path, encoding='utf-8').read()

values = {
    'environment': os.environ['ENVIRONMENT'],
    'image_registry': os.environ['REGISTRY'],
    'kyc_domain': os.environ['KYC_DOMAIN'],
    'backoffice_domain': os.environ['BACKOFFICE_DOMAIN'],
    'api_domain': os.environ['API_DOMAIN'],
    'acme_email': os.environ['ACME_EMAIL'],
    'ci_deploy_public_key': os.environ['CI_KEY'].strip(),
}
files = {
    'deploy_sh': 'deploy.sh',
    'backup_db_sh': 'backup-db.sh',
    'make_secrets_sh': 'make-secrets.sh',
}


def condition(match):
    # The template's only condition: a line kept when a value is not empty.
    return match.group(2) if values[match.group(1)] != '' else ''


text = re.sub(r'%\{ if (\w+) != "" \}\n(.*?)%\{ endif \}\n', condition, text, flags=re.S)


def indented(match):
    # As Terraform's indent(): every line but the first gets the spaces.
    spaces = ' ' * int(match.group(1))
    content = open(os.path.join(bin_dir, files[match.group(2)]), encoding='utf-8').read()
    return content.replace('\n', '\n' + spaces)


unknown = [name for name in re.findall(r'\$\{(\w+)\}', text) if name not in values]
if unknown or '%{' in text:
    sys.exit(f'ERROR: the template has something this script does not fill in: {unknown or "%{"}')

# The values first: the scripts hold "${...}" of their own, which must stay as they are.
text = re.sub(r'\$\{(\w+)\}', lambda match: values[match.group(1)], text)
text, embedded = re.subn(r'\$\{indent\((\d+), (\w+)\)\}', indented, text)

if embedded != len(files):
    sys.exit('ERROR: the template does not hold the three scripts where this script expects them.')
if len(text.encode('utf-8')) > 64 * 1024:
    sys.exit('ERROR: the result is over 64 KiB, the most DigitalOcean takes as user data.')

sys.stdout.write(text)
PY
