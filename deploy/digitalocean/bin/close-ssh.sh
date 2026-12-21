#!/usr/bin/env bash
# Removes the SSH rule the pipeline's deploy step added to a server's firewall for this runner.
# Run by the pipeline after every deploy, also when the deploy failed or was cancelled.
# Needs FIREWALL_ID and DO_TOKEN; reads the runner's address from $RUNNER_TEMP/kyc-ssh-address.
set -euo pipefail

file="${RUNNER_TEMP:?}/kyc-ssh-address"
[ -s "$file" ] || exit 0
address="$(cat "$file")"
[[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Unexpected address in $file"; exit 1; }
[[ "$FIREWALL_ID" =~ ^[0-9a-f-]{36}$ ]] || { echo "DO_FIREWALL_ID is not a firewall id."; exit 1; }

rule="{\"inbound_rules\":[{\"protocol\":\"tcp\",\"ports\":\"22\",\"sources\":{\"addresses\":[\"$address/32\"]}}]}"
# DigitalOcean answers 204 when the rule is removed, and 404 or 422 when it is already gone.
code="$(curl -sS -m 30 -o /dev/null -w '%{http_code}' -X DELETE -H "Authorization: Bearer $DO_TOKEN" \
  -H 'Content-Type: application/json' -d "$rule" "https://api.digitalocean.com/v2/firewalls/$FIREWALL_ID/rules")" || code=000
case "$code" in
  204 | 404 | 422) rm -f "$file" ;;
  *)
    echo "::error::Could not remove the SSH rule for $address (HTTP $code); remove it by hand."
    exit 1
    ;;
esac
