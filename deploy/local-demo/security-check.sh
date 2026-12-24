#!/usr/bin/env bash
# Takes two demo verifications through the local demo backend the way a product, a person and a
# reviewer would, sends the requests a dishonest holder of a verification link could send along
# the way, and checks that each one is refused. Needs the stack running (run.sh start).
# It also plays the product's server: a small receiver, started next to the backend for the run,
# takes the messages about status changes, and the checks look at what arrived.
# The verifications it creates stay in the demo database.
set -uo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")/.." && pwd)"
API="${API_URL:-http://localhost:3000/api/v1}"
WORK="$(mktemp -d)"
# Stands in for the product's server during the run.
# Another stack than the demo's can be checked by naming its containers and its API_URL. For one
# that stores photos in a bucket, STORED_FILES_ROOT is where the backend container sees the bucket,
# or STORED_FILES_DIR where this machine does. The local rehearsal of the DigitalOcean setup
# (deploy/digitalocean/local/rehearse.sh security) sets the rest: SQL_USER and SQL_DB, API_KEY,
# SINK_NETWORK, and a reviewer who signs in with two-factor (REVIEWER_EMAIL, REVIEWER_PASSWORD,
# REVIEWER_TOTP_SECRET).
BACKEND="${BACKEND:-workflow-service}"
POSTGRES="${POSTGRES:-postgres}"
STORED_FILES_ROOT="${STORED_FILES_ROOT:-/}"
STORED_FILES_DIR="${STORED_FILES_DIR:-}"
SQL_USER="${SQL_USER:-admin}"
SQL_DB="${SQL_DB:-postgres}"
REVIEWER_EMAIL="${REVIEWER_EMAIL:-admin@admin.com}"
REVIEWER_PASSWORD="${REVIEWER_PASSWORD:-admin}"
SINK="kyc-webhook-check-$BACKEND"
customer=""
# The product's addresses for messages before the run, put back afterwards.
saved_subscriptions=""
subscriptions_saved=""
# The API key this run gives an end to, to see that an ended key is refused. Named here before
# the key is touched, so that it is put back however the run ends.
ended_key=""
restore_key() {
  [ -n "$ended_key" ] || return 0
  if sql "update \"ApiKey\" set \"validUntil\" = null where id = '$ended_key'" >/dev/null; then
    ended_key=""
  else
    echo "ERROR: the API key $ended_key may still have an end, and is refused if so. Take it away with:" >&2
    echo "  update \"ApiKey\" set \"validUntil\" = null where id = '$ended_key';" >&2
  fi
}
finish() {
  # Nothing interrupts the clean-up: a second Ctrl-C would leave the key with its end.
  trap '' INT TERM HUP
  restore_key
  # Entries this run wrote into the audit log itself, to reach the limit on reads.
  sql "delete from \"VerificationAuditEvent\" where \"actorId\" = 'check-planted'" >/dev/null 2>&1
  if [ -n "$customer" ]; then
    if [ -n "$saved_subscriptions" ]; then
      sql "update \"Customer\" set subscriptions = $saved_subscriptions::jsonb where id = '$customer'" >/dev/null
    else
      sql "update \"Customer\" set subscriptions = null where id = '$customer'" >/dev/null
    fi
  fi
  docker rm -f "$SINK" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap finish EXIT
failures=0

# The run takes a case through a reviewer's hands. With automatic decisions on, its test photos,
# which are no pictures, are sent back to the person before a reviewer sees them, and most of
# what follows would fail for that reason alone.
docker exec "$BACKEND" true 2>/dev/null || {
  echo "ERROR: the backend container $BACKEND is not running." >&2
  exit 1
}
case "$(docker exec "$BACKEND" printenv KYC_AUTOMATIC_DECISIONS | tr 'A-Z' 'a-z' | tr -d '[:space:]')" in
  off | false | 0 | no | disabled) ;;
  *)
    echo "ERROR: $BACKEND decides cases without a reviewer (KYC_AUTOMATIC_DECISIONS is not off)." >&2
    echo "Start it with KYC_AUTOMATIC_DECISIONS=off for this check; rehearse.sh security does that itself." >&2
    exit 1
    ;;
esac

api_key() { if [ -n "${API_KEY:-}" ]; then echo "$API_KEY"; else grep -m1 '^API_KEY=' "$DEPLOY_DIR/.env" | cut -d= -f2-; fi; }
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
# legacy <method> <path> [json]: one of Ballerine's older calls, which write a case directly,
# sent with the API key. Prints the HTTP status.
legacy() {
  curl -s -m 30 -o "$WORK/body" -w '%{http_code}' -X "$1" "$API/external/workflows$2" \
    -H 'Content-Type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$(api_key)") ${3:+-d "$3"}
}
# verifications <method> <path> [json]: what a product's backend calls with its API key.
# Prints the HTTP status; the body goes to $WORK/body.
verifications() {
  curl -s -m 30 -o "$WORK/body" -w '%{http_code}' -X "$1" "$API/external/verifications$2" \
    -H 'Content-Type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$(api_key)") ${3:+-d "$3"}
}
# The token of the link in the last answer.
link_token() { sed -n 's/.*"link":"[^"]*#t=\([^"]*\)".*/\1/p' "$WORK/body"; }
# review <method> <path> <json>: what the back office calls for the reviewer who is logged in.
review() {
  curl -s -m 30 -b "$WORK/cookies" -o "$WORK/body" -w '%{http_code}' -X "$1" "$API/internal$2" \
    -H 'Content-Type: application/json' -d "$3"
}
# session <method> <path> <json>: any other call made with the reviewer's login.
session() {
  curl -s -m 30 -b "$WORK/cookies" -o "$WORK/body" -w '%{http_code}' -X "$1" "$API$2" \
    -H 'Content-Type: application/json' -d "$3"
}
# status <token> <method> <path> [curl arguments]: the HTTP status; the body goes to $WORK/body.
status() {
  local token="$1" method="$2" path="$3"
  shift 3
  curl -s -m 30 -o "$WORK/body" -w '%{http_code}' -X "$method" "$API$path" \
    -H "Authorization: Bearer $token" "$@"
}
json() { status "$1" "$2" "$3" -H 'Content-Type: application/json' -d "$4"; }
expect() { # expect <description> <expected status> <actual status>
  if [ "$3" = "$2" ]; then
    echo "ok      $1"
  else
    echo "FAILED  $1 (expected $2, got $3)"
    failures=$((failures + 1))
  fi
}
check() { # check <description> <command...>: passes when the command succeeds
  local description="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    echo "ok      $description"
  else
    echo "FAILED  $description"
    failures=$((failures + 1))
  fi
}

sql() { docker exec "$POSTGRES" psql -U "$SQL_USER" -d "$SQL_DB" -At -c "$1"; }
# A live link token for a case, written straight into the database. No call makes one for a
# case that does not wait for the person, so this stands in for a token that exists anyway.
planted_token() { # planted_token <case id> <end user id>
  sql "insert into \"WorkflowRuntimeDataToken\" (id, \"workflowRuntimeDataId\", \"endUserId\", \"projectId\", \"updatedAt\", \"expiresAt\")
       select 'check-' || gen_random_uuid(), id, '$2', \"projectId\", now(), now() + interval '1 day'
       from \"WorkflowRuntimeData\" where id = '$1' returning token" | head -1
}
new_verification() { # new_verification <user id>: prints "<case id> <end user id> <token>"
  local case_id
  verifications POST '' "{\"userId\":\"$1\",\"firstName\":\"Check\",\"lastName\":\"User\"}" >/dev/null
  case_id="$(field id <"$WORK/body")"
  echo "$case_id $(sql "select \"endUserId\" from \"WorkflowRuntimeData\" where id = '$case_id'") $(link_token)"
}
# upload <token> <end user id> <category> <type> [file] [declared type]: the HTTP status
upload() {
  status "$1" POST /collection-flow/documents -F "file=@${5:-$WORK/photo.png};type=${6:-image/png}" \
    --form-string "category=$3" --form-string "type=$4" --form-string 'issuingVersion="1"' \
    --form-string 'issuingCountry=ZZ' --form-string 'version=1' --form-string 'status=provided' \
    --form-string 'properties={}' --form-string "endUserId=$2" \
    --form-string 'documentType=document' --form-string 'documentVariant=other' --form-string 'page=1'
}
# The file stored for the document that the last answer is about.
stored_file() { # stored_file <token>
  status "$1" GET "/collection-flow/documents/$(field id <"$WORK/body")" >/dev/null
  field fileId <"$WORK/body"
}
replace_photo() { # replace_photo <token> <document id>: the HTTP status
  status "$1" PUT "/collection-flow/documents/$2" -F "file=@$WORK/photo.png;type=image/png" \
    --form-string documentType=document --form-string documentVariant=other --form-string page=1
}
# One document of a case's list, as the verification page sends it.
document() { # document <kind> <side>=<file id>...
  local kind="$1" pages=""
  shift
  for page in "$@"; do
    pages="$pages${pages:+,}{\"ballerineFileId\":\"${page#*=}\",\"metadata\":{\"side\":\"${page%%=*}\"}}"
  done
  echo "{\"category\":\"$kind\",\"type\":\"$kind\",\"issuer\":{\"country\":\"ZZ\"},\"issuingVersion\":1,\"version\":1,\"properties\":{},\"metadata\":{},\"pages\":[$pages]}"
}
listing() { # listing <document>...
  local documents="" entry
  for entry in "$@"; do documents="$documents${documents:+,}$entry"; done
  echo "{\"context\":{\"documents\":[$documents]}}"
}
send_list() { json "$1" PATCH /collection-flow/sync/context "$2"; } # send_list <token> <listing>
hand_in() { status "$1" POST /collection-flow/submit; }               # hand_in <token>
agree() { json "$1" POST /collection-flow/consent "{\"version\":\"$2\"}"; } # agree <token> <version>
link_state() {                                                        # link_state <token>
  status "$1" GET /collection-flow/link >/dev/null
  field state <"$WORK/body"
}
case_document() { # case_document <case id> <document id> <json path>
  sql "select d #>> '{$3}' from \"WorkflowRuntimeData\", jsonb_array_elements(context->'documents') d where id = '$1' and d->>'id' = '$2'"
}
document_count() { sql "select jsonb_array_length(context->'documents') from \"WorkflowRuntimeData\" where id = '$1'"; }
case_state() { sql "select state from \"WorkflowRuntimeData\" where id = '$1'"; }
# The state of a case once its automatic checks are over; they start when it is handed in.
checked_state() { # checked_state <case id>
  local state=""
  for _ in $(seq 1 90); do
    state="$(case_state "$1")"
    [ "$state" != automatic_checks ] && break
    sleep 1
  done
  echo "$state"
}
verification_status() { # verification_status <case id>
  verifications GET "/$1" >/dev/null
  field status <"$WORK/body"
}
# wait_until <seconds> <command...>: succeeds as soon as the command does.
wait_until() {
  local seconds="$1"
  shift
  for _ in $(seq 1 "$seconds"); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}
start_sink() {
  docker rm -f "$SINK" >/dev/null 2>&1
  # One line per request: path, signature, message id, body. Paths under /down answer 500.
  docker run -d --name "$SINK" --entrypoint node \
    --network "${SINK_NETWORK:-$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' "$BACKEND")}" \
    "$(docker inspect -f '{{.Image}}' "$BACKEND")" -e '
      require("http").createServer((request, response) => {
        let body = "";
        request.on("data", chunk => (body += chunk));
        request.on("end", () => {
          console.log([
            request.url,
            request.headers["x-verification-signature"] || "-",
            request.headers["x-verification-event-id"] || "-",
            body,
          ].join("\t"));
          response.writeHead(request.url.startsWith("/down") ? 500 : 204).end();
        });
      }).listen(9000);' >/dev/null
}
# subscribe <path>: where the demo's product takes status messages, on the receiver. The older
# webhooks, which send a whole case, get an address of their own there.
subscribe() {
  if [ -z "$subscriptions_saved" ]; then
    # Kept as an SQL literal (quote_literal), or empty when there were none.
    saved_subscriptions="$(sql "select coalesce(quote_literal(subscriptions::text), '') from \"Customer\" where id = '$customer'")"
    subscriptions_saved=1
  fi
  sql "update \"Customer\" set subscriptions = '[
    {\"type\":\"webhook\",\"url\":\"http://$SINK:9000$1\",\"events\":[\"verification.status_changed\"]},
    {\"type\":\"webhook\",\"url\":\"http://$SINK:9000/whole-case\",\"events\":[\"workflow.state.changed\",\"workflow.completed\",\"workflow.context.changed\"]}
  ]'::jsonb where id = '$customer'" >/dev/null
}
received() { docker logs "$SINK" 2>/dev/null; }
# The status messages about a verification that arrived at a path, in the order they came.
messages() { received | awk -F'\t' -v path="$2" '$1 == path' | grep -F "\"verification\":{\"id\":\"$1\""; }
statuses() { messages "$1" "$2" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p' | tr '\n' ' '; }
# notification <case id> <status> <columns>: the record of one status change.
notification() {
  sql "select $3 from \"VerificationNotification\" where \"workflowRuntimeDataId\" = '$1' and status = '$2' order by \"createdAt\" desc limit 1"
}
has_delivered() { # has_delivered <case id> <number of messages>
  [ "$(sql "select count(*) from \"VerificationNotification\" where \"workflowRuntimeDataId\" = '$1' and state = 'delivered'")" = "$2" ]
}
# A reviewer's decision on one document, sent the way the back office sends it.
decide() { # decide <case id> <document id> <approve|reject|revision>
  review PATCH "/workflows/$1/decision/$2" "{\"decision\":\"$3\",\"reason\":\"Blurry image\"}"
}

# A PNG as far as its header goes: taken as a photo when uploaded, and no picture to read.
printf '\x89PNG\r\n\x1a\n\0\0\0\rIHDR' >"$WORK/photo.png"
printf '<!doctype html><script>fetch("/api/v1/internal/users")</script>' >"$WORK/page.jpg"
stamp="$(date +%s)"

echo "Creating verifications"
expect "a request without an API key is refused" 401 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' \
  -X POST "$API/external/verifications" -H 'Content-Type: application/json' -d "{\"userId\":\"check-x-$stamp\"}")"
read -r case_a user_a token_a <<<"$(new_verification "check-a-$stamp")"
read -r case_b user_b token_b <<<"$(new_verification "check-b-$stamp")"
if [ -z "$token_a" ] || [ -z "$token_b" ]; then
  echo "Could not create the two test verifications. Is the stack running?" >&2
  exit 1
fi
echo "ok      one call creates a verification and returns its link"
customer="$(sql "select \"customerId\" from \"Project\" where id = (select \"projectId\" from \"WorkflowRuntimeData\" where id = '$case_a')")"
start_sink
subscribe /hook
check "a new verification waits for the person" test "$(case_state "$case_a")" = awaiting_capture
check "and is reported as pending" test "$(verification_status "$case_a")" = pending
check "its link is open" test "$(link_state "$token_a")" = open
expect "a user id with other characters is refused" 400 "$(verifications POST '' '{"userId":"a b/c"}')"
expect "a name that would show as a link to reviewers is refused" 400 "$(verifications POST '' "{\"userId\":\"check-x-$stamp\",\"firstName\":\"javascript:alert(1)\"}")"
expect "a link lifetime of a month is refused" 400 "$(verifications POST '' "{\"userId\":\"check-x-$stamp\",\"linkTtlMinutes\":43200}")"

echo
echo "Where the page may send a person afterwards"
expect "an address outside the allow-list is refused" 400 "$(verifications POST '' "{\"userId\":\"check-r-$stamp\",\"returnUrl\":\"https://evil.example/done\"}")"
expect "script as an address is refused" 400 "$(verifications POST '' "{\"userId\":\"check-r-$stamp\",\"returnUrl\":\"javascript:alert(1)\"}")"
check "neither request created a verification" test "$(sql "select count(*) from \"EndUser\" where \"correlationId\" = 'check-r-$stamp'")" = 0
expect "the address of the page itself is refused" 400 "$(verifications POST '' "{\"userId\":\"check-r-$stamp\",\"returnUrl\":\"http://localhost:5202/#t=x\"}")"
expect "an address on the allow-list is accepted" 201 "$(verifications POST '' "{\"userId\":\"check-r-$stamp\",\"returnUrl\":\"lydiaone://kyc/done\"}")"
case_r="$(field id <"$WORK/body")"
token_r="$(link_token)"
status "$token_r" GET /collection-flow/link >/dev/null
check "the page learns it from the link" test "$(field returnUrl <"$WORK/body")" = 'lydiaone://kyc/done'
sql "update \"WorkflowRuntimeData\" set context = jsonb_set(context, '{metadata,returnUrl}', '\"https://evil.example/done\"') where id = '$case_r'" >/dev/null
expect "after the stored address is changed to one outside the list, the link still answers" 200 "$(status "$token_r" GET /collection-flow/link)"
check "but passes no address on" grep -q '"returnUrl":null' "$WORK/body"

echo
echo "Consent before the first photo"
expect "B cannot upload a photo before agreeing" 403 "$(upload "$token_b" "$user_b" selfie selfie)"
check "the upload stored nothing" test "$(sql "select count(*) from \"Document\" where \"workflowRuntimeDataId\" = '$case_b'")" = 0
status "$token_b" GET /collection-flow/link >/dev/null
check "the link tells the page B has not agreed" grep -q '"consent":false' "$WORK/body"
expect "a consent version with other characters is refused" 400 "$(agree "$token_b" '<b>1</b>')"
expect "a request without a token is refused" 401 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$API/collection-flow/consent" -H 'Content-Type: application/json' -d '{"version":"2026-12-11"}')"
expect "B agrees" 204 "$(agree "$token_b" 2026-12-11)"
check "the case keeps when, and to which wording" test "$(sql "select (context->'metadata'->'consent'->>'version') || ' ' || ((context->'metadata'->'consent'->>'givenAt')::timestamptz > now() - interval '5 minutes') from \"WorkflowRuntimeData\" where id = '$case_b'")" = '2026-12-11 true'
status "$token_b" GET /collection-flow/link >/dev/null
check "the link now tells the page B agreed" grep -q '"consent":true' "$WORK/body"
check "and to which wording, so that the page asks again when it changes" grep -q '"consentVersion":"2026-12-11"' "$WORK/body"
expect "agreeing again is accepted" 204 "$(agree "$token_b" 2026-12-11)"
expect "A agrees" 204 "$(agree "$token_a" 2026-12-11)"

echo
echo "Another person's documents"
expect "B uploads a document" 201 "$(upload "$token_b" "$user_b" selfie selfie)"
doc_b="$(field id <"$WORK/body")"
file_b="$(stored_file "$token_b")"
expect "A cannot read B's document" 404 "$(status "$token_a" GET "/collection-flow/documents/$doc_b")"
expect "A cannot replace B's document" 404 "$(replace_photo "$token_a" "$doc_b")"
expect "A cannot delete B's document" 404 "$(status "$token_a" DELETE "/collection-flow/documents/$doc_b")"
expect "A cannot delete the files of B's document" 404 "$(status "$token_a" DELETE "/collection-flow/documents/$doc_b/files")"
expect "B cannot delete their own document either" 404 "$(status "$token_b" DELETE "/collection-flow/documents/$doc_b")"
expect "nor its files" 404 "$(status "$token_b" DELETE "/collection-flow/documents/$doc_b/files")"
expect "B's document is still there" 200 "$(status "$token_b" GET "/collection-flow/documents/$doc_b")"
expect "A cannot add a document in B's name" 403 "$(upload "$token_a" "$user_b" selfie selfie)"

echo
echo "Approving one's own case"
approved='{"context":{"documents":[{"category":"passport","type":"passport","issuer":{"country":"ZZ"},"issuingVersion":1,"version":1,"properties":{},"pages":[],"decision":{"status":"approved"}}]}}'
expect "A cannot write a decision into the case" 400 "$(send_list "$token_a" "$approved")"
expect "A cannot write check results into the case" 400 "$(send_list "$token_a" '{"context":{"pluginsOutput":{"kyc":{"result":"clear"}}}}')"
expect "A uploads the front of a passport" 201 "$(upload "$token_a" "$user_a" passport passport_front)"
doc_a="$(field id <"$WORK/body")"
file_a="$(stored_file "$token_a")"
expect "A cannot list B's file as a page of A's document" 400 "$(send_list "$token_a" "$(listing "$(document passport front="$file_b")")")"
expect "A cannot list a document under a name spelled another way" 400 "$(send_list "$token_a" "$(listing "$(document passport front="$file_a")" | sed 's/"type":"passport"/"type":"Passport\/x"/')")"
expect "A cannot list one photo as both the document and the selfie" 400 "$(send_list "$token_a" "$(listing "$(document passport front="$file_a" selfie="$file_a")")")"
expect "A cannot put a script address where a reviewer will read it" 400 "$(send_list "$token_a" "$(listing "$(document passport 'javascript:alert(1)'="$file_a")")")"
expect "A cannot list it as issued by a country the reviewers' view has no fields for" 400 "$(send_list "$token_a" "$(listing "$(document passport front="$file_a")" | sed 's/"country":"ZZ"/"country":"US"/')")"
expect "nor as a kind of document a verification does not take" 400 "$(send_list "$token_a" "$(listing "$(document utility_bill front="$file_a")")")"
expect "A cannot upload a web page named as a photo" 422 "$(upload "$token_a" "$user_a" passport passport_page "$WORK/page.jpg" image/jpeg)"
expect "a photo declared as a web page is taken" 201 "$(upload "$token_a" "$user_a" passport passport_declared "$WORK/photo.png" text/html)"
check "and stored as the photo it is" test "$(sql "select \"mimeType\" from \"File\" where id = '$(stored_file "$token_a")'")" = image/png
expect "A can list the uploaded document" 200 "$(send_list "$token_a" "$(listing "$(document passport front="$file_a")")")"
expect "sending the list again is accepted" 200 "$(send_list "$token_a" "$(listing "$(document passport front="$file_a")")")"
check "and the answer holds nothing of the case" test "$(cat "$WORK/body")" = '{}'
check "the case holds the document once" test "$(document_count "$case_a")" = 1
check "A's case still waits for A" test "$(case_state "$case_a")" = awaiting_capture

echo
echo "Deciding before the person hands in"
# With two-factor on, the code goes straight after the password, as the Back Office sends it.
two_factor_code() {
  [ -n "${REVIEWER_TOTP_SECRET:-}" ] || return 0
  SECRET="$REVIEWER_TOTP_SECRET" docker exec -e SECRET "$BACKEND" node -e \
    'const t = require("./dist/src/auth/two-factor/totp"); process.stdout.write(t.totpCode(t.fromBase32(process.env.SECRET), t.totpStepAt(Date.now())))'
}
login_body() { printf '{"email":"%s","password":"%s%s"}' "$REVIEWER_EMAIL" "$REVIEWER_PASSWORD" "$(two_factor_code)"; }
expect "the reviewer logs in" 200 "$(curl -s -m 30 -c "$WORK/cookies" -o /dev/null -w '%{http_code}' \
  -X POST "$API/internal/auth/login" -H 'Content-Type: application/json' -d @<(login_body))"
reviewer="$(sql "select id from \"User\" where email = '$REVIEWER_EMAIL'")"
expect "takes A's case" 200 "$(review PATCH "/workflows/assign/$case_a" "{\"assigneeId\":\"$reviewer\"}")"
check "and is answered with the assignment only, not the case" sh -c "grep -q '\"assigneeId\"' '$WORK/body' && ! grep -q '\"context\"' '$WORK/body'"
expect "and cannot approve a document yet" 409 "$(decide "$case_a" passport~passport approve)"
expect "not through the call that edits a document's fields either" 409 "$(review PATCH "/workflows/$case_a/documents/passport~passport" '{"document":{"decision":{"status":"approved"},"properties":{}}}')"
expect "nor by setting the case's state" 403 "$(review PATCH "/workflows/$case_a" '{"state":"approved","status":"completed"}')"
expect "nor by sending the case an event" 403 "$(review POST "/workflows/$case_a/event" '{"name":"SUBMIT"}')"
expect "nor by a decision on the whole case" 403 "$(review PATCH "/workflows/$case_a/event-decision" '{"name":"approve"}')"
expect "a reviewer cannot delete a verification" 403 "$(review DELETE "/workflows/$case_a" '{}')"
expect "nor start one by hand" 403 "$(curl -s -m 30 -b "$WORK/cookies" -o /dev/null -w '%{http_code}' -X POST "$API/case-management" -H 'Content-Type: application/json' -d "{\"workflowId\":\"kyc-link\",\"context\":{\"entity\":{\"type\":\"individual\",\"id\":\"check-m-$stamp\",\"data\":{}},\"documents\":[]}}")"
definition="$(sql "select definition::text from \"WorkflowDefinition\" where id = 'kyc-link'")"
shortcut="$(printf '%s' "$definition" | sed 's/"SUBMIT": *"automatic_checks"/"SUBMIT":"approved"/')"
check "the stored workflow sends a hand-in to the automatic checks" test "$definition" != "$shortcut"
expect "a reviewer cannot rewrite the verification workflow so that handing in approves" 403 "$(session PUT /workflow-definition/kyc-link/definition "{\"definition\":$shortcut}")"
expect "nor attach a plugin to it" 403 "$(session PUT /workflow-definition/kyc-link/extensions '{"extensions":{"apiPlugins":[]}}')"
expect "nor through the older call for plugins" 403 "$(session PUT /external/workflows/workflow-definition/kyc-link/plugins '{"apiPlugins":[]}')"
expect "nor publish a new version of it" 403 "$(session POST /workflow-definition/kyc-link/upgrade "{\"definition\":$shortcut}")"
expect "nor copy another workflow under its name" 403 "$(session POST /workflow-definition/kyc-manual-review/copy '{"name":"kyc_link","displayName":"x"}')"
expect "nor create a workflow under its name" 403 "$(review POST /workflows "{\"id\":\"check-$stamp\",\"name\":\"kyc_link\",\"version\":99,\"definitionType\":\"statechart-json\",\"definition\":$shortcut}")"
expect "nor clone one under its name" 403 "$(review POST /workflows/clone '{"id":"kyc-manual-review","name":"kyc_link"}')"
check "the workflow is as it was" test "$(sql "select definition::text from \"WorkflowDefinition\" where id = 'kyc-link'")" = "$definition"
check "and it is the only one of its name" test "$(sql "select count(*) from \"WorkflowDefinition\" where name = 'kyc_link'")" = 1
expect "a reviewer cannot create a workflow of another name either: that is set up with the admin key" 401 "$(review POST /workflows "{\"id\":\"check-other-$stamp\",\"name\":\"check_other\",\"version\":1,\"definitionType\":\"statechart-json\",\"definition\":$shortcut}")"
check "and none was stored" test "$(sql "select count(*) from \"WorkflowDefinition\" where id = 'check-other-$stamp'")" = 0
expect "nor attach a plugin to another workflow, which could send the server's secrets out" 401 "$(session PUT /workflow-definition/kyc-manual-review/extensions '{"extensions":{"apiPlugins":[]}}')"
expect "nor change another workflow's list of documents" 401 "$(session PUT /workflow-definition/kyc-manual-review/documents-schema '[]')"
expect "nor open a case that names addresses of its own to send the case to" 400 "$(session POST /case-management "{\"workflowId\":\"kyc-manual-review\",\"config\":{\"subscriptions\":[{\"type\":\"webhook\",\"url\":\"https://example.com/x\",\"events\":[\"workflow.completed\"]}]},\"context\":{\"entity\":{\"type\":\"individual\",\"id\":\"check-n-$stamp\",\"data\":{}},\"documents\":[]}}")"
expect "a verification's photos are not sent to the outside document reader" 400 "$(review GET "/workflows/$case_a/documents/passport~passport/run-ocr" '')"
check "no decision is stored" test -z "$(case_document "$case_a" passport~passport 'decision,status')"
check "and the case still waits for A" test "$(case_state "$case_a")" = awaiting_capture
expect "a reviewer cannot hand in for the person by naming the case" 401 "$(curl -s -m 30 -b "$WORK/cookies" -o /dev/null -w '%{http_code}' -X POST "$API/collection-flow/submit?workflowId=$case_a")"
expect "nor change the list of documents" 401 "$(curl -s -m 30 -b "$WORK/cookies" -o /dev/null -w '%{http_code}' -X PATCH "$API/collection-flow/sync/context?workflowId=$case_a" -H 'Content-Type: application/json' -d "$(listing "$(document passport front="$file_a")")")"
expect "the API key cannot hand in for the person either" 401 "$(status "$(api_key)" POST "/collection-flow/submit?workflowId=$case_a")"

echo
echo "Handing in"
expect "A cannot hand in without a selfie" 400 "$(hand_in "$token_a")"
expect "B cannot hand in without anything listed" 400 "$(hand_in "$token_b")"
expect "A uploads a selfie" 201 "$(upload "$token_a" "$user_a" selfie selfie)"
selfie_a="$(stored_file "$token_a")"
expect "and an ID card" 201 "$(upload "$token_a" "$user_a" id_card id_card_front)"
card_doc_a="$(field id <"$WORK/body")"
card_a="$(stored_file "$token_a")"
passport_a="$(document passport front="$file_a" selfie="$selfie_a")"
expect "A uploads a second selfie" 201 "$(upload "$token_a" "$user_a" selfie selfie_2)"
selfie_a2="$(stored_file "$token_a")"
expect "and lists two selfies" 200 "$(send_list "$token_a" "$(listing "$passport_a" "$(document id_card front="$card_a" selfie="$selfie_a2")")")"
expect "which cannot be handed in: it would be A's choice which one is compared" 400 "$(hand_in "$token_a")"
expect "A lists both documents" 200 "$(send_list "$token_a" "$(listing "$passport_a" "$(document id_card front="$card_a")")")"
expect "A hands in the verification" 200 "$(hand_in "$token_a")"
check "the verification is reported as submitted" test "$(verification_status "$case_a")" = submitted
check "after its automatic checks the case is with the reviewers" test "$(checked_state "$case_a")" = manual_review
check "the checks left their result in the case" test "$(sql "select jsonb_array_length(context #> '{pluginsOutput,identityChecks,documents}') from \"WorkflowRuntimeData\" where id = '$case_a'")" = 2
# The test photo is no real image, which is what the checks should say.
check "and told the reviewer that the photo could not be used" test "$(case_document "$case_a" passport~passport 'properties,automaticChecks')" = 'A photo could not be used'
check "it is still reported as submitted" test "$(verification_status "$case_a")" = submitted
check "the page is told the link was used" test "$(link_state "$token_a")" = submitted
expect "the link no longer shows the person" 401 "$(status "$token_a" GET /collection-flow/user)"
expect "nor the photos" 401 "$(status "$token_a" GET /collection-flow/documents)"
expect "it takes no new photo" 401 "$(upload "$token_a" "$user_a" voter_id voter_id)"
expect "no new list of documents" 401 "$(send_list "$token_a" "$(listing "$passport_a")")"
expect "and cannot hand in twice" 401 "$(hand_in "$token_a")"
expect "no new link while the case is with the reviewers" 409 "$(verifications POST "/$case_a/link")"
expect "no second verification for A either" 409 "$(verifications POST '' "{\"userId\":\"check-a-$stamp\"}")"
check "which leaves A's case as it was" test "$(document_count "$case_a")" = 2

echo
echo "What the verification holds about the person"
expect "the product's server reads it with its key" 200 "$(verifications GET "/$case_a/details")"
check "and the read is in the audit log" test "$(sql "select count(*) from \"VerificationAuditEvent\" where \"verificationId\" = '$case_a' and action = 'verification.details_read' and \"actorType\" = 'product'")" = 1
expect "nobody reads it without a key" 401 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' "$API/external/verifications/$case_a/details")"
expect "the person's link does not open it" 401 "$(status "$token_a" GET "/external/verifications/$case_a/details")"
expect "nor does another person's link" 401 "$(status "$token_b" GET "/external/verifications/$case_a/details")"
expect "nor a reviewer's login, on this address" 401 "$(session GET "/external/verifications/$case_a/details" '')"
expect "there is nothing next to it for the key to open" 404 "$(verifications GET "/$case_a/details/photos")"
check "the audit log names the key that read it" test "$(sql "select count(*) from \"VerificationAuditEvent\" e join \"ApiKey\" k on k.id = e.\"actorId\" where e.\"verificationId\" = '$case_a' and e.action = 'verification.details_read' and k.\"deletedAt\" is null")" = 1
# One verification is given out 60 times an hour. One read was made above; 59 more are written
# into the audit log as if they had been, which is where the reads are counted.
sql "insert into \"VerificationAuditEvent\" (id, \"projectId\", \"verificationId\", action, \"actorType\", \"actorId\")
     select 'check-' || gen_random_uuid(), \"projectId\", id, 'verification.details_read', 'product', 'check-planted'
     from \"WorkflowRuntimeData\", generate_series(1, 59) where id = '$case_a'" >/dev/null
details_with_headers() {
  curl -s -m 30 -D "$WORK/headers" -o "$WORK/body" -w '%{http_code}' "$API/external/verifications/$case_a/details" \
    -H @<(printf 'Authorization: Bearer %s\n' "$(api_key)")
}
expect "the sixty-first read of it within an hour is refused" 429 "$(details_with_headers)"
check "with the time to wait" grep -qiE '^retry-after: [0-9]+' "$WORK/headers"
check "and nothing about the person" sh -c "! grep -q '\"documents\"' '$WORK/body'"
check "a refused read is not written into the audit log" test "$(sql "select count(*) from \"VerificationAuditEvent\" where \"verificationId\" = '$case_a' and action = 'verification.details_read'")" = 60
expect "where the verification stands can still be asked" 200 "$(verifications GET "/$case_a")"
expect "and another verification can still be read" 200 "$(verifications GET "/$case_b/details")"
sql "delete from \"VerificationAuditEvent\" where \"actorId\" = 'check-planted'" >/dev/null
expect "once the hour's reads are fewer it is given out again" 200 "$(verifications GET "/$case_a/details")"

echo
echo "An API key that was given an end"
# Only the key this run uses, which the audit log named above, and only if it has no end of its
# own. It gets its end taken away again below and, should the run stop before, when it ends.
this_key="$(sql "select e.\"actorId\" from \"VerificationAuditEvent\" e join \"ApiKey\" k on k.id = e.\"actorId\" where e.\"verificationId\" = '$case_a' and e.action = 'verification.details_read' and k.\"deletedAt\" is null and k.\"validUntil\" is null order by e.\"createdAt\" limit 1")"
if [ -n "$this_key" ]; then
  ended_key="$this_key"
  # Said before the key is touched: should the run be killed outright, this is the key to look at.
  echo "        (giving API key $ended_key an end for the next checks, and taking it away again)"
  sql "update \"ApiKey\" set \"validUntil\" = now() - interval '1 minute' where id = '$ended_key'" >/dev/null
  expect "is refused once the end has passed" 401 "$(verifications GET "/$case_a")"
  expect "for the person's data too" 401 "$(verifications GET "/$case_a/details")"
  expect "and for a new verification" 401 "$(verifications POST '' "{\"userId\":\"check-e-$stamp\"}")"
  sql "update \"ApiKey\" set \"validUntil\" = now() + interval '1 day' where id = '$ended_key'" >/dev/null
  expect "works while the end is still ahead" 200 "$(verifications GET "/$case_a")"
  restore_key
  expect "and works again without an end" 200 "$(verifications GET "/$case_a")"
else
  echo "skipped the key of this run has an end of its own"
fi

echo
echo "The older calls that write a case directly, with the API key"
expect "set a case's state and data" 401 "$(legacy PATCH "/$case_a" '{"state":"approved","status":"completed","context":{"documents":[]}}')"
expect "send a case an event" 401 "$(legacy POST "/$case_a/event" '{"name":"approve"}')"
# These three check the key themselves; a key they do not take is refused before anything is
# looked up, so the answer does not tell whether the case is a verification.
expect "send it the other way" 401 "$(legacy POST "/$case_a/send-event" '{"name":"approve"}')"
expect "make a link for a case" 401 "$(legacy POST /create-token "{\"workflowRuntimeDataId\":\"$case_a\",\"endUserId\":\"$user_a\",\"expiry\":1}")"
expect "start a verification with data of one's choosing" 401 "$(legacy POST /run "{\"workflowId\":\"kyc-link\",\"context\":{\"entity\":{\"type\":\"individual\",\"id\":\"check-a-$stamp\",\"data\":{}},\"documents\":[]}}")"
expect "read a case" 401 "$(legacy GET "/$case_a")"
other_case="$(sql "select id from \"WorkflowRuntimeData\" where \"workflowDefinitionId\" <> 'kyc-link' and \"projectId\" = (select \"projectId\" from \"WorkflowRuntimeData\" where id = '$case_a') limit 1")"
# Only with the demo data: a real server has verification cases alone. The demo (no API_KEY
# given) must have one.
[ -n "${API_KEY:-}" ] || check "the demo data holds a case of another workflow" test -n "$other_case"
if [ -n "$other_case" ]; then
  expect "the key is not taken for a case of another workflow either: an event" 401 "$(legacy POST "/$other_case/send-event" '{"name":"approve"}')"
  expect "a link" 401 "$(legacy POST /create-token "{\"workflowRuntimeDataId\":\"$other_case\",\"endUserId\":\"$user_a\",\"expiry\":1}")"
else
  echo "skipped the key on a case of another workflow (no such case here)"
fi
expect "a new case" 401 "$(legacy POST /run "{\"workflowId\":\"kyc-manual-review\",\"context\":{\"entity\":{\"type\":\"individual\",\"id\":\"check-o-$stamp\",\"data\":{}},\"documents\":[]}}")"
check "A's case is still with the reviewers" test "$(case_state "$case_a")" = manual_review
check "with both documents" test "$(document_count "$case_a")" = 2

echo
echo "Changing photos while the case is with the reviewers"
# No call gives a link to a case in review. Should a live token exist anyway, the case refuses.
old_token="$(planted_token "$case_a" "$user_a")"
check "a token is planted for the case" test -n "$old_token"
expect "it cannot replace a photo" 409 "$(replace_photo "$old_token" "$doc_a")"
expect "add one" 409 "$(upload "$old_token" "$user_a" voter_id voter_id)"
expect "change the list of documents" 409 "$(send_list "$old_token" "$(listing "$(document passport front="$card_a" selfie="$selfie_a")")")"
expect "or hand in" 409 "$(hand_in "$old_token")"
expect "or record a consent" 409 "$(agree "$old_token" 2026-12-12)"
sql "update \"WorkflowRuntimeDataToken\" set \"deletedAt\" = now() where token = '$old_token'" >/dev/null

echo
echo "A reviewer asks for a new photo"
expect "the reviewer cannot rewrite what the checks found" 200 "$(review PATCH "/workflows/$case_a/documents/passport~passport" '{"document":{"decision":{"status":"approved"},"pages":[],"properties":{"automaticChecks":"Nothing found","isFaceMatching":true,"firstName":"Check"}}}')"
check "the correction of a field is stored" test "$(case_document "$case_a" passport~passport 'properties,firstName')" = Check
expect "the product's server is given the corrected value" 200 "$(verifications GET "/$case_a/details")"
check "and told which field a reviewer typed in" grep -q '"firstName":"Check".*"correctedByReviewer":\["firstName"\]' "$WORK/body"
check "the checks' finding stands" test "$(case_document "$case_a" passport~passport 'properties,automaticChecks')" = 'A photo could not be used'
check "no decision came with it" test -z "$(case_document "$case_a" passport~passport 'decision,status')"
check "and the photos are still there" test "$(case_document "$case_a" passport~passport 'pages,0,ballerineFileId')" = "$file_a"
expect "a script address is not taken as a field" 400 "$(review PATCH "/workflows/$case_a/documents/passport~passport" '{"document":{"properties":{"lastName":"javascript:alert(1)"}}}')"
expect "nor one with a tab inside, which a browser reads the same" 400 "$(review PATCH "/workflows/$case_a/documents/passport~passport" '{"document":{"properties":{"lastName":"java\tscript:alert(1)"}}}')"
expect "a document cannot be marked as revised, which is neither a decision nor a request for a photo" 400 "$(decide "$case_a" passport~passport revised)"
check "which leaves it undecided" test -z "$(case_document "$case_a" passport~passport 'decision,status')"
expect "the reviewer approves the passport" 200 "$(decide "$case_a" passport~passport approve)"
check "the case stays in review until every document is decided" test "$(case_state "$case_a")" = manual_review
expect "and asks for a new photo of the ID card" 200 "$(decide "$case_a" id_card~id_card revision)"
check "the case waits for A again" test "$(case_state "$case_a")" = revision
check "and is reported as needing a resubmission" test "$(verification_status "$case_a")" = resubmission_requested
expect "the used link stays dead" 401 "$(status "$token_a" GET /collection-flow/user)"
expect "the product asks for a new link" 200 "$(verifications POST "/$case_a/link")"
token_a2="$(link_token)"
check "the new link is open" test "$(link_state "$token_a2")" = open
check "and tells the page which document to photograph again, and why" grep -Fq '"retake":[{"document":"id_card","reason":"Blurry image"}]' "$WORK/body"
verifications GET "/$case_a" >/dev/null
check "the product can read the same" grep -Fq '"retake":[{"document":"id_card","reason":"Blurry image"}]' "$WORK/body"
expect "A cannot hand in with the old photo of the ID card still in place" 400 "$(hand_in "$token_a2")"
expect "A sends the same photos again" 200 "$(send_list "$token_a2" "$(listing "$passport_a" "$(document id_card front="$card_a")")")"
# By now the case holds what the checks found and what a reviewer typed in.
check "and is told nothing of what the case holds by now" test "$(cat "$WORK/body")" = '{}'
check "which does not clear the request for a new photo" test "$(case_document "$case_a" id_card~id_card 'decision,status')" = revision
expect "so A still cannot hand in" 400 "$(hand_in "$token_a2")"
check "which leaves the link open" test "$(link_state "$token_a2")" = open
expect "A cannot replace the photo the reviewer approved" 409 "$(replace_photo "$token_a2" "$doc_a")"
expect "A uploads another photo" 201 "$(upload "$token_a2" "$user_a" voter_id voter_id)"
other_a="$(stored_file "$token_a2")"
expect "A sends the ID card with the old photo next to the new one" 200 "$(send_list "$token_a2" "$(listing "$passport_a" "$(document id_card front="$other_a" back="$card_a")")")"
check "which does not clear the request either" test "$(case_document "$case_a" id_card~id_card 'decision,status')" = revision
expect "A cannot put it under the approved passport" 409 "$(send_list "$token_a2" "$(listing "$(document passport front="$other_a" selfie="$selfie_a")")")"
expect "A replaces the photo of the ID card" 200 "$(replace_photo "$token_a2" "$card_doc_a")"
card_a2="$(field fileId <"$WORK/body")"
check "the new photo is a new file" test -n "$card_a2" -a "$card_a2" != "$card_a"
expect "and sends both documents again, the passport unchanged" 200 "$(send_list "$token_a2" "$(listing "$passport_a" "$(document id_card front="$card_a2")")")"
check "the request for a new photo is cleared" test -z "$(case_document "$case_a" id_card~id_card 'decision,status')"
check "the ID card shows the new photo" test "$(case_document "$case_a" id_card~id_card 'pages,0,ballerineFileId')" = "$card_a2"
check "the passport still shows the photo that was reviewed" test "$(case_document "$case_a" passport~passport 'pages,0,ballerineFileId')" = "$file_a"
check "and is still approved" test "$(case_document "$case_a" passport~passport 'decision,status')" = approved
check "the case holds each document once" test "$(document_count "$case_a")" = 2
expect "A hands in again" 200 "$(hand_in "$token_a2")"
check "the case is with the reviewers again" test "$(checked_state "$case_a")" = manual_review
check "the approved passport was not checked again" test "$(case_document "$case_a" passport~passport 'decision,status')" = approved
check "the new photo of the ID card was" test "$(case_document "$case_a" id_card~id_card 'properties,automaticChecks')" = 'A photo could not be used'
expect "the second link is dead as well" 401 "$(status "$token_a2" GET /collection-flow/documents)"

echo
echo "What the product is told"
check "a message arrived for each change of status so far" wait_until 45 has_delivered "$case_a" 3
check "in their order: handed in, new photos asked for, handed in again" test "$(statuses "$case_a" /hook)" = 'submitted resubmission_requested submitted '
first="$(messages "$case_a" /hook | head -1)"
signature="$(printf '%s' "$first" | cut -f2)"
body="$(printf '%s' "$first" | cut -f4)"
time="${signature#t=}"
time="${time%%,*}"
secret="$(sql "select \"authenticationConfiguration\"->>'verificationWebhookSecret' from \"Customer\" where id = '$customer'")"
check "each message is signed with the product's secret, the time included" test "$signature" = "t=$time,v1=$(printf '%s.%s' "$time" "$body" | openssl dgst -sha256 -hmac "$secret" | sed 's/.* //')"
older="$(sql "select \"authenticationConfiguration\"->>'webhookSharedSecret' from \"Customer\" where id = '$customer'")"
check "nor with the secret the older webhooks send out with every message" test "$signature" != "t=$time,v1=$(printf '%s.%s' "$time" "$body" | openssl dgst -sha256 -hmac "$older" | sed 's/.* //')"
check "it is not signed with another secret" test "$signature" != "t=$time,v1=$(printf '%s.%s' "$time" "$body" | openssl dgst -sha256 -hmac 'another-secret' | sed 's/.* //')"
check "it names the verification, the person as the product knows them, and the status" test \
  "$(printf '%s' "$body" | sed 's/"id":"[^"]*"/"id":"-"/g; s/"createdAt":"[^"]*"/"createdAt":"-"/')" = \
  "{\"id\":\"-\",\"type\":\"verification.status_changed\",\"createdAt\":\"-\",\"verification\":{\"id\":\"-\",\"userId\":\"check-a-$stamp\",\"status\":\"submitted\"}}"
has_retake() { messages "$case_a" /hook | grep -Fq '"status":"resubmission_requested","retake":[{"document":"id_card","reason":"Blurry image"}]'; }
check "the request for new photos says which document and why" has_retake
check "nothing a document or a check says about the person is in any message" sh -c "! docker logs $SINK 2>/dev/null | grep -Eiq 'firstName|lastName|documentNumber|dateOfBirth|ballerineFileId|pluginsOutput|automaticChecks'"

echo
echo "After the decision"
# The product's server answers with an error from here on.
subscribe /down
expect "the reviewer approves the ID card" 200 "$(decide "$case_a" id_card~id_card approve)"
check "the case is approved" test "$(case_state "$case_a")" = approved
check "and reported as approved" test "$(verification_status "$case_a")" = approved
kept_for_retry() { [ "$(notification "$case_a" approved "state || ' ' || attempts || ' ' || \"lastError\"")" = 'pending 1 http-500' ]; }
check "a message the product's server answers with an error is kept for another try" wait_until 30 kept_for_retry
check "the next try is set for about a minute later" test "$(notification "$case_a" approved "\"nextAttemptAt\" > now() + interval '30 seconds' and \"nextAttemptAt\" < now() + interval '90 seconds'")" = t
subscribe /hook
# The server answers again. The minute until the next try is skipped here.
sql "update \"VerificationNotification\" set \"nextAttemptAt\" = now() where \"workflowRuntimeDataId\" = '$case_a' and state = 'pending'" >/dev/null
check "it is delivered once the server answers again" wait_until 30 has_delivered "$case_a" 4
check "so the product hears of the approval" test "$(statuses "$case_a" /hook)" = 'submitted resubmission_requested submitted approved '
check "the older webhooks, which send a whole case, sent nothing" test -z "$(received | awk -F'\t' '$1 == "/whole-case"')"
expect "an approved verification takes no new link" 409 "$(verifications POST "/$case_a/link")"
old_token="$(planted_token "$case_a" "$user_a")"
expect "a closed case takes no new document" 409 "$(upload "$old_token" "$user_a" drivers_license drivers_license)"
expect "no new photo" 409 "$(replace_photo "$old_token" "$card_doc_a")"
expect "no new list of documents" 409 "$(send_list "$old_token" "$(listing "$passport_a")")"
expect "and cannot be handed in" 409 "$(hand_in "$old_token")"
expect "A can be verified again afterwards" 201 "$(verifications POST '' "{\"userId\":\"check-a-$stamp\"}")"

echo
echo "Links"
expect "asking again for B, who has not handed in, returns the same verification" 200 "$(verifications POST '' "{\"userId\":\"check-b-$stamp\"}")"
check "it is the same verification" test "$(field id <"$WORK/body")" = "$case_b"
token_b2="$(link_token)"
check "with a new link" test -n "$token_b2" -a "$token_b2" != "$token_b"
expect "B's earlier link stops working" 401 "$(status "$token_b" GET /collection-flow/user)"
expect "and the page is not told anything about it" 401 "$(status "$token_b" GET /collection-flow/link)"
expect "an unknown token is refused" 401 "$(status 00000000-0000-4000-8000-000000000000 GET /collection-flow/link)"
expect "so is text that is no token" 401 "$(status "x'--" GET /collection-flow/link)"
expect "a verification that does not exist is not found" 404 "$(verifications GET /no-such-verification)"
if [ -n "$other_case" ]; then
  expect "a case of another workflow is not a verification" 404 "$(verifications GET "/$other_case")"
  expect "and gets no link" 404 "$(verifications POST "/$other_case/link")"
else
  echo "skipped reading a case of another workflow as a verification (no case of another workflow here)"
fi
token_b="$token_b2"

echo
echo "Endpoints the verification page does not use"
expect "replace the whole case" 404 "$(json "$token_b" PUT /collection-flow/sync '{"data":{"context":{},"endUser":{"approvalState":"APPROVED"}}}')"
expect "send a workflow event" 404 "$(json "$token_b" POST /collection-flow/send-event '{"eventName":"SUBMIT"}')"
expect "final submission" 404 "$(json "$token_b" POST /collection-flow/final-submission '{"eventName":"approve","context":{}}')"
expect "change any person" 404 "$(json "$token_b" PUT "/collection-flow/entity/$user_a" '{"firstName":"x","lastName":"y"}')"
expect "delete any person" 404 "$(status "$token_b" DELETE "/collection-flow/entity/$user_a")"
expect "change one's own record" 404 "$(json "$token_b" POST /collection-flow/end-user '{"firstName":"x","lastName":"y","approvalState":"APPROVED"}')"
expect "read the customer's configuration" 404 "$(status "$token_b" GET /collection-flow/customer)"
expect "read the whole case" 404 "$(status "$token_b" GET /collection-flow/context)"
expect "vendor lookup" 404 "$(status "$token_b" GET '/collection-flow/business/business-information?registrationNumber=1&countryCode=GB')"

echo
echo "What a person can read"
expect "B reads their own record" 200 "$(status "$token_b" GET /collection-flow/user)"
check "it holds no screening or approval data" sh -c "! grep -Eq 'amlHits|activeMonitorings|approvalState|stateReason' '$WORK/body'"
expect "an unknown token is refused" 401 "$(status 00000000-0000-4000-8000-000000000000 GET /collection-flow/user)"
expect "so is text that is no token" 401 "$(status "x'--" GET /collection-flow/user)"
check "no token is copied into a case" test "$(sql "select count(*) from \"WorkflowRuntimeData\" where id in ('$case_a', '$case_b') and (context::text like '%$token_a%' or context::text like '%$token_b%')")" = 0

echo
echo "Calls that need no login"
body='{"decision":"approved"}'
signature="$(printf '%s' "$body" | openssl dgst -sha256 -hmac '' | sed 's/.* //')"
expect "a hook cannot write into a verification, whatever its signature" 403 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' \
  -X POST "$API/external/workflows/$case_b/hook/approve?resultDestination=pluginsOutput.x" \
  -H 'Content-Type: application/json' -H "x-hmac-signature: $signature" -d "$body")"
if [ -n "$other_case" ]; then
  expect "and one signed with an empty secret is refused for any other case" 401 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' \
    -X POST "$API/external/workflows/$other_case/hook/approve?resultDestination=pluginsOutput.x" \
    -H 'Content-Type: application/json' -H "x-hmac-signature: $signature" -d "$body")"
else
  echo "skipped a hook on a case of another workflow (no such case here)"
fi
check "B's case is untouched" test "$(case_state "$case_b")" = awaiting_capture

echo
echo "A reviewer cannot redirect a case's webhooks"
if [ -n "$other_case" ]; then
  session PATCH "/external/workflows/$other_case" '{"config":{"subscriptions":[{"type":"webhook","url":"https://example.com/elsewhere","events":["workflow.completed"]}]}}' >/dev/null
  check "a change of a case's configuration sent with an update is not stored" test "$(sql "select count(*) from \"WorkflowRuntimeData\" where id = '$other_case' and config::text like '%example.com/elsewhere%'")" = 0
  review PATCH "/workflows/$other_case" '{"config":{"subscriptions":[{"type":"webhook","url":"https://example.com/elsewhere","events":["workflow.completed"]}]}}' >/dev/null
  check "nor through the reviewers' route" test "$(sql "select count(*) from \"WorkflowRuntimeData\" where id = '$other_case' and config::text like '%example.com/elsewhere%'")" = 0
else
  echo "skipped redirecting a case's webhooks (no case of another workflow here)"
fi

echo
echo "Who looked at a verification"
audit() { sql "select count(*) from \"VerificationAuditEvent\" where \"verificationId\" = '$1' and action = '$2' $3"; }
# Deciding on documents above was recorded as well: the case comes back with each decision.
viewed_before="$(audit "$case_a" verification.viewed "and \"actorType\" = 'reviewer' and \"actorId\" is not null")"
check "the reviewer's decisions on A's documents are in the audit log" test "$viewed_before" -ge 1
expect "a reviewer opens A's case" 200 "$(review GET "/workflows/$case_a" '')"
check "it is in the audit log, with the reviewer" test "$(audit "$case_a" verification.viewed "and \"actorType\" = 'reviewer' and \"actorId\" is not null")" = $((viewed_before + 1))
expect "and one of its photos" 200 "$(review GET "/storage/content/$file_a" '')"
check "that is in the log too, with the file" test "$(audit "$case_a" verification.photo_viewed "and detail->>'fileId' = '$file_a'")" = 1
expect "and the person" 200 "$(review GET "/end-users/$user_a" '')"
check "and that" test "$(audit "$case_a" verification.person_viewed '')" = 1
# Some demo cases of other workflows cannot be shown at all; only the log matters here.
if [ -n "$other_case" ]; then
  review GET "/workflows/$other_case" '' >/dev/null
  check "opening a case of another workflow leaves no entry" test "$(sql "select count(*) from \"VerificationAuditEvent\" where \"verificationId\" = '$other_case'")" = 0
else
  echo "skipped the audit log for a case of another workflow (no case of another workflow here)"
fi
# Read first, so a failed query fails the check instead of passing it.
if audit_rows="$(sql 'select row_to_json(e)::text from "VerificationAuditEvent" e')"; then
  check "the log holds no names or ids of the product's" sh -c '! printf "%s" "$1" | grep -q check-' - "$audit_rows"
else
  check "the audit log can be read" false
fi

echo
echo "General-purpose routes do not reach a verification"
project_a="$(sql "select \"projectId\" from \"WorkflowRuntimeData\" where id = '$case_a'")"
expect "a reviewer cannot list every case with its data" 401 "$(session GET /external/workflows '')"
expect "nor read A's documents through the document routes" 403 "$(session GET "/external/documents/$user_a/$case_a" '')"
expect "nor through the document tracker" 403 "$(session GET "/external/documents/tracker/$case_a" '')"
expect "nor delete one of them there" 403 "$(session DELETE /external/documents "{\"ids\":[\"$doc_a\"]}")"
check "which is still there" test "$(sql "select count(*) from \"Document\" where id = '$doc_a'")" = 1
expect "nor decide on one there" 403 "$(session PATCH "/external/documents/$doc_a/decision" '{"decision":"approve"}')"
expect "nor swap one of its files there" 403 "$(curl -s -m 30 -b "$WORK/cookies" -o "$WORK/body" -w '%{http_code}' -X POST "$API/external/documents/$case_a/$(sql "select df.id from \"DocumentFile\" df where df.\"documentId\" = '$doc_a' limit 1")" -F "file=@$WORK/photo.png;type=image/png")"
documents_before="$(sql "select count(*) from \"Document\" where \"workflowRuntimeDataId\" = '$case_a'")"
expect "the product's key does not reach the document routes at all" 401 "$(curl -s -m 30 -o "$WORK/body" -w '%{http_code}' -X POST "$API/external/documents" \
  -H @<(printf 'Authorization: Bearer %s\n' "$(api_key)") -F "file=@$WORK/photo.png;type=image/png" \
  --form-string category=passport --form-string type=passport --form-string issuingVersion=1 \
  --form-string issuingCountry=ZZ --form-string version=1 --form-string status=provided \
  --form-string 'properties={}' --form-string 'metadata={}' \
  --form-string "workflowRuntimeDataId=$case_a" --form-string "endUserId=$user_a")"
check "so A's case holds no document it did not take in itself" test "$(sql "select count(*) from \"Document\" where \"workflowRuntimeDataId\" = '$case_a'")" = "$documents_before"
expect "a reviewer cannot list every person with their record" 401 "$(session GET /external/end-users '')"
expect "nor through the reviewers' route" 401 "$(review GET /end-users '')"
before="$(audit "$case_a" verification.person_viewed '')"
expect "a reviewer reads people by their ids" 200 "$(session POST /external/end-users/by-ids "{\"ids\":[\"$user_a\"]}")"
check "that is in the audit log, with the person" test "$(audit "$case_a" verification.person_viewed "and detail->>'endUserId' = '$user_a'")" = $((before + 1))
expect "a reviewer cannot create a filter, which could probe the cases' data" 401 "$(session POST /external/filters '{"name":"probe","entity":"individuals","query":{"where":{}}}')"
# Only where the demo's other workflows exist; a real server has the verification workflow alone.
if [ "$(sql "select count(*) from \"WorkflowDefinition\" where id = 'kyc-manual-review'")" = 1 ]; then
  expect "a case cannot be linked to a person who does not exist in its project" 400 "$(session POST /case-management "{\"workflowId\":\"kyc-manual-review\",\"context\":{\"entity\":{\"type\":\"individual\",\"ballerineEntityId\":\"no-such-person-$stamp\",\"data\":{}},\"documents\":[]}}")"
  expect "a case of another workflow is opened for A" 200 "$(session POST /case-management "{\"workflowId\":\"kyc-manual-review\",\"context\":{\"entity\":{\"type\":\"individual\",\"ballerineEntityId\":\"$user_a\",\"data\":{}},\"documents\":[]}}")"
  via_case="$(sql "select id from \"WorkflowRuntimeData\" where \"endUserId\" = '$user_a' and \"workflowDefinitionId\" <> 'kyc-link' order by \"createdAt\" desc limit 1")"
  review GET "/workflows/$via_case" '' >/dev/null
  check "opening it records A's record as seen through it" test "$(audit "$case_a" verification.person_viewed "and detail->>'viaCaseId' = '$via_case'")" -ge 1
  # Not part of what is deleted below: a case of another workflow keeps the person's record.
  sql "delete from \"WorkflowRuntimeData\" where id = '$via_case'" >/dev/null
else
  echo "skipped a case of another workflow (no kyc-manual-review workflow here)"
fi
expect "a reviewer cannot name another project to read A's case" 401 "$(review GET "/workflows/$case_a?projectIds[]=some-other-project" '')"
expect "but may name their own" 200 "$(review GET "/workflows/$case_a?projectIds[]=$project_a" '')"

echo
echo "Deleting"
stored_paths() { sql "select f.\"fileNameOnDisk\" from \"File\" f join \"DocumentFile\" df on df.\"fileId\" = f.id join \"Document\" d on d.id = df.\"documentId\" where d.\"workflowRuntimeDataId\" = '$1'"; }
on_disk() {
  if [ -n "$STORED_FILES_DIR" ]; then
    for f in $1; do test -e "$STORED_FILES_DIR/${f#s3://*/}" && echo "$f"; done
    true
  else
    docker exec -w "$STORED_FILES_ROOT" "$BACKEND" sh -c 'for f in "$@"; do test -e "$f" && echo "$f"; done; true' sh $1
  fi
}
paths_a="$(stored_paths "$case_a" | tr '\n' ' ')"
check "A's photos are stored" test -n "$(on_disk "$paths_a")"
check "each photo is stored once: no copy is kept under the person's id" test "$(sql "select count(*) from \"File\" where \"userId\" = '$user_a'")" = 0
expect "a reviewer cannot delete a verification" 401 "$(session DELETE "/external/verifications/$case_a" '')"
expect "the product deletes A's verification" 204 "$(verifications DELETE "/$case_a")"
check "its case is gone" test "$(sql "select count(*) from \"WorkflowRuntimeData\" where id = '$case_a'")" = 0
check "its documents and files are gone" test "$(sql "select count(*) from \"Document\" where \"workflowRuntimeDataId\" = '$case_a'")" = 0
check "its photos are gone from storage" test -z "$(on_disk "$paths_a")"
check "its links and status messages are gone" test "$(sql "select (select count(*) from \"WorkflowRuntimeDataToken\" where \"workflowRuntimeDataId\" = '$case_a') + (select count(*) from \"VerificationNotification\" where \"workflowRuntimeDataId\" = '$case_a')")" = 0
check "A's record stays while A has another verification" test "$(sql "select count(*) from \"EndUser\" where id = '$user_a'")" = 1
check "the deletion is in the audit log, by the product" test "$(audit "$case_a" verification.deleted "and \"actorType\" = 'product' and detail->>'reason' = 'request'")" = 1
check "the reviewer's views stay in it" test "$(audit "$case_a" verification.viewed '')" -ge 1
expect "the status call no longer finds it" 404 "$(verifications GET "/$case_a")"
expect "deleting it again finds nothing" 404 "$(verifications DELETE "/$case_a")"
expect "the product deletes everything about A" 200 "$(verifications DELETE "?userId=check-a-$stamp")"
check "one more verification of A's was deleted" grep -q '"deleted":1' "$WORK/body"
check "A's record is gone" test "$(sql "select count(*) from \"EndUser\" where id = '$user_a' or (\"correlationId\" = 'check-a-$stamp')")" = 0
check "no verification of A's is left" test "$(sql "select count(*) from \"WorkflowRuntimeData\" w join \"EndUser\" u on u.id = w.\"endUserId\" where u.\"correlationId\" = 'check-a-$stamp'")" = 0
expect "nothing is left to delete" 404 "$(verifications DELETE "?userId=check-a-$stamp")"
expect "a user id that is no id is refused" 400 "$(verifications DELETE "?userId=a%3Ab")"
check "B was not touched" test "$(case_state "$case_b")" = awaiting_capture

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed."
