#!/usr/bin/env bash
# Sends the requests a dishonest holder of a verification link could send, to the local demo
# backend, and checks that each one is refused. Needs the stack running (run.sh start).
# It creates two demo verifications and leaves them in the demo database.
set -uo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")/.." && pwd)"
API="${API_URL:-http://localhost:3000/api/v1}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

api_key() { grep -m1 '^API_KEY=' "$DEPLOY_DIR/.env" | cut -d= -f2-; }
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
integration() {
  curl -s -m 30 -X POST "$API/external/workflows/$1" -H 'Content-Type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$(api_key)") -d "$2"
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

new_case() { # prints "<case id> <end user id> <token>"
  local answer case_id end_user
  answer="$(integration run "{\"workflowId\":\"kyc-manual-review\",\"context\":{\"entity\":{\"type\":\"individual\",\"id\":\"$1\",\"data\":{\"firstName\":\"Check\",\"lastName\":\"User\"}},\"documents\":[]}}")"
  case_id="$(echo "$answer" | field workflowRuntimeId)"
  end_user="$(echo "$answer" | field ballerineEntityId)"
  integration create-token "{\"workflowRuntimeDataId\":\"$case_id\",\"endUserId\":\"$end_user\",\"expiry\":1}" >"$WORK/token"
  echo "$case_id $end_user $(field token <"$WORK/token")"
}
upload() { # upload <token> <end user id> <category> <type>: the HTTP status
  status "$1" POST /collection-flow/documents -F "file=@$WORK/photo.png;type=image/png" \
    --form-string "category=$3" --form-string "type=$4" --form-string 'issuingVersion="1"' \
    --form-string 'issuingCountry=ZZ' --form-string 'version=1' --form-string 'status=provided' \
    --form-string 'properties={}' --form-string "endUserId=$2" \
    --form-string 'documentType=document' --form-string 'documentVariant=other' --form-string 'page=1'
}
sql() { docker exec postgres psql -U admin -d postgres -At -c "$1"; }
replace_photo() { # replace_photo <token> <document id>: the HTTP status
  status "$1" PUT "/collection-flow/documents/$2" -F "file=@$WORK/photo.png;type=image/png" \
    --form-string documentType=document --form-string documentVariant=other --form-string page=1
}
# What a reviewer does in the back office, written straight into the case.
decide() { # decide <case id> <decision>
  sql "update \"WorkflowRuntimeData\" set context = jsonb_set(context, '{documents,0,decision}', '{\"status\":\"$2\"}') where id = '$1'" >/dev/null
}
first_document() { # first_document <case id> <json path>
  sql "select context #>> '{documents,0,$2}' from \"WorkflowRuntimeData\" where id = '$1'"
}
case_state() {
  docker exec postgres psql -U admin -d postgres -At \
    -c "select state from \"WorkflowRuntimeData\" where id = '$1'"
}

printf '\x89PNG\r\n\x1a\n' >"$WORK/photo.png"
stamp="$(date +%s)"
read -r case_a user_a token_a <<<"$(new_case "check-a-$stamp")"
read -r case_b user_b token_b <<<"$(new_case "check-b-$stamp")"
if [ -z "$token_a" ] || [ -z "$token_b" ]; then
  echo "Could not create the two test verifications. Is the stack running?" >&2
  exit 1
fi
echo "ok      the first token request of a case returns a token"

echo
echo "Another person's documents"
expect "B uploads a document" 201 "$(upload "$token_b" "$user_b" selfie selfie)"
doc_b="$(field id <"$WORK/body")"
status "$token_b" GET "/collection-flow/documents/$doc_b" >/dev/null
file_b="$(field fileId <"$WORK/body")"
expect "A cannot read B's document" 404 "$(status "$token_a" GET "/collection-flow/documents/$doc_b")"
expect "A cannot replace B's document" 404 "$(status "$token_a" PUT "/collection-flow/documents/$doc_b" \
  -F "file=@$WORK/photo.png;type=image/png" --form-string documentType=document --form-string documentVariant=other --form-string page=1)"
expect "A cannot delete B's document" 404 "$(status "$token_a" DELETE "/collection-flow/documents/$doc_b")"
expect "A cannot delete the files of B's document" 404 "$(status "$token_a" DELETE "/collection-flow/documents/$doc_b/files")"
expect "B cannot delete their own document either" 404 "$(status "$token_b" DELETE "/collection-flow/documents/$doc_b")"
expect "nor its files" 404 "$(status "$token_b" DELETE "/collection-flow/documents/$doc_b/files")"
expect "B's document is still there" 200 "$(status "$token_b" GET "/collection-flow/documents/$doc_b")"
expect "A cannot add a document in B's name" 403 "$(upload "$token_a" "$user_b" selfie selfie)"

echo
echo "Approving one's own case"
approved='{"context":{"documents":[{"category":"passport","type":"passport","issuer":{"country":"ZZ"},"issuingVersion":1,"version":1,"properties":{},"pages":[],"decision":{"status":"approved"}}]}}'
expect "A cannot write a decision into the case" 400 "$(json "$token_a" PATCH /collection-flow/sync/context "$approved")"
expect "A cannot write check results into the case" 400 "$(json "$token_a" PATCH /collection-flow/sync/context '{"context":{"pluginsOutput":{"kyc":{"result":"clear"}}}}')"
expect "A uploads a document" 201 "$(upload "$token_a" "$user_a" selfie selfie)"
doc_a="$(field id <"$WORK/body")"
status "$token_a" GET "/collection-flow/documents/$doc_a" >/dev/null
file_a="$(field fileId <"$WORK/body")"
listing() { echo "{\"context\":{\"documents\":[{\"category\":\"passport\",\"type\":\"passport\",\"issuer\":{\"country\":\"ZZ\"},\"issuingVersion\":1,\"version\":1,\"properties\":{},\"metadata\":{},\"pages\":[{\"ballerineFileId\":\"$1\",\"metadata\":{\"side\":\"front\"}}]}]}}"; }
expect "A cannot list B's file as a page of A's document" 400 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_b")")"
expect "A cannot list a document under a name spelled another way" 400 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a" | sed 's/"type":"passport"/"type":"Passport\/x"/')")"
expect "A can list the uploaded document" 200 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a")")"
expect "sending the list again is accepted" 200 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a")")"
check "the case holds the document once" test "$(docker exec postgres psql -U admin -d postgres -At \
  -c "select jsonb_array_length(context->'documents') from \"WorkflowRuntimeData\" where id = '$case_a'")" = 1
check "A's case is still waiting for review" test "$(case_state "$case_a")" = manual_review

echo
echo "Changing photos after the reviewer decided"
decide "$case_a" revision
expect "asked for a new photo, A replaces it" 200 "$(replace_photo "$token_a" "$doc_a")"
file_a2="$(field fileId <"$WORK/body")"
check "the new photo is a new file" test -n "$file_a2" -a "$file_a2" != "$file_a"
expect "and sends the document again" 200 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a2")")"
check "the request for a new photo is cleared" test -z "$(first_document "$case_a" 'decision,status')"
check "the document shows the new photo" test "$(first_document "$case_a" 'pages,0,ballerineFileId')" = "$file_a2"
decide "$case_a" approved
expect "A cannot replace a photo the reviewer approved" 409 "$(replace_photo "$token_a" "$doc_a")"
expect "A uploads another photo" 201 "$(upload "$token_a" "$user_a" id_card id_card)"
status "$token_a" GET "/collection-flow/documents/$(field id <"$WORK/body")" >/dev/null
file_a3="$(field fileId <"$WORK/body")"
expect "A cannot put it under the approved document" 409 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a3")")"
expect "sending the approved document again, unchanged, is accepted" 200 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a2")")"
check "the approved document still shows the photo that was reviewed" test "$(first_document "$case_a" 'pages,0,ballerineFileId')" = "$file_a2"
check "and is still approved" test "$(first_document "$case_a" 'decision,status')" = approved
check "the case holds the document once" test "$(sql "select jsonb_array_length(context->'documents') from \"WorkflowRuntimeData\" where id = '$case_a'")" = 1
sql "update \"WorkflowRuntimeData\" set status = 'completed' where id = '$case_a'" >/dev/null
expect "a closed case takes no new document" 409 "$(upload "$token_a" "$user_a" voter_id voter_id)"
expect "no new photo" 409 "$(replace_photo "$token_a" "$doc_a")"
expect "and no new list of documents" 409 "$(json "$token_a" PATCH /collection-flow/sync/context "$(listing "$file_a3")")"

echo
echo "Endpoints the verification page does not use"
expect "replace the whole case" 404 "$(json "$token_a" PUT /collection-flow/sync '{"data":{"context":{},"endUser":{"approvalState":"APPROVED"}}}')"
expect "send a workflow event" 404 "$(json "$token_a" POST /collection-flow/send-event '{"eventName":"approve"}')"
expect "final submission" 404 "$(json "$token_a" POST /collection-flow/final-submission '{"eventName":"approve","context":{}}')"
expect "change any person" 404 "$(json "$token_a" PUT "/collection-flow/entity/$user_b" '{"firstName":"x","lastName":"y"}')"
expect "delete any person" 404 "$(status "$token_a" DELETE "/collection-flow/entity/$user_b")"
expect "change one's own record" 404 "$(json "$token_a" POST /collection-flow/end-user '{"firstName":"x","lastName":"y","approvalState":"APPROVED"}')"
expect "read the customer's configuration" 404 "$(status "$token_a" GET /collection-flow/customer)"
expect "read the whole case" 404 "$(status "$token_a" GET /collection-flow/context)"
expect "vendor lookup" 404 "$(status "$token_a" GET '/collection-flow/business/business-information?registrationNumber=1&countryCode=GB')"

echo
echo "What a person can read"
expect "A reads their own record" 200 "$(status "$token_a" GET /collection-flow/user)"
check "it holds no screening or approval data" sh -c "! grep -Eq 'amlHits|activeMonitorings|approvalState|stateReason' '$WORK/body'"
expect "an unknown token is refused" 401 "$(status 00000000-0000-4000-8000-000000000000 GET /collection-flow/user)"
check "the token is not copied into the case" test "$(docker exec postgres psql -U admin -d postgres -At \
  -c "select count(*) from \"WorkflowRuntimeData\" where id = '$case_a' and context::text like '%$token_a%'")" = 0

echo
echo "Calls that need no login"
body='{"decision":"approved"}'
signature="$(printf '%s' "$body" | openssl dgst -sha256 -hmac '' | sed 's/.* //')"
expect "a hook signed with an empty secret is refused" 401 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' \
  -X POST "$API/external/workflows/$case_a/hook/approve?resultDestination=pluginsOutput.x" \
  -H 'Content-Type: application/json' -H "x-hmac-signature: $signature" -d "$body")"
check "B's case is untouched" test "$(case_state "$case_b")" = manual_review

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed."
