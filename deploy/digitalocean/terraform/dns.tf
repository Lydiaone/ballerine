# Optional. Only when var.dns_zone is set (the zone must already exist in DigitalOcean DNS).

locals {
  dns_hosts = var.dns_zone == "" ? {} : {
    kyc        = var.kyc_domain
    backoffice = var.backoffice_domain
    api        = var.api_domain
  }
}

resource "digitalocean_record" "app" {
  for_each = local.dns_hosts

  domain = var.dns_zone
  type   = "A"
  # Name relative to the zone; "@" for the zone apex.
  name  = each.value == var.dns_zone ? "@" : trimsuffix(each.value, ".${var.dns_zone}")
  value = digitalocean_reserved_ip.app.ip_address
  ttl   = 300

  lifecycle {
    precondition {
      condition     = each.value == var.dns_zone || endswith(each.value, ".${var.dns_zone}")
      error_message = "${each.value} is not inside the DNS zone ${var.dns_zone}."
    }
  }
}

# Only Let's Encrypt may issue certificates for this zone.
resource "digitalocean_record" "caa" {
  count = var.dns_zone == "" ? 0 : 1

  domain = var.dns_zone
  type   = "CAA"
  name   = "@"
  flags  = 0
  tag    = "issue"
  value  = "letsencrypt.org."
  ttl    = 3600
}
