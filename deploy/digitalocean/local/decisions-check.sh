#!/usr/bin/env bash
# Hands in verifications the way the page does and checks what the backend decides about them
# without a reviewer (services/workflows-service/.../checks/automatic-decision.ts):
#
#   - an expired passport is rejected;
#   - a passport in a name with nothing in common with the one the product gave is rejected;
#   - the same passport is not rejected once the product corrects the name;
#   - a person the product knows by an email address only is not checked for a name, and is
#     listed under the name on their passport;
#   - a passport without a portrait is sent back for new photos, with advice for the person;
#   - photos that are no pictures are sent back twice, then left to a reviewer;
#   - the product's server can read what a verification holds about the person, with its key
#     only, and each read is in the audit log.
#
# Run by rehearse.sh decisions, which sets API_URL and API_KEY. The
# documents are drawn here from the ICAO 9303 specimen (a fictional person from "Utopia"); no
# real document or face is used, so nothing here can be approved. The verifications it creates
# are deleted again.
set -uo pipefail

API="${API_URL:?}"
API_KEY="${API_KEY:?}"
POSTGRES="${POSTGRES:-kyc-db-1}"
VERIFICATION="${VERIFICATION:-kyc-verification-1}"
SQL_USER="${SQL_USER:-kyc_admin}"
SQL_DB="${SQL_DB:-kyc}"
WORK="$(mktemp -d)"
stamp="$(date +%s)"
created=()
failures=0

finish() {
  local id
  for id in "${created[@]:-}"; do
    [ -z "$id" ] || product DELETE "/$id" >/dev/null
  done
  rm -rf "$WORK"
}
trap finish EXIT

field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
sql() { docker exec "$POSTGRES" psql -U "$SQL_USER" -d "$SQL_DB" -At -c "$1"; }
check() { # check <description> <command...>
  local description="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    echo "ok      $description"
  else
    echo "FAILED  $description"
    failures=$((failures + 1))
  fi
}
is() { # is <description> <expected> <actual>
  if [ "$2" = "$3" ]; then
    echo "ok      $1"
  else
    echo "FAILED  $1 (expected '$2', got '$3')"
    failures=$((failures + 1))
  fi
}
# product <method> <path> [json]: a call of the product's server. Prints the HTTP status.
product() {
  curl -s -m 30 -o "$WORK/body" -w '%{http_code}' -X "$1" "$API/external/verifications$2" \
    -H 'Content-Type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$API_KEY") ${3:+-d "$3"}
}
# person <token> <method> <path> [curl arguments]: a call of the verification page.
person() {
  local token="$1" method="$2" path="$3"
  shift 3
  curl -s -m 60 -o "$WORK/body" -w '%{http_code}' -X "$method" "$API$path" \
    -H "Authorization: Bearer $token" "$@"
}
link_token() { sed -n 's/.*"link":"[^"]*#t=\([^"]*\)".*/\1/p' "$WORK/body"; }
case_state() { sql "select state from \"WorkflowRuntimeData\" where id = '$1'"; }
decided_state() { # decided_state <case id>: its state once the checks are over
  local state=""
  for _ in $(seq 1 120); do
    state="$(case_state "$1")"
    [ "$state" != automatic_checks ] && break
    sleep 1
  done
  echo "$state"
}
decision() { # decision <case id> <field of the stored decision>
  sql "select context #>> '{pluginsOutput,identityChecks,automaticDecision,$2}' from \"WorkflowRuntimeData\" where id = '$1'"
}
reported() { # reported <case id>: the status the product is given
  product GET "/$1" >/dev/null
  field status <"$WORK/body"
}
told() { # told <case id>: the statuses the product's server took (answered with 2xx), in order
  sql "select coalesce(string_agg(status, ' ' order by \"createdAt\"), '') from \"VerificationNotification\" where \"workflowRuntimeDataId\" = '$1' and state = 'delivered'"
}
# was_told <case id> <statuses>: messages are sent every few seconds, so this waits for them.
was_told() {
  for _ in $(seq 1 60); do
    [ "$(told "$1")" = "$2" ] && return 0
    sleep 1
  done
  return 1
}
details() { # details <case id>: what the product's server reads about the person. Prints the HTTP status.
  product GET "/$1/details"
}
holds() { # holds <text>: the last answer has it
  grep -qF -- "$1" "$WORK/body"
}
audited() { # audited <case id>: the outcomes in the audit log, in order
  sql "select string_agg(detail->>'outcome', ' ' order by \"createdAt\") from \"VerificationAuditEvent\" where \"verificationId\" = '$1' and action = 'verification.decided_automatically' and \"actorType\" = 'system'"
}

# draw <file> page <expiry yymmdd> | draw <file> plain: a picture made in the verification
# service's container, which has the libraries. The page is a passport data page without a
# portrait; plain is a picture of nothing. Each has a mark of its own, so no two are one file.
draw() {
  docker exec -i -e KIND="$2" -e EXPIRY="${3:-}" -e MARK="$RANDOM$RANDOM" "$VERIFICATION" python -I - >"$1" <<'EOF'
import io, os, sys
from PIL import Image, ImageDraw, ImageFont

def digit(text):
    value = lambda c: 0 if c == '<' else int(c) if c.isdigit() else ord(c) - 55
    return str(sum(value(c) * (7, 3, 1)[i % 3] for i, c in enumerate(text)) % 10)

page = Image.new('RGB', (1400, 950), (236, 234, 226))
draw = ImageDraw.Draw(page)
draw.text((1200, 20), os.environ['MARK'], fill=(200, 200, 200), font=ImageFont.load_default(size=16))
if os.environ['KIND'] == 'page':
    number, birth, expiry, personal = 'L898902C3', '740812', os.environ['EXPIRY'], 'ZE184226B<<<<<'
    parts = [number + digit(number), birth + digit(birth), expiry + digit(expiry), personal + digit(personal)]
    second = f'{parts[0]}UTO{parts[1]}F{parts[2]}{parts[3]}'
    second += digit(parts[0] + parts[1] + parts[2] + parts[3])
    lines = ['P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', second]
    label = ImageFont.load_default(size=34)
    for row, text in enumerate(['PASSPORT   UTOPIA', 'Surname  ERIKSSON', 'Given names  ANNA MARIA', 'Date of birth  12 AUG 1974']):
        draw.text((520, 120 + row * 80), text, fill=(30, 30, 30), font=label)
    mono = ImageFont.load_default(size=30)
    for row, line in enumerate(lines):
        for column, character in enumerate(line):
            draw.text((60 + column * 29, 780 + row * 52), character, fill=(20, 20, 20), font=mono)
out = io.BytesIO()
page.save(out, 'JPEG', quality=92)
sys.stdout.buffer.write(out.getvalue())
EOF
  [ -s "$1" ]
}

# upload <token> <end user id> <kind> <file> <content type>: prints the stored file's id
upload() {
  person "$1" POST /collection-flow/documents -F "file=@$4;type=$5" \
    --form-string "category=$3" --form-string "type=${3}_$RANDOM" --form-string 'issuingVersion="1"' \
    --form-string 'issuingCountry=ZZ' --form-string 'version=1' --form-string 'status=provided' \
    --form-string 'properties={}' --form-string "endUserId=$2" \
    --form-string 'documentType=document' --form-string 'documentVariant=other' --form-string 'page=1' >/dev/null
  person "$1" GET "/collection-flow/documents/$(field id <"$WORK/body")" >/dev/null
  field fileId <"$WORK/body"
}
# send_photos <token> <end user id> <front file> <selfie file> <content type>: the photos are
# in the case, as when the person has taken them and not handed in yet. Prints the HTTP status.
send_photos() {
  local front selfie
  front="$(upload "$1" "$2" passport "$3" "$5")"
  selfie="$(upload "$1" "$2" selfie "$4" "$5")"
  [ -n "$front" ] && [ -n "$selfie" ] || { echo "upload failed"; return; }
  person "$1" PATCH /collection-flow/sync/context -H 'Content-Type: application/json' -d \
    "{\"context\":{\"documents\":[{\"category\":\"passport\",\"type\":\"passport\",\"issuer\":{\"country\":\"ZZ\"},\"issuingVersion\":1,\"version\":1,\"properties\":{},\"metadata\":{},\"pages\":[{\"ballerineFileId\":\"$front\",\"metadata\":{\"side\":\"front\"}},{\"ballerineFileId\":\"$selfie\",\"metadata\":{\"side\":\"selfie\"}}]}]}}"
}
# hand_in <token> <end user id> <front file> <selfie file> <content type>: the HTTP status
hand_in() {
  case "$(send_photos "$@")" in 2*) ;; *) echo "photos not taken"; return ;; esac
  person "$1" POST /collection-flow/submit
}
# start <name of the run> <first name> <last name>: sets case, user and token
start() {
  open "{\"userId\":\"decisions-$1-$stamp\",\"firstName\":\"$2\",\"lastName\":\"$3\"}"
}
# open <json>: a verification as the product asks for it. Sets case, user and token.
open() {
  product POST '' "$1" >/dev/null
  case="$(field id <"$WORK/body")"
  token="$(link_token)"
  [ -n "$case" ] && [ -n "$token" ] || { echo "ERROR: could not create a verification: $(cat "$WORK/body")" >&2; exit 1; }
  created+=("$case")
  user="$(sql "select \"endUserId\" from \"WorkflowRuntimeData\" where id = '$case'")"
  person "$token" POST /collection-flow/consent -H 'Content-Type: application/json' -d '{"version":"2026-12-11"}' >/dev/null
}
new_link() { # the person's next link, after new photos were asked for
  product POST "/$case/link" '{}' >/dev/null
  token="$(link_token)"
}

next_year="$(date -d '+1 year' +%y%m%d)"
draw "$WORK/expired.jpg" page 120415 && draw "$WORK/valid.jpg" page "$next_year" &&
  draw "$WORK/valid-2.jpg" page "$next_year" && draw "$WORK/valid-3.jpg" page "$next_year" &&
  draw "$WORK/plain.jpg" plain ||
  { echo "ERROR: could not draw the test documents in $VERIFICATION." >&2; exit 1; }
# A PNG as far as its header goes: taken as a photo when uploaded, and no picture to read.
for name in a b c d e f g h; do printf '\x89PNG\r\n\x1a\n\0\0\0\rIHDR%s' "$name" >"$WORK/none-$name.png"; done

echo "An expired passport"
start expired Anna Eriksson
is "the person hands it in" 200 "$(hand_in "$token" "$user" "$WORK/expired.jpg" "$WORK/plain.jpg" image/jpeg)"
is "it is rejected without a reviewer" rejected "$(decided_state "$case")"
is "for being expired" '["document-expired"]' "$(decision "$case" reasons)"
is "the product is given the status" rejected "$(reported "$case")"
is "every document carries the decision" 'rejected|Decided automatically|The document has expired' \
  "$(sql "select concat_ws('|', d #>> '{decision,status}', d #>> '{decision,comment}', d #>> '{decision,rejectionReason}') from \"WorkflowRuntimeData\", jsonb_array_elements(context->'documents') d where id = '$case'")"
check "the product's server was told: handed in, then rejected" was_told "$case" 'submitted rejected'
is "the audit log says what was decided, by the service" reject "$(audited "$case")"
is "a rejected verification takes no new link" 409 "$(product POST "/$case/link" '{}')"

echo
echo "What the product's server reads about that person"
is "the status request holds the status" rejected "$(reported "$case")"
check "and nothing about the person" sh -c '! grep -qE "L898902C3|1974|documents" "$1"' sh "$WORK/body"
is "the details are given to the product's server" 200 "$(details "$case")"
check "with the status" holds '"status":"rejected"'
check "the document number" holds '"documentNumber":"L898902C3"'
check "the date of birth" holds '"dateOfBirth":"1974-08-12"'
check "the nationality and the kind of document" grep -q '"type":"passport".*"nationality":"UTO"' "$WORK/body"
check "what was decided, and why" holds '"decision":{"status":"rejected","reason":"The document has expired"}'
check "what the checks found" holds '{"code":"document-expired","description":"The document has expired"}'
check "that the zone of the document holds" holds '"readFrom":"mrz","machineReadableZoneValid":true'
check "that no reviewer changed a value" holds '"correctedByReviewer":[]'
check "and not where the photos are kept" sh -c '! grep -qE "ballerineFileId|pages|hashes|photos" "$1"' sh "$WORK/body"
is "the audit log says the product read them" 1 \
  "$(sql "select count(*) from \"VerificationAuditEvent\" where \"verificationId\" = '$case' and action = 'verification.details_read' and \"actorType\" = 'product'")"
is "and with which API key" 1 \
  "$(sql "select count(*) from \"VerificationAuditEvent\" e join \"ApiKey\" k on k.id = e.\"actorId\" where e.\"verificationId\" = '$case' and e.action = 'verification.details_read' and k.\"deletedAt\" is null")"
is "nobody reads them without the key" 401 \
  "$(curl -s -m 30 -o /dev/null -w '%{http_code}' "$API/external/verifications/$case/details")"
is "or with a link of the person" 401 \
  "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "$API/external/verifications/$case/details")"
is "a verification that does not exist has none" 404 "$(details "no-such-verification")"
is "the product deletes the verification" 204 "$(product DELETE "/$case")"
is "and its details are gone" 404 "$(details "$case")"
is "the audit log names the key that deleted it" 1 \
  "$(sql "select count(*) from \"VerificationAuditEvent\" e join \"ApiKey\" k on k.id = e.\"actorId\" where e.\"verificationId\" = '$case' and e.action = 'verification.deleted' and e.\"actorType\" = 'product'")"

echo
echo "A passport in another name than the product gave"
start name Deniz Ozturk
is "the person hands it in" 200 "$(hand_in "$token" "$user" "$WORK/valid.jpg" "$WORK/plain.jpg" image/jpeg)"
is "it is rejected" rejected "$(decided_state "$case")"
is "for the name" '["name-differs-from-the-one-given"]' "$(decision "$case" reasons)"

echo
echo "The same passport, after the product corrected the name it gave, without a portrait"
start retake Deniz Ozturk
product POST '' "{\"userId\":\"decisions-retake-$stamp\",\"firstName\":\"anna\",\"lastName\":\"ERIKSSON\"}" >/dev/null
is "the open verification is the same one" "$case" "$(field id <"$WORK/body")"
token="$(link_token)"
is "the person hands it in" 200 "$(hand_in "$token" "$user" "$WORK/valid-2.jpg" "$WORK/plain.jpg" image/jpeg)"
is "the person is asked for new photos" revision "$(decided_state "$case")"
is "which the product is told" resubmission_requested "$(reported "$case")"
check "with advice for the person, and nothing of what the checks found" \
  grep -q '"retake":\[{"document":"passport","reason":"We could not read your document\.' "$WORK/body"
is "the request is counted" 1 "$(decision "$case" retakes)"

echo
echo "A person the product knows by an email address only"
address="decisions-$stamp@example.test"
open "{\"userId\":\"$address\",\"email\":\"$address\"}"
product GET "/$case" >/dev/null
is "the address serves as the product's id of the person" "$address" "$(field userId <"$WORK/body")"
is "the person's link, while it works, does not open the details" 401 \
  "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "$API/external/verifications/$case/details")"
is "the person hands in a passport" 200 "$(hand_in "$token" "$user" "$WORK/valid-3.jpg" "$WORK/plain.jpg" image/jpeg)"
is "no name was given, so none is held against them" revision "$(decided_state "$case")"
check "and the name is no reason for the new photos" \
  sh -c '! printf %s "$1" | grep -q name-' sh "$(decision "$case" reasons)"
# The name as the checks read it: the letters drawn here are not a passport's, and one of them
# is read as another.
read_name="$(sql "select concat_ws('|', context #>> '{documents,0,properties,firstName}', context #>> '{documents,0,properties,lastName}') from \"WorkflowRuntimeData\" where id = '$case'")"
check "the passport's name was read" grep -q '^ANNA MAR.A|ER.KSSON$' <<<"$read_name"
is "the person is listed under it, with the address" "$read_name|$address" \
  "$(sql "select concat_ws('|', \"firstName\", \"lastName\", email) from \"EndUser\" where id = '$user'")"
is "the product's server reads the details" 200 "$(details "$case")"
check "the address it gave" holds "\"email\":\"$address\""
check "and the name it did not know" grep -qE '"firstName":"ANNA MAR.A","lastName":"ER.KSSON"' "$WORK/body"
check "while new photos are asked for" holds '"status":"resubmission_requested"'
check "with what the checks found in the photos" holds '"readFrom":"mrz"'
check "and the person's consent" holds '"consent":{"givenAt":"'
new_link
is "the person takes new photos and has not handed in yet" 200 \
  "$(send_photos "$token" "$user" "$WORK/none-g.png" "$WORK/none-h.png" image/png)"
is "the product's server reads the details again" 200 "$(details "$case")"
check "nothing found in the earlier photos is said of the new ones" holds '"checks":null'
check "nor what was decided about them" holds '"automaticDecision":null'
check "and the name read from the earlier photo is gone" holds '"firstName":null'

echo
echo "Photos that are no pictures"
start none Check Person
is "the person hands them in" 200 "$(hand_in "$token" "$user" "$WORK/none-a.png" "$WORK/none-b.png" image/png)"
is "and is asked for new photos" revision "$(decided_state "$case")"
new_link
is "hands in others" 200 "$(hand_in "$token" "$user" "$WORK/none-c.png" "$WORK/none-d.png" image/png)"
is "and is asked a second time" revision "$(decided_state "$case")"
is "which is counted" 2 "$(decision "$case" retakes)"
new_link
is "hands in a third set" 200 "$(hand_in "$token" "$user" "$WORK/none-e.png" "$WORK/none-f.png" image/png)"
is "which is left to a reviewer, not rejected" manual_review "$(decided_state "$case")"
is "and reported as handed in" submitted "$(reported "$case")"
is "the audit log holds all three decisions" 'retake retake review' "$(audited "$case")"
check "the product's server heard each change, in order" \
  was_told "$case" 'submitted resubmission_requested submitted resubmission_requested submitted'

echo
if [ "$failures" = 0 ]; then
  echo "All checks passed."
else
  echo "$failures check(s) FAILED."
  exit 1
fi
