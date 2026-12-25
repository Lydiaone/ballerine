# The web image: Caddy with the verification page's files, plus this release's deploy files.
# Built from the repository root after the page is built (the pipeline does both):
#
#   (cd sdks/web-ui-sdk && npm run build:hosted)
#   docker build -f deploy/digitalocean/web.Dockerfile -t kyc-web .
#
# bin/deploy.sh copies /kyc-release out of the image, so the compose file and scripts on the
# server always match the images they run.
# Caddy 2.11.9, by its multi-platform digest. To update: docker pull caddy:2-alpine, then
# docker image inspect -f '{{index .RepoDigests 0}}' caddy:2-alpine.
ARG CADDY_IMAGE=caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

FROM ${CADDY_IMAGE}

COPY deploy/digitalocean/Caddyfile deploy/digitalocean/Caddyfile.sites deploy/digitalocean/Caddyfile.behind-proxy /etc/caddy/
COPY sdks/web-ui-sdk/dist-hosted /srv/kyc

COPY deploy/digitalocean/docker-compose.yml deploy/digitalocean/docker-compose.behind-proxy.yml /kyc-release/
COPY deploy/digitalocean/bin /kyc-release/bin

# Stops the build if either Caddyfile is broken (example settings; nothing is contacted).
RUN export KYC_DOMAIN=verify.example.com BACKOFFICE_DOMAIN=review.example.com API_DOMAIN=api.example.com \
    ACME_EMAIL=ops@example.com BACKOFFICE_ALLOWED_IPS='0.0.0.0/0 ::/0' API_ALLOWED_IPS='0.0.0.0/0 ::/0' \
    KYC_FRAME_ANCESTORS="'none'" && \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && \
    caddy validate --config /etc/caddy/Caddyfile.behind-proxy --adapter caddyfile
