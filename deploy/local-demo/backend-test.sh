#!/usr/bin/env bash
# Runs the backend's tests (services/workflows-service) in the source-built image, against a
# throwaway database that lives in memory and is removed afterwards.
#
#   backend-test.sh                      all tests
#   backend-test.sh src/collection-flow  tests under a path; further arguments go to jest
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SERVICE_DIR="$REPO_DIR/services/workflows-service"
IMAGE=lydia-workflows-service:local
# Named after this run, so several can run at once (for example one per --shard=1/3).
NETWORK=lydia-backend-test-$$
DATABASE=lydia-backend-test-db-$$

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker build -f "$SERVICE_DIR/Dockerfile.source" -t "$IMAGE" "$SERVICE_DIR"
fi

cleanup() {
  docker rm -f "$DATABASE" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create "$NETWORK" >/dev/null
docker run -d --name "$DATABASE" --network "$NETWORK" --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test \
  sibedge/postgres-plv8:15.3-3.1.7 >/dev/null

for _ in $(seq 1 30); do
  docker exec "$DATABASE" pg_isready -U test -d test >/dev/null 2>&1 && break
  sleep 1
done

# The source is mounted over the image's copy, so tests run against the working tree.
# SKIP_DB_SETUP_TEARDOWN: the tests' own setup starts a database through Docker, which is not
# available inside the container; the one above takes its place.
docker run --rm --network "$NETWORK" \
  -e DB_URL="postgresql://test:test@$DATABASE:5432/test" \
  -e SKIP_DB_SETUP_TEARDOWN=true -e ALLOW_UNENCRYPTED_FILES=true -e LOG_LEVEL=error -e NODE_ENV=test -e CI=true \
  -v "$SERVICE_DIR/src:/app/src:ro" -v "$SERVICE_DIR/scripts:/app/scripts:ro" \
  -v "$SERVICE_DIR/prisma:/app/prisma:ro" \
  -v "$SERVICE_DIR/jest.config.cjs:/app/jest.config.cjs:ro" \
  -v "$SERVICE_DIR/tsconfig.test.json:/app/tsconfig.test.json:ro" \
  -v "$SERVICE_DIR/.env.example:/app/.env.example:ro" \
  "$IMAGE" sh -c 'npx prisma migrate deploy >/dev/null && npx jest --runInBand "$@" --reporters=default' jest "$@"
