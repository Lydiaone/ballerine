#!/usr/bin/env bash
# Deploys a release of the KYC system on this server. A release is a git commit: the pipeline
# pushes three images built from it (kyc-web, kyc-backend, kyc-verification) and passes on their
# digests, which pin exactly those images.
#
#   deploy.sh <commit> <web digest> <backend digest> <verification digest>
#                         Pull that release, start it, check it, and keep it if it is healthy;
#                         otherwise start the previous release again. Digests are sha256:<hex>.
#   deploy.sh <commit>    The same, taking whatever images the commit's tags point at now. For
#                         operators only; the pipeline always passes digests.
#   deploy.sh rollback    Start the release before the current one again.
#   deploy.sh apply       Start the current release again with release.conf as it is now (after
#                         changing an allow list, for example).
#   deploy.sh status      Show the current release and the containers.
#   deploy.sh --from-ssh  For the pipeline's SSH key, which may only run this: reads
#                         "deploy <commit> <3 digests>", "rollback" or "status" from
#                         SSH_ORIGINAL_COMMAND.
#
# Settings: /opt/kyc/release.conf (REGISTRY, ENVIRONMENT and the three domains, written when the
# server was made) and /opt/kyc/secrets (see README.md). Run as the deploy user.
#
# BEHIND_PROXY_PORT in release.conf is for a server whose ports 80 and 443 belong to another web
# server: Caddy then listens on that port of 127.0.0.1 only, without certificates, and the other
# web server passes the three addresses on to it (see Caddyfile.behind-proxy).
#
# Database migrations run when the backend starts and are not undone by a rollback: a release
# must keep working with the database of the release after it (add columns, don't drop them in
# the same release).
set -Eeuo pipefail

KYC_DIR="${KYC_DIR:-/opt/kyc}"
SECRETS_DIR="${SECRETS_DIR:-$KYC_DIR/secrets}"
RELEASES_DIR="$KYC_DIR/releases"
KEEP_RELEASES=5
# How long the backend may take to migrate and start before the release counts as failed.
WAIT_SECONDS="${WAIT_SECONDS:-600}"

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() {
  log "ERROR: $*" >&2
  exit 1
}
# Anything else that stops the script says where, instead of exiting without a word.
trap 'log "ERROR: deploy.sh stopped at line $LINENO." >&2' ERR

# release.conf is read as data, not run as a script.
read_conf() {
  local file="$1" line key value
  [ -r "$file" ] || fail "$file is missing."
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in '' | '#'*) continue ;; esac
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || fail "$file: cannot read the line: $line"
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    value="${value#\"}" value="${value%\"}"
    case "$key" in
      REGISTRY | ENVIRONMENT | KYC_DOMAIN | BACKOFFICE_DOMAIN | API_DOMAIN | ACME_EMAIL | \
        BACKOFFICE_ALLOWED_IPS | API_ALLOWED_IPS | KYC_FRAME_ANCESTORS | BACKEND_MEM_LIMIT | \
        VERIFICATION_MEM_LIMIT | BACKOFFICE_IMAGE | BEHIND_PROXY_PORT)
        export "$key=$value"
        ;;
      *) fail "$file: unknown setting $key" ;;
    esac
  done <"$file"
}

# Settings for compose: the release's images, and this server's settings as they are now (a
# rollback must not bring back an older allow list).
write_run_env() {
  local release_dir="$1" name
  {
    grep -E '^(WEB|BACKEND|VERIFICATION)_IMAGE=' "$release_dir/images.env"
    for name in ENVIRONMENT KYC_DOMAIN BACKOFFICE_DOMAIN API_DOMAIN ACME_EMAIL BACKOFFICE_ALLOWED_IPS \
      API_ALLOWED_IPS KYC_FRAME_ANCESTORS BACKEND_MEM_LIMIT VERIFICATION_MEM_LIMIT BACKOFFICE_IMAGE \
      BEHIND_PROXY_PORT; do
      if [ -n "${!name:-}" ]; then
        printf '%s=%s\n' "$name" "${!name}"
      fi
    done
  } >"$release_dir/run.env"
}

compose() {
  local release_dir="$1"
  shift
  write_run_env "$release_dir"
  local files=(-f "$release_dir/docker-compose.yml")
  if [ -n "${BEHIND_PROXY_PORT:-}" ]; then
    [ -r "$release_dir/docker-compose.behind-proxy.yml" ] ||
      fail "This release cannot run behind another web server: it has no docker-compose.behind-proxy.yml."
    files+=(-f "$release_dir/docker-compose.behind-proxy.yml")
  fi
  # The local rehearsal only (../local/rehearse.sh): its stand-ins for the database and Spaces.
  # Never set on a server; the SSH command cannot set it.
  if [ -n "${KYC_COMPOSE_OVERRIDE:-}" ]; then
    [ "$ENVIRONMENT" != production ] && [ -z "${SSH_ORIGINAL_COMMAND:-}" ] && [ "$KYC_DIR" != /opt/kyc ] ||
      fail "KYC_COMPOSE_OVERRIDE is for the local rehearsal only."
    files+=(-f "$KYC_COMPOSE_OVERRIDE")
  fi
  SECRETS_DIR="$SECRETS_DIR" docker compose --project-name kyc --project-directory "$release_dir" \
    "${files[@]}" --env-file "$release_dir/run.env" "$@"
}

# The release a link (current or previous) points to; empty when there is none yet, as on a new
# server.
link_target() {
  [ -L "$KYC_DIR/$1" ] || return 0
  basename "$(readlink "$KYC_DIR/$1")"
}
current_release() { link_target current; }

# The setting's value in an env file, without running the file.
env_value() { sed -n "s/^$2=//p" "$1" | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }

check_settings() {
  [ "$ENVIRONMENT" = production ] || [ "$ENVIRONMENT" = staging ] ||
    fail "ENVIRONMENT in release.conf must be production or staging."
  local domain
  for domain in "$KYC_DOMAIN" "$BACKOFFICE_DOMAIN" "$API_DOMAIN"; do
    [[ "$domain" =~ ^[a-z0-9.-]+$ ]] || fail "release.conf: '$domain' is not a domain name."
  done
  if [ -n "${BEHIND_PROXY_PORT:-}" ]; then
    [[ "$BEHIND_PROXY_PORT" =~ ^[0-9]{4,5}$ ]] && [ "$BEHIND_PROXY_PORT" -ge 1024 ] &&
      [ "$BEHIND_PROXY_PORT" -le 65535 ] ||
      fail "release.conf: BEHIND_PROXY_PORT must be a port number from 1024 to 65535."
  else
    [ -n "${ACME_EMAIL:-}" ] || fail "release.conf: ACME_EMAIL is missing (Let's Encrypt's notices)."
  fi

  local backend="$SECRETS_DIR/backend.env" verification="$SECRETS_DIR/verification.env"
  [ -r "$backend" ] || fail "$backend is missing. Make it with make-secrets.sh (see README.md)."
  [ -r "$verification" ] || fail "$verification is missing."
  if [ -n "$(find "$SECRETS_DIR" -maxdepth 1 -type f -perm /o=rwx 2>/dev/null || true)" ]; then
    fail "Files in $SECRETS_DIR are readable by everyone: chmod 640 them."
  fi

  local name
  for name in DB_URL SESSION_SECRET MAGIC_LINK_AUTH_JWT_SECRET HASHING_KEY_SECRET_BASE64 \
    ADMIN_API_KEY FILE_ENCRYPTION_KEYS AWS_S3_BUCKET_NAME AWS_S3_BUCKET_KEY AWS_S3_BUCKET_SECRET \
    AWS_S3_ENDPOINT AWS_REGION VERIFICATION_SERVICE_TOKEN; do
    [ -n "$(env_value "$backend" "$name")" ] || fail "backend.env: $name is empty."
  done
  if grep -l CHANGE_ME "$backend" "$verification" >/dev/null; then
    local missing
    missing="$(grep -hoE '^[A-Z0-9_]+=.*CHANGE_ME' "$backend" "$verification" | cut -d= -f1 | tr '\n' ' ' || true)"
    fail "Fill in the CHANGE_ME values in $SECRETS_DIR first: ${missing:-see the files}"
  fi
  for name in ENVIRONMENT_NAME ALLOW_LOGIN_WITHOUT_TWO_FACTOR ALLOW_UNENCRYPTED_FILES \
    KYC_WEBHOOK_ALLOW_LOCAL NODE_ENV; do
    if grep -q "^$name=" "$backend"; then
      fail "backend.env must not set $name: docker-compose.yml sets it for every server."
    fi
  done
  [ "$(env_value "$backend" VERIFICATION_SERVICE_TOKEN)" = \
    "$(env_value "$verification" VERIFICATION_API_TOKEN)" ] ||
    fail "VERIFICATION_SERVICE_TOKEN (backend.env) and VERIFICATION_API_TOKEN (verification.env) differ."
}

# One address's answer through Caddy on this machine: over HTTPS, or, behind another web server,
# on Caddy's own port, where that web server's part (certificates, passing requests on) is not
# checked. An address from the documentation range stands in for the client's.
answer() { # answer <domain> <path>
  if [ -n "${BEHIND_PROXY_PORT:-}" ]; then
    curl -s -m 10 -o /dev/null -w '%{http_code}' -H "Host: $1" -H 'X-Forwarded-For: 192.0.2.1' \
      -H 'X-Forwarded-Proto: https' "http://127.0.0.1:$BEHIND_PROXY_PORT$2"
  else
    curl -sk -m 10 -o /dev/null -w '%{http_code}' --resolve "$1:443:127.0.0.1" "https://$1$2"
  fi
}

# Certificates may still be on their way on a new server, so they are not checked here; the
# uptime checks watch them.
smoke_test() {
  local code
  code="$(answer "$API_DOMAIN" /api/v1/_health/ready)"
  [ "$code" = 204 ] || [ "$code" = 200 ] || {
    log "Health check through $API_DOMAIN answered $code."
    return 1
  }
  code="$(answer "$KYC_DOMAIN" /)"
  [ "$code" = 200 ] || {
    log "The verification page answered $code."
    return 1
  }
  # 403 is fine: the Back Office may be limited to some addresses, and this one isn't among them.
  code="$(answer "$BACKOFFICE_DOMAIN" /)"
  [ "$code" = 200 ] || [ "$code" = 403 ] || {
    log "The Back Office answered $code."
    return 1
  }
}

start_release() {
  local release_dir="$1"
  log "Starting $(basename "$release_dir")."
  compose "$release_dir" up -d --remove-orphans --wait --wait-timeout "$WAIT_SECONDS" && smoke_test
}

prepare_release() {
  local commit="$1" release_dir="$RELEASES_DIR/$1" name ref digest container revision i=0
  shift
  local -a digests=("$@")
  mkdir -p "$release_dir"
  : >"$release_dir/images.env.new"
  for name in web backend verification; do
    if [ ${#digests[@]} = 3 ]; then
      ref="$REGISTRY/kyc-$name@${digests[$i]}"
    else
      ref="$REGISTRY/kyc-$name:$commit"
      log "WARNING: taking kyc-$name by its tag; the pipeline passes digests instead."
    fi
    i=$((i + 1))
    log "Pulling $ref."
    docker pull -q "$ref" >/dev/null || fail "Could not pull $ref."
    # Run by digest, so the release can't change under the same tag.
    digest="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" |
      grep -m1 "^$REGISTRY/kyc-$name@sha256:")" || fail "$ref has no digest."
    # The pipeline labels every image with the commit it was built from.
    revision="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref")"
    [ "$revision" = "$commit" ] || fail "$ref was built from '$revision', not from $commit."
    echo "$(echo "$name" | tr a-z A-Z)_IMAGE=$digest" >>"$release_dir/images.env.new"
  done
  # The compose file and scripts of this release, from inside its web image.
  container="$(docker create "$(sed -n 's/^WEB_IMAGE=//p' "$release_dir/images.env.new")")"
  rm -rf "$release_dir/files"
  docker cp -q "$container:/kyc-release" "$release_dir/files"
  docker rm "$container" >/dev/null
  mv "$release_dir/files/docker-compose.yml" "$release_dir/docker-compose.yml"
  # Not in releases made before it existed.
  rm -f "$release_dir/docker-compose.behind-proxy.yml"
  if [ -e "$release_dir/files/docker-compose.behind-proxy.yml" ]; then
    mv "$release_dir/files/docker-compose.behind-proxy.yml" "$release_dir/docker-compose.behind-proxy.yml"
  fi
  rm -rf "$release_dir/bin"
  mv "$release_dir/files/bin" "$release_dir/bin"
  rmdir "$release_dir/files"
  mv "$release_dir/images.env.new" "$release_dir/images.env"
}

deploy() {
  local commit="$1" previous digest
  shift
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "A release is a full 40-character commit id."
  [ $# = 0 ] || [ $# = 3 ] || fail "Give all three image digests, or none."
  for digest in "$@"; do
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "Not an image digest: $digest"
  done
  check_settings
  previous="$(current_release)"
  prepare_release "$commit" "$@"

  if start_release "$RELEASES_DIR/$commit"; then
    if [ -n "$previous" ] && [ "$previous" != "$commit" ]; then
      ln -sfn "$RELEASES_DIR/$previous" "$KYC_DIR/previous"
    fi
    ln -sfn "$RELEASES_DIR/$commit" "$KYC_DIR/current"
    # The scripts of the running release replace the ones in bin/ (this one, next time). Renamed
    # into place: bash is still reading this file.
    # From here on the release is live: a failure is a warning, not a failed deploy.
    local script
    for script in "$RELEASES_DIR/$commit"/bin/*.sh; do
      { install -m 0755 "$script" "$KYC_DIR/bin/.$(basename "$script").new" &&
        mv -f "$KYC_DIR/bin/.$(basename "$script").new" "$KYC_DIR/bin/$(basename "$script")"; } ||
        log "WARNING: could not update $KYC_DIR/bin/$(basename "$script")."
    done
    prune_releases || log "WARNING: could not remove old releases."
    log "Release $commit is running."
    return 0
  fi

  # The backend's log holds case and user ids: shown here only, never sent back over SSH.
  if [ -z "${SSH_ORIGINAL_COMMAND:-}" ]; then
    log "Release $commit failed its checks. Last backend log lines:"
    compose "$RELEASES_DIR/$commit" logs --no-color --tail 40 backend >&2 || true
  else
    log "Release $commit failed its checks. Its logs are on the server: deploy.sh status, docker compose -p kyc logs backend."
  fi
  if [ -n "$previous" ] && [ "$previous" != "$commit" ]; then
    log "Starting the previous release, $previous, again."
    start_release "$RELEASES_DIR/$previous" || log "The previous release did not pass its checks either."
  fi
  fail "Release $commit was not deployed."
}

rollback() {
  local target
  target="$(link_target previous)"
  [ -n "$target" ] || fail "There is no previous release to go back to."
  check_settings
  start_release "$RELEASES_DIR/$target" || fail "Release $target did not pass its checks."
  local current
  current="$(current_release)"
  if [ -n "$current" ]; then
    ln -sfn "$RELEASES_DIR/$current" "$KYC_DIR/previous"
  fi
  ln -sfn "$RELEASES_DIR/$target" "$KYC_DIR/current"
  log "Back on release $target."
}

prune_releases() {
  local keep=() dir
  keep+=("$(current_release)")
  keep+=("$(link_target previous)")
  # Newest first; keep the newest few and the two in use.
  ls -1t "$RELEASES_DIR" | tail -n +"$((KEEP_RELEASES + 1))" | while read -r dir; do
    [[ "$dir" =~ ^[0-9a-f]{40}$ ]] || continue
    [[ " ${keep[*]} " == *" $dir "* ]] && continue
    rm -rf "${RELEASES_DIR:?}/$dir"
  done
  docker image prune -f >/dev/null || true
}

status() {
  echo "Current release:  $(current_release)"
  echo "Previous release: $(link_target previous)"
  local current
  current="$(current_release)"
  if [ -n "$current" ]; then
    compose "$RELEASES_DIR/$current" ps --format 'table {{.Service}}\t{{.Status}}'
  fi
}

main() {
  read_conf "$KYC_DIR/release.conf"
  # Behind another web server Caddy gets no certificates, but compose still wants a value.
  [ -z "${BEHIND_PROXY_PORT:-}" ] || export ACME_EMAIL="${ACME_EMAIL:-not-used}"
  [ "$(id -un)" != root ] || fail "Run this as the deploy user, not root."
  mkdir -p "$RELEASES_DIR" "$KYC_DIR/bin"
  exec 9>"$KYC_DIR/.deploy.lock"
  flock -n 9 || fail "Another deploy is running."

  case "${1:-}" in
    --from-ssh)
      # Only these exact forms; anything else is refused.
      local command="${SSH_ORIGINAL_COMMAND:-}"
      local digest='sha256:[0-9a-f]{64}'
      if [[ "$command" =~ ^deploy\ ([0-9a-f]{40})\ ($digest)\ ($digest)\ ($digest)$ ]]; then
        deploy "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}"
      elif [ "$command" = rollback ]; then
        rollback
      elif [ "$command" = status ]; then
        status
      else
        fail "Not allowed over SSH: ${command:0:80}"
      fi
      ;;
    rollback) rollback ;;
    apply)
      [ -n "$(current_release)" ] || fail "No release is running yet."
      check_settings
      start_release "$RELEASES_DIR/$(current_release)" || fail "The current release did not pass its checks."
      log "Settings applied."
      ;;
    status) status ;;
    '' | -h | --help) sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//' ;;
    *) deploy "$@" ;;
  esac
}

main "$@"
