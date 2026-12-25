#!/usr/bin/env bash
# Checks a deployed environment from the outside: certificates, what each address lets through,
# and the security headers. Run by the pipeline after every deploy; anyone can run it.
#
#   smoke-check.sh <kyc domain> <backoffice domain> <api domain>
#
# It only reads: it creates nothing and signs in to nothing.
set -uo pipefail

[ $# = 3 ] || {
  sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}
kyc="$1" backoffice="$2" api="$3"
# CURL_EXTRA: for trying it against a local stack (for example --resolve and -k).
read -r -a extra <<<"${CURL_EXTRA:-}"
failures=0

status() { curl -s -m 15 "${extra[@]}" -o /dev/null -w '%{http_code}' "$@"; }
headers() { curl -s -m 15 "${extra[@]}" -o /dev/null -D - "$@" | tr -d '\r'; }

expect() {
  local description="$1" wanted="$2" got="$3"
  if [[ "$got" =~ ^($wanted)$ ]]; then
    echo "ok    $description ($got)"
  else
    echo "FAIL  $description: expected $wanted, got $got"
    failures=$((failures + 1))
  fi
}
has_header() {
  local description="$1" pattern="$2" text="$3"
  if grep -qiE "$pattern" <<<"$text"; then
    echo "ok    $description"
  else
    echo "FAIL  $description"
    failures=$((failures + 1))
  fi
}

# Certificates: curl checks them unless CURL_EXTRA says -k.
expect "API health check" '204|200' "$(status "https://$api/api/v1/_health/ready")"
expect "verification page" 200 "$(status "https://$kyc/")"
expect "Back Office (403 when this address is not allowed)" '200|403' "$(status "https://$backoffice/")"
expect "plain http redirects to https" '301|302|308' "$(status "http://$kyc/")"

# Each address passes on only its own part of the API.
expect "KYC address: end-user API is reached" '400|401|403|404|405' \
  "$(status "https://$kyc/api/v1/collection-flow/link")"
expect "KYC address: Back Office API is closed" 404 "$(status "https://$kyc/api/v1/internal/workflows")"
expect "KYC address: server API is closed" 404 "$(status "https://$kyc/api/v1/external/verifications")"
expect "KYC address: API documentation is closed" 404 "$(status "https://$kyc/api")"
expect "API address: Back Office API is closed" '403|404' "$(status "https://$api/api/v1/internal/workflows")"
expect "API address: API documentation is closed" '403|404' "$(status "https://$api/api")"
expect "API address: server API needs a key (403 outside API_ALLOWED_IPS)" '401|403' \
  "$(status -X POST -H 'Content-Type: application/json' -d '{}' "https://$api/api/v1/external/verifications")"
expect "Back Office address: API documentation is closed" '403|404' "$(status "https://$backoffice/api")"
expect "Back Office address: case list needs a sign-in" '401|403' \
  "$(status "https://$backoffice/api/v1/internal/workflows")"
expect "Back Office address: end-user API is closed" '403|404' \
  "$(status "https://$backoffice/api/v1/collection-flow/link")"
expect "Back Office address: server API is closed" '403|404' \
  "$(status "https://$backoffice/api/v1/external/verifications")"
expect "Back Office address: a person's data is not read here" '403|404' \
  "$(status "https://$backoffice/api/v1/external/verifications/x/details")"
expect "Back Office address: API documentation JSON is closed" '403|404' \
  "$(status "https://$backoffice/api/v1/external/swagger/json")"
expect "API address: API documentation JSON is closed" '403|404' "$(status "https://$api/api/v1/external/swagger/json")"
# A sign-in sent from another page is refused before it reaches the backend (403, or 403 for an
# address outside BACKOFFICE_ALLOWED_IPS).
expect "Back Office address: a request from another page is refused" 403 \
  "$(status -X POST -H 'Content-Type: application/json' -H "Origin: https://$kyc" \
    -d '{"email":"admin@admin.com","password":"admin"}' "https://$backoffice/api/v1/internal/auth/login")"
expect "Back Office address: two-factor sign-in is required" '401|403' \
  "$(status -X POST -H 'Content-Type: application/json' -H "Origin: https://$backoffice" \
    -d '{"email":"admin@admin.com","password":"admin"}' "https://$backoffice/api/v1/internal/auth/login")"
# EXPECT_API_CLOSED=1 when API_ALLOWED_IPS leaves out the address this runs from.
if [ "${EXPECT_API_CLOSED:-}" = 1 ]; then
  expect "API address: closed to this address" 403 \
    "$(status -X POST -H 'Content-Type: application/json' -d '{}' "https://$api/api/v1/external/verifications")"
fi
if [ "${EXPECT_BACKOFFICE_CLOSED:-}" = 1 ]; then
  expect "Back Office address: its API is closed to this address" 403 \
    "$(status "https://$backoffice/api/v1/internal/workflows")"
fi

page_headers="$(headers "https://$kyc/")"
has_header "page: HSTS" '^strict-transport-security: max-age=' "$page_headers"
has_header "page: sends a frame-ancestors policy" '^content-security-policy: frame-ancestors' "$page_headers"
has_header "page: camera allowed for the page itself only" '^permissions-policy: .*camera=\(self\)' "$page_headers"
# Behind nginx (setup-behind-nginx.sh) the header is nginx's own, which it cannot leave out: its
# bare name is fine, a version number is not.
if grep -i '^server:' <<<"$page_headers" | grep -qvix 'server: nginx'; then
  echo "FAIL  page: sends a Server header"
  failures=$((failures + 1))
else
  echo "ok    page: no Server header that names a version"
fi
if grep -q 'http-equiv="Content-Security-Policy"' <<<"$(curl -s -m 15 "${extra[@]}" "https://$kyc/")"; then
  echo "ok    page: its own content security policy is in the HTML"
else
  echo "FAIL  page: no content security policy in the HTML"
  failures=$((failures + 1))
fi

echo
if [ "$failures" = 0 ]; then
  echo "All checks passed."
else
  echo "$failures check(s) failed."
  exit 1
fi
