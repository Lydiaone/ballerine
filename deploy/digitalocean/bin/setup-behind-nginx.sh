#!/usr/bin/env bash
# Prepares a server that already has nginx on ports 80 and 443 (for other sites) to run the KYC
# system next to them: nginx ends HTTPS for the three KYC addresses and passes them on to the
# KYC system's own front (Caddy), which listens on a port of 127.0.0.1 only. For a server that
# Terraform or render-user-data.sh did not make. Run once, as root, from a checkout:
#
#   sudo deploy/digitalocean/bin/setup-behind-nginx.sh --user alp --environment production \
#     --registry ghcr.io/example-org --kyc-domain verify.example.com \
#     --backoffice-domain review.example.com --api-domain api.example.com [--port 8480]
#
# What it does, and nothing else:
#   - /opt/kyc with deploy.sh, backup-db.sh, make-secrets.sh and release.conf, owned by --user,
#     who runs the deploys and must be in the docker group; /opt/kyc/secrets for root and them;
#   - the daily backup timer (it fails until backup.env is filled in);
#   - one new nginx file, /etc/nginx/sites-available/kyc, linked into sites-enabled. No other
#     nginx file is touched, and nginx is only reloaded after "nginx -t" passes;
#   - a Let's Encrypt certificate per address with certbot (webroot /var/www/html), using the
#     account certbot already has on this server.
# An address whose DNS record does not point here yet gets no certificate and no HTTPS; run the
# script again, with the same options, once it does. Running it again writes the nginx file and
# the backup timer's two unit files anew and sets the folders' and logs' permissions again.
# release.conf is never overwritten (its port and addresses are the ones used, and options that
# differ from it are refused), and the scripts in /opt/kyc/bin are left alone once a release has
# been deployed, which brings its own.
#
#   setup-behind-nginx.sh --print-nginx <certificates directory> <the same options>
# prints the nginx file as it is with all three certificates, without doing anything.
#
# It leaves the server's users, SSH settings, firewall and upgrades as they are. On a server
# shared with other services, everyone with root or docker rights can read the KYC system's
# secrets and photos, and every account with a shell can reach the KYC system's port directly
# and name any client address there, past the allow lists: keep accounts on the server to the
# people who run it.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
KYC_DIR=/opt/kyc
WEBROOT=/var/www/html
SITE=/etc/nginx/sites-available/kyc
LINK=/etc/nginx/sites-enabled/kyc
ACCESS_LOG=/var/log/nginx/kyc.access.log
ERROR_LOG=/var/log/nginx/kyc.error.log
DEFAULT_PORT=8480

fail() {
  echo "ERROR: $*" >&2
  exit 1
}
log() { echo "==> $*"; }

user="" environment="" registry="" kyc_domain="" backoffice_domain="" api_domain="" port=""
print_nginx=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || fail "$1 needs a value."
  case "$1" in
    --user) user="$2" ;;
    --environment) environment="$2" ;;
    --registry) registry="$2" ;;
    --kyc-domain) kyc_domain="$2" ;;
    --backoffice-domain) backoffice_domain="$2" ;;
    --api-domain) api_domain="$2" ;;
    --port) port="$2" ;;
    --print-nginx) print_nginx="$2" ;;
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
domains=("$kyc_domain" "$backoffice_domain" "$api_domain")
for name in "${domains[@]}"; do
  [[ "$name" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] ||
    fail "'$name' is not a domain name. Give --kyc-domain, --backoffice-domain and --api-domain."
done
[ "$kyc_domain" != "$backoffice_domain" ] && [ "$kyc_domain" != "$api_domain" ] &&
  [ "$backoffice_domain" != "$api_domain" ] || fail "The three domains must differ."
[ -z "$port" ] || { [[ "$port" =~ ^[0-9]{4,5}$ ]] && [ "$port" -ge 1024 ] && [ "$port" -le 65535 ]; } ||
  fail "--port must be a port number from 1024 to 65535."
[[ "$user" =~ ^[a-z_][a-z0-9_-]*$ ]] || fail "--user must be the account that runs the deploys."

# Also on IPv6, unless the server's other sites are on IPv4 only (see below).
ipv6=1
listen_lines() { # listen_lines <port and options>
  echo "  listen $1;"
  if [ -n "$ipv6" ]; then echo "  listen [::]:$1;"; fi
}

# nginx_config <certificates directory> <address with a certificate>...: the whole file.
nginx_config() {
  local certificates="$1" name
  shift
  cat <<EOF
# The KYC system (deploy/digitalocean). Written by setup-behind-nginx.sh; run it again instead
# of editing this file.
EOF
  for name in "${domains[@]}"; do
    cat <<EOF

server {
$(listen_lines 80)
  server_name $name;
  server_tokens off;

  location /.well-known/acme-challenge/ {
    root $WEBROOT;
    try_files \$uri =404;
  }
  location / {
    return 301 https://\$host\$request_uri;
  }
}
EOF
  done
  for name in "$@"; do
    cat <<EOF

server {
$(listen_lines '443 ssl')
  server_name $name;
  server_tokens off;

  ssl_certificate     $certificates/$name/fullchain.pem;
  ssl_certificate_key $certificates/$name/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;

  # Photos of documents; the KYC system sets its own, smaller limits.
  client_max_body_size 30m;
  proxy_read_timeout    120s;
  proxy_send_timeout    120s;
  proxy_connect_timeout 10s;

  access_log $ACCESS_LOG;
  error_log  $ERROR_LOG notice;

  location / {
    proxy_pass http://127.0.0.1:$port;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host \$host;
    # The client's address and nothing else: the allow lists and sign-in limits go by it, so
    # whatever the client sent in this header is dropped, not added to.
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    # Not passed on from the client: the KYC system's front fills it in from Host.
    proxy_set_header X-Forwarded-Host "";
    # Photos never touch this server's disk unencrypted: uploads go straight through, and an
    # answer that does not fit the memory buffers waits there instead of in a temporary file.
    proxy_request_buffering off;
    proxy_max_temp_file_size 0;
  }
}
EOF
  done
}

if [ -n "$print_nginx" ]; then
  port="${port:-$DEFAULT_PORT}"
  nginx_config "$print_nginx" "${domains[@]}"
  exit 0
fi

[ "$(id -u)" = 0 ] || fail "Run this as root (with sudo)."
for tool in nginx certbot docker systemctl ss; do
  command -v "$tool" >/dev/null || fail "$tool is not installed on this server."
done
# docker-compose.behind-proxy.yml uses "!override", which older versions do not know.
compose_version="$(docker compose version --short 2>/dev/null | sed 's/^v//')" ||
  fail "docker compose is not installed on this server."
[ "$(printf '%s\n' 2.24.4 "$compose_version" | sort -V | head -n1)" = 2.24.4 ] ||
  fail "docker compose $compose_version is too old: 2.24.4 or later is needed."
id "$user" >/dev/null 2>&1 || fail "There is no account named $user."
id -nG "$user" | tr ' ' '\n' | grep -qx docker || fail "$user is not in the docker group."
[ "$user" != root ] || fail "--user must not be root: deploy.sh refuses to run as root."
# The secrets are readable by this group, so it must be the account's own.
group="$(id -gn "$user")"
members="$(getent group "$group" | cut -d: -f4)"
sharing="$(getent passwd | awk -F: -v gid="$(id -g "$user")" -v user="$user" '$4 == gid && $1 != user { print $1 }' | tr '\n' ' ')"
[ -z "$members" ] || [ "$members" = "$user" ] ||
  fail "$user's group, $group, has other members ($members), who could read the secrets. Give $user a group of its own."
[ -z "$sharing" ] || fail "$user's group, $group, is also the group of: $sharing. Give $user a group of its own."
[ -d "$WEBROOT" ] || fail "$WEBROOT, where certbot's files are served from, does not exist."
for script in deploy.sh backup-db.sh make-secrets.sh; do
  [ -r "$here/$script" ] || fail "$here/$script is missing: run this from a checkout."
done
nginx -t >/dev/null 2>&1 || fail "nginx's configuration does not pass 'nginx -t' as it is. Nothing was changed."

# On a server set up before, release.conf says which port and addresses are in use: the nginx
# file must name the same ones, so other values are refused instead of quietly taking effect in
# nginx only.
conf_value() { sed -n "s/^$1=//p" "$KYC_DIR/release.conf" | tail -n1 | sed 's/^"\(.*\)"$/\1/'; }
if [ -e "$KYC_DIR/release.conf" ]; then
  same_as_conf() { # same_as_conf <setting> <option> <the option's value>
    [ "$(conf_value "$1")" = "$3" ] ||
      fail "$KYC_DIR/release.conf has $1=$(conf_value "$1"), not $3 ($2). To change it, edit release.conf$([ ! -L "$KYC_DIR/current" ] || echo ", run 'deploy.sh apply' as $user,") and run this again with the new value."
  }
  same_as_conf REGISTRY --registry "$registry"
  same_as_conf ENVIRONMENT --environment "$environment"
  same_as_conf KYC_DOMAIN --kyc-domain "$kyc_domain"
  same_as_conf BACKOFFICE_DOMAIN --backoffice-domain "$backoffice_domain"
  same_as_conf API_DOMAIN --api-domain "$api_domain"
  conf_port="$(conf_value BEHIND_PROXY_PORT)"
  [[ "$conf_port" =~ ^[0-9]{4,5}$ ]] ||
    fail "$KYC_DIR/release.conf has no BEHIND_PROXY_PORT: this server was not set up to run behind nginx."
  [ -z "$port" ] || same_as_conf BEHIND_PROXY_PORT --port "$port"
  port="$conf_port"
  [ "$(stat -c %U "$KYC_DIR")" = "$user" ] ||
    fail "$KYC_DIR belongs to $(stat -c %U "$KYC_DIR"), not to $user (--user)."
else
  port="${port:-$DEFAULT_PORT}"
fi
# The port must be free, or held by the KYC system's own front (a release, or a first one that
# did not pass its checks): nginx would otherwise pass the KYC addresses on to something else.
if ss -tlnH | awk '{print $4}' | grep -q ":$port\$" &&
  ! docker ps --filter label=com.docker.compose.project=kyc --format '{{.Ports}}' | grep -q "127.0.0.1:$port->"; then
  fail "Port $port is in use on this server by something other than the KYC system.$([ -e "$KYC_DIR/release.conf" ] || echo ' Give another one with --port.')"
fi

# What nginx reads besides the KYC file: its other sites' "listen" lines.
other_listens="$(nginx -T 2>/dev/null | awk -v own="# configuration file $LINK:" '
  /^# configuration file / { mine = ($0 == own); next }
  !mine && /^[[:space:]]*listen[[:space:]]/')"
# Sites that are on IPv4 only may have names that also resolve over IPv6. Their visitors get no
# answer there today and fall back to IPv4; a KYC site listening on IPv6 would answer them
# instead, with the wrong certificate.
if [ -n "$other_listens" ] && ! grep -q '\[' <<<"$other_listens"; then
  ipv6=""
  log "The other nginx sites are on IPv4 only, so the KYC addresses will be too"
fi

log "Making $KYC_DIR for $user"
install -d -m 0755 -o "$user" -g "$group" "$KYC_DIR" "$KYC_DIR/bin" "$KYC_DIR/releases"
install -d -m 0750 -o root -g "$group" "$KYC_DIR/secrets"
if [ -L "$KYC_DIR/current" ]; then
  log "Keeping the scripts in $KYC_DIR/bin: they are the running release's"
else
  for script in deploy.sh backup-db.sh make-secrets.sh; do
    install -m 0755 -o "$user" -g "$group" "$here/$script" "$KYC_DIR/bin/$script"
  done
fi
if [ -e "$KYC_DIR/release.conf" ]; then
  log "Keeping $KYC_DIR/release.conf as it is"
else
  install -m 0644 -o "$user" -g "$group" /dev/stdin "$KYC_DIR/release.conf" <<EOF
REGISTRY=$registry
ENVIRONMENT=$environment
KYC_DOMAIN=$kyc_domain
BACKOFFICE_DOMAIN=$backoffice_domain
API_DOMAIN=$api_domain
# Another web server (nginx) holds ports 80 and 443 and passes these addresses on to this port.
BEHIND_PROXY_PORT=$port
# Optional, read by deploy.sh: BACKOFFICE_ALLOWED_IPS, API_ALLOWED_IPS (space-separated
# ranges), KYC_FRAME_ANCESTORS, BACKEND_MEM_LIMIT, VERIFICATION_MEM_LIMIT.
EOF
fi

log "Installing the daily backup timer"
cat >/etc/systemd/system/kyc-backup.service <<EOF
[Unit]
Description=KYC database backup to Spaces
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
User=$user
ExecStart=$KYC_DIR/bin/backup-db.sh
EOF
cat >/etc/systemd/system/kyc-backup.timer <<'EOF'
[Unit]
Description=Daily KYC database backup

[Timer]
OnCalendar=*-*-* 02:30:00 UTC
Persistent=true
RandomizedDelaySec=10m

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now kyc-backup.timer >/dev/null

# nginx's logs for the KYC addresses hold visitors' addresses and case ids: readable like its
# other logs, not by every account. nginx would otherwise create them readable by everyone.
for log_file in "$ACCESS_LOG" "$ERROR_LOG"; do
  [ -e "$log_file" ] || install -m 0640 /dev/null "$log_file"
  if [ -e /var/log/nginx/access.log ]; then
    chown --reference=/var/log/nginx/access.log "$log_file"
  fi
  chmod 0640 "$log_file"
done

# The KYC file and its link as they were, or as nginx last accepted them in this run, to put
# back when a new file is refused or this script is cut short. On a first run there is neither,
# and putting back means taking both out. A file that was there without its link was switched
# off: it is put back switched off.
kept="$(mktemp)"
has_kept=""
link_kept=""
if [ -e "$SITE" ]; then
  cp -p "$SITE" "$kept"
  has_kept=1
fi
if [ -L "$LINK" ]; then link_kept=1; fi
# The KYC addresses are new to nginx when the link is.
first_install=1
if [ -n "$has_kept" ] && [ -n "$link_kept" ]; then first_install=""; fi
new=""
pending=""
put_back() {
  if [ -z "$link_kept" ]; then rm -f "$LINK"; fi
  if [ -n "$has_kept" ]; then
    cp -p "$kept" "$SITE.restore"
    mv -f "$SITE.restore" "$SITE"
  else
    rm -f "$SITE"
  fi
  pending=""
}
finish() {
  # Not cut short itself, by a second Ctrl-C for example.
  trap '' INT TERM HUP
  if [ -n "$pending" ]; then
    put_back
    echo "ERROR: stopped part-way. The KYC nginx file is as it was before this step; nginx was not reloaded with the new one." >&2
  fi
  rm -f "$kept"
  if [ -n "$new" ]; then rm -f "$new"; fi
}
trap finish EXIT
trap 'exit 130' INT TERM

# With no site marked "default_server", nginx answers requests that name none of its sites (by
# IP address, for example) with the first one it read. Succeeds when the KYC file holds the first
# "listen" line nginx reads and no other site is marked: the KYC site would then take that place
# from one of the server's other sites. A rough check, per file and not per port.
kyc_becomes_default() {
  nginx -T 2>/dev/null | awk -v own="# configuration file $LINK:" '
    /^# configuration file / { mine = ($0 == own); next }
    /^[[:space:]]*listen[[:space:]]/ {
      if (!mine) others = 1
      if (!mine && /default_server/) marked = 1
      if (first == "") first = mine ? "kyc" : "other"
    }
    END { exit !(others && !marked && first == "kyc") }'
}

# install_site <address with a certificate>...: writes the file; keeps it only if nginx takes it.
# The file is put in place whole (written next to it, then renamed), never half-written.
install_site() {
  local output
  new="$(mktemp "$SITE.new.XXXXXX")"
  nginx_config /etc/letsencrypt/live "$@" >"$new"
  chmod 0644 "$new"
  pending=1
  mv -f "$new" "$SITE"
  new=""
  ln -sfn "$SITE" "$LINK"
  if ! output="$(nginx -t 2>&1)"; then
    echo "$output" >&2
    put_back
    fail "nginx refused the KYC file. The file is as it was before this step; nginx was not reloaded."
  fi
  if [ -n "$first_install" ] && kyc_becomes_default; then
    put_back
    fail "The KYC file would become nginx's default site, in place of one of the server's others. Add 'default_server' to the listen lines of the site that should stay the default, then run this again. Nothing in nginx was changed."
  fi
  # From the reload until the new file counts as kept, a Ctrl-C waits: put back in between, the
  # file would differ from what nginx runs.
  trap '' INT TERM
  if systemctl reload nginx; then
    cp -p "$SITE" "$kept"
    has_kept=1
    link_kept=1
    pending=""
  fi
  trap 'exit 130' INT TERM
  [ -z "$pending" ] || fail "nginx did not reload."
}

has_certificate() { [ -r "/etc/letsencrypt/live/$1/fullchain.pem" ] && [ -r "/etc/letsencrypt/live/$1/privkey.pem" ]; }
with_certificates() {
  local name
  for name in "${domains[@]}"; do
    if has_certificate "$name"; then echo "$name"; fi
  done
}

log "Adding the three addresses to nginx (port 80, for Let's Encrypt)"
mapfile -t ready < <(with_certificates)
install_site "${ready[@]}"

for name in "${domains[@]}"; do
  if has_certificate "$name"; then
    log "$name already has a certificate"
    continue
  fi
  log "Asking Let's Encrypt for a certificate for $name"
  # A certificate got on an earlier run keeps the hook it was given then.
  certbot certonly --webroot -w "$WEBROOT" -d "$name" --non-interactive --keep-until-expiring \
    --deploy-hook 'nginx -t && systemctl reload nginx' ||
    echo "WARNING: no certificate for $name. certbot's reason is above and in /var/log/letsencrypt/letsencrypt.log; the usual one is a DNS record that does not point at this server yet." >&2
done
# Whatever certbot said: an address counts once its certificate is where nginx is told to look.
missing=()
for name in "${domains[@]}"; do
  has_certificate "$name" || missing+=("$name")
done

log "Switching on HTTPS for the addresses that have a certificate"
mapfile -t ready < <(with_certificates)
install_site "${ready[@]}"

echo
echo "$KYC_DIR is ready for $user, and nginx passes on: ${ready[*]:-no address yet}"
echo "Next: sudo $KYC_DIR/bin/make-secrets.sh, fill in the CHANGE_ME values, then deploy a release"
echo "as $user (see deploy/digitalocean/README.md)."
if [ ${#missing[@]} -gt 0 ]; then
  echo
  echo "NOT FINISHED: no certificate, and so no HTTPS, for: ${missing[*]}." >&2
  echo "Fix what certbot reported (usually the DNS record; or a certificate stored under another name" >&2
  echo "than /etc/letsencrypt/live/<address>) and run this again with the same options." >&2
  exit 1
fi
