#!/usr/bin/env bash
# Local Ballerine demo: backend, Back Office, KYB app and Workflow Dashboard from the published
# images, plus the KYC web app (sdks/web-ui-sdk) built from this repo in a node:20 container.
#
#   run.sh start   Start everything with fresh demo data (wipes previous demo data). Builds the
#                  verification service on first run (several minutes, 260 MB model download).
#   run.sh kyc     Start the KYC web app on http://localhost:5202 (installs dependencies once).
#   run.sh kyc lan Build it and serve it over HTTPS on this machine's network address instead,
#                  to open verification links on a phone. Other devices on the network can
#                  reach it; rerun after changing the app's code.
#   run.sh link    Create a verification for a new demo user and print its link.
#   run.sh verification   Build and start only the document-reading and face-match service.
#   run.sh stop    Stop everything and delete the demo data.
#   run.sh logs    Follow the backend logs.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/ballerine-demo"
# Defined (empty) so compose doesn't warn about them; start sets real secrets.
export HASHING_KEY_SECRET="${HASHING_KEY_SECRET:-}" MAGIC_LINK_AUTH_JWT_SECRET=""
KYC_CONTAINER=kyc-web-ui
NODE_IMAGE=node:20
API_URL=http://localhost:3000/api/v1
# Where the KYC web app was last started; verification links point there.
KYC_ORIGIN_FILE="$CACHE_DIR/kyc-origin"
COMPOSE=(docker compose -p ballerine --project-directory "$DEPLOY_DIR"
  -f "$DEPLOY_DIR/docker-compose.yml"
  -f "$DEPLOY_DIR/local-demo/docker-compose.local-demo.yml")

wait_for_backend() {
  echo "Waiting for the backend (database setup and demo data take about 5 minutes)..."
  until docker logs workflow-service 2>&1 | grep -q 'Nest application successfully started' &&
    [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://localhost:3000/api/v1/_health/ready)" = 204 ]; do
    if [ "$(docker inspect -f '{{.RestartCount}}' workflow-service 2>/dev/null || echo 0)" -gt 0 ]; then
      echo "The backend crashed. See: $0 logs" >&2
      exit 1
    fi
    sleep 5
  done
}

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

# POSTs JSON to the backend's integration API as the demo customer. The key is passed through a
# file descriptor, not on curl's command line, where other users of the machine could see it.
integration_api() {
  curl -s -m 30 -X POST "$API_URL/external/workflows/$1" -H 'Content-Type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$(grep -m1 '^API_KEY=' "$DEPLOY_DIR/.env" | cut -d= -f2-)") \
    -d "$2"
}

json_field() {
  sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"
}

run_node() {
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/h -e CI=true \
    -v "$CACHE_DIR:/h" -v "$REPO_DIR:/repo" -w /repo "$NODE_IMAGE" bash -c "$1"
}

install_kyc_app() {
  if [ -d "$REPO_DIR/sdks/web-ui-sdk/node_modules" ] && [ -d "$REPO_DIR/packages/common/dist" ]; then
    return
  fi

  echo "Installing the KYC web app's dependencies (first run only)..."
  # The committed pnpm-lock.yaml is out of date, so a frozen install fails. Install without the
  # frozen check and put the original lockfile back, whether or not the install succeeds.
  run_node 'cp pnpm-lock.yaml /tmp/pnpm-lock.yaml.orig
    npx -y pnpm@9 install --no-frozen-lockfile --store-dir /h/pnpm-store --filter "@ballerine/web-ui-sdk..." \
      && npx -y pnpm@9 --filter @ballerine/common build
    status=$?
    cp /tmp/pnpm-lock.yaml.orig pnpm-lock.yaml
    exit $status'
}

case "${1:-}" in
  start)
    "${COMPOSE[@]}" down -v --remove-orphans
    # The demo seed is not idempotent and runs on every backend start, so always start fresh.
    SESSION_SECRET="$(openssl rand -hex 32)" MAGIC_LINK_AUTH_JWT_SECRET="$(openssl rand -hex 32)" \
      "${COMPOSE[@]}" up -d --build
    wait_for_backend
    echo
    echo "Back Office:        http://localhost:5137  (admin@admin.com / admin)"
    echo "KYB collection app: http://localhost:5201"
    echo "Workflow Dashboard: http://localhost:5200"
    echo "Start the KYC app with: $0 kyc"
    ;;
  kyc)
    if ! docker network inspect ballerine_default >/dev/null 2>&1; then
      echo "The backend is not running. Start it first: $0 start" >&2
      exit 1
    fi
    mkdir -p "$CACHE_DIR"
    install_kyc_app
    bind=127.0.0.1
    origin=http://localhost:5202
    extra_args=()
    # The dev server: reloads on code changes, for use on this machine only.
    serve='npx vite -c vite.dev.config.ts --host 0.0.0.0'
    case "${2:-}" in
      '') ;;
      lan)
        address="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
        if [ -z "$address" ]; then
          echo "Could not find this machine's network address." >&2
          exit 1
        fi
        # Phones only allow camera access on HTTPS pages. The certificate is self-signed, so
        # the phone's browser shows a warning to accept once; it is kept until the address
        # changes or it is about to expire.
        cert_dir="$CACHE_DIR/kyc-cert"
        mkdir -p "$cert_dir"
        if ! openssl x509 -in "$cert_dir/cert.pem" -noout -checkend 86400 >/dev/null 2>&1 ||
          ! openssl x509 -in "$cert_dir/cert.pem" -noout -checkip "$address" 2>/dev/null |
            grep -q "does match certificate"; then
          openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$address" \
            -addext "subjectAltName=IP:$address" \
            -keyout "$cert_dir/key.pem" -out "$cert_dir/cert.pem" 2>/dev/null
        fi
        bind="$address"
        origin="https://$address:5202"
        extra_args=(-v "$cert_dir:/cert:ro" -e KYC_HTTPS_KEY=/cert/key.pem -e KYC_HTTPS_CERT=/cert/cert.pem)
        # Built files only: a dev server would let the network read the source files.
        serve='npx vite build -c vite.dev.config.ts && exec npx vite preview -c vite.dev.config.ts --host 0.0.0.0'
        ;;
      *) usage ;;
    esac
    docker rm -f "$KYC_CONTAINER" >/dev/null 2>&1 || true
    # Only the app and what it imports are mounted, so the server cannot reach anything else in
    # the repo. BROWSER=none: the config asks Vite to open a browser, which crashes in a container.
    # The app calls the backend through this server, which reaches it on the compose network.
    docker run -d --name "$KYC_CONTAINER" --user "$(id -u):$(id -g)" -e HOME=/tmp -e BROWSER=none \
      --network ballerine_default -e KYC_API_PROXY_TARGET=http://ballerine-workflow-service:3000 \
      ${extra_args[@]+"${extra_args[@]}"} -p "$bind:5202:5202" \
      -v "$REPO_DIR/sdks/web-ui-sdk:/repo/sdks/web-ui-sdk" \
      -v "$REPO_DIR/packages/common:/repo/packages/common:ro" \
      -v "$REPO_DIR/node_modules:/repo/node_modules:ro" -w /repo/sdks/web-ui-sdk \
      "$NODE_IMAGE" bash -c "$serve" >/dev/null
    for _ in $(seq 1 45); do
      if [ "$(curl -sk -m 2 -o /dev/null -w '%{http_code}' "$origin/")" = 200 ]; then
        echo "$origin" >"$KYC_ORIGIN_FILE"
        echo "KYC web app: $origin"
        echo "It opens through a verification link. Create one with: $0 link"
        exit 0
      fi
      sleep 2
    done
    echo "The KYC web app did not start. See: docker logs $KYC_CONTAINER" >&2
    exit 1
    ;;
  link)
    if ! docker exec workflow-service true 2>/dev/null; then
      echo "The backend is not running. Start it first: $0 start" >&2
      exit 1
    fi
    # The two calls a product's backend makes: create the verification, then a token for its user.
    user_id="demo-user-$(date +%s)"
    verification="$(integration_api run "{\"workflowId\":\"kyc-manual-review\",\"context\":{\"entity\":{\"type\":\"individual\",\"id\":\"$user_id\",\"data\":{\"firstName\":\"Demo\",\"lastName\":\"User\"}},\"documents\":[]}}")"
    case_id="$(echo "$verification" | json_field workflowRuntimeId)"
    end_user_id="$(echo "$verification" | json_field ballerineEntityId)"
    if [ -z "$case_id" ] || [ -z "$end_user_id" ]; then
      echo "Could not create a verification. The backend answered:" >&2
      echo "$verification" >&2
      exit 1
    fi
    # "expiry" is in days.
    token_request="{\"workflowRuntimeDataId\":\"$case_id\",\"endUserId\":\"$end_user_id\",\"expiry\":1}"
    token="$(integration_api create-token "$token_request" | json_field token)"
    if [ -z "$token" ]; then
      echo "Could not create a token for case $case_id." >&2
      exit 1
    fi
    echo "Verification link for $user_id (case $case_id), valid for 24 hours:"
    echo "$(cat "$KYC_ORIGIN_FILE" 2>/dev/null || echo http://localhost:5202)/#t=$token"
    ;;
  verification)
    # Builds and starts only the verification service; the rest of the stack is left as it is.
    "${COMPOSE[@]}" up -d --build --no-deps verification-service
    for attempt in $(seq 60); do
      if [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://localhost:8000/health)" = 200 ]; then
        break
      fi
      if [ "$attempt" = 60 ]; then
        echo "The verification service did not start. See: docker logs ballerine-verification-service-1" >&2
        exit 1
      fi
      sleep 2
    done
    echo "Verification service: http://localhost:8000 (token: local-demo-token)"
    ;;
  stop)
    docker rm -f "$KYC_CONTAINER" >/dev/null 2>&1 || true
    "${COMPOSE[@]}" down -v --remove-orphans
    ;;
  logs)
    "${COMPOSE[@]}" logs -f ballerine-workflow-service
    ;;
  *)
    usage
    ;;
esac
