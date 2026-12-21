locals {
  prefix        = "kyc-${var.environment}"
  app_tag       = "${local.prefix}-app"
  spaces_region = var.spaces_region != "" ? var.spaces_region : var.region
}

resource "digitalocean_project" "kyc" {
  name        = local.prefix
  description = "Self-hosted KYC system (${var.environment})"
  purpose     = "Service or API"
  environment = var.environment == "production" ? "Production" : "Staging"

  resources = [
    digitalocean_droplet.app.urn,
    digitalocean_reserved_ip.app.urn,
    digitalocean_database_cluster.pg.urn,
    digitalocean_spaces_bucket.photos.urn,
    digitalocean_spaces_bucket.backups.urn,
  ]
}

resource "digitalocean_vpc" "main" {
  name   = "${local.prefix}-vpc"
  region = var.region
}

resource "digitalocean_tag" "app" {
  name = local.app_tag
}

# Droplet backups are OFF on purpose: the app keeps no state on disk.
# State lives in managed PostgreSQL (its own daily backups + our dumps in Spaces)
# and in the photos bucket. The server can be rebuilt from cloud-init.
resource "digitalocean_droplet" "app" {
  name       = "${local.prefix}-app"
  image      = "ubuntu-24-04-x64"
  region     = var.region
  size       = var.droplet_size
  vpc_uuid   = digitalocean_vpc.main.id
  # IPv4 only: the containers see IPv6 clients as one Docker address, which would merge them in
  # the sign-in limits and audit log, and in any allow list. DNS has A records only.
  ipv6       = false
  monitoring = true
  backups    = false
  tags       = [digitalocean_tag.app.id]
  ssh_keys   = var.ssh_key_fingerprints

  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    environment          = var.environment
    image_registry       = var.image_registry
    kyc_domain           = var.kyc_domain
    backoffice_domain    = var.backoffice_domain
    api_domain           = var.api_domain
    acme_email           = var.alert_emails[0]
    ci_deploy_public_key = trimspace(var.ci_deploy_public_key)
    deploy_sh            = file("${path.module}/../bin/deploy.sh")
    backup_db_sh         = file("${path.module}/../bin/backup-db.sh")
    make_secrets_sh      = file("${path.module}/../bin/make-secrets.sh")
  })

  # Editing cloud-init, keys or the base image must never replace the server silently.
  lifecycle {
    ignore_changes = [user_data, ssh_keys, image]
  }
}

# DNS points here, so a rebuilt droplet keeps the same address.
resource "digitalocean_reserved_ip" "app" {
  region = var.region
}

resource "digitalocean_reserved_ip_assignment" "app" {
  ip_address = digitalocean_reserved_ip.app.ip_address
  droplet_id = digitalocean_droplet.app.id
}

resource "digitalocean_firewall" "app" {
  name = "${local.prefix}-app"
  tags = [digitalocean_tag.app.id]

  inbound_rule {
    protocol         = "tcp"
    port_range       = "80"
    source_addresses = ["0.0.0.0/0", "::/0"]
  }

  inbound_rule {
    protocol         = "tcp"
    port_range       = "443"
    source_addresses = ["0.0.0.0/0", "::/0"]
  }

  inbound_rule {
    protocol         = "tcp"
    port_range       = "22"
    source_addresses = var.ssh_allowed_cidrs
  }

  inbound_rule {
    protocol         = "icmp"
    source_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "tcp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "udp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "icmp"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
}
