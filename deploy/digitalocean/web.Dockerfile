# The web image: Caddy with the verification page's files, plus this release's deploy files.
# Built from the repository root after the page is built (the pipeline does both):
#
#   (cd sdks/web-ui-sdk && npm run build:hosted)
#   docker build -f deploy/digitalocean/web.Dockerfile -t kyc-web .
#
# bin/deploy.sh copies /kyc-release out of the image, so the compose file and scripts on the
# server always match the images they run.
ARG CADDY_IMAGE=caddy:2-alpine

FROM ${CADDY_IMAGE}

COPY deploy/digitalocean/Caddyfile /etc/caddy/Caddyfile
COPY sdks/web-ui-sdk/dist-hosted /srv/kyc

COPY deploy/digitalocean/docker-compose.yml /kyc-release/docker-compose.yml
COPY deploy/digitalocean/bin /kyc-release/bin

# Stops the build if the Caddyfile is broken (example settings; nothing is contacted).
RUN KYC_DOMAIN=verify.example.com BACKOFFICE_DOMAIN=review.example.com API_DOMAIN=api.example.com \
    ACME_EMAIL=ops@example.com BACKOFFICE_ALLOWED_IPS='0.0.0.0/0 ::/0' API_ALLOWED_IPS='0.0.0.0/0 ::/0' \
    KYC_FRAME_ANCESTORS="'none'" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
