locals {
  droplet_alerts = {
    cpu    = { type = "v1/insights/droplet/cpu", value = 80, window = "10m", description = "CPU above 80% for 10 minutes" }
    memory = { type = "v1/insights/droplet/memory_utilization_percent", value = 85, window = "10m", description = "Memory above 85% for 10 minutes" }
    disk   = { type = "v1/insights/droplet/disk_utilization_percent", value = 80, window = "5m", description = "Disk above 80% for 5 minutes" }
  }

  # Alert type names for managed databases are the least certain part of this
  # module. Unverified. Turn off with enable_database_alerts = false if rejected.
  database_alerts = var.enable_database_alerts ? {
    cpu    = { type = "v1/dbaas/alerts/cpu_threshold", value = 80, window = "10m", description = "DB CPU above 80% for 10 minutes" }
    memory = { type = "v1/dbaas/alerts/memory_utilization_threshold", value = 85, window = "10m", description = "DB memory above 85% for 10 minutes" }
    disk   = { type = "v1/dbaas/alerts/disk_utilization_threshold", value = 80, window = "5m", description = "DB disk above 80% for 5 minutes" }
  } : {}

  uptime_targets = {
    api        = "https://${var.api_domain}/api/v1/_health/ready"
    kyc        = "https://${var.kyc_domain}/"
    backoffice = "https://${var.backoffice_domain}/"
  }
}

resource "digitalocean_monitor_alert" "droplet" {
  for_each = local.droplet_alerts

  description = "${local.prefix} ${each.value.description}"
  type        = each.value.type
  compare     = "GreaterThan"
  value       = each.value.value
  window      = each.value.window
  enabled     = true
  tags        = [digitalocean_tag.app.id]

  alerts {
    email = var.alert_emails
  }
}

resource "digitalocean_monitor_alert" "database" {
  for_each = local.database_alerts

  description = "${local.prefix} ${each.value.description}"
  type        = each.value.type
  compare     = "GreaterThan"
  value       = each.value.value
  window      = each.value.window
  enabled     = true
  entities    = [digitalocean_database_cluster.pg.id]

  alerts {
    email = var.alert_emails
  }
}

resource "digitalocean_uptime_check" "this" {
  for_each = local.uptime_targets

  name    = "${local.prefix}-${each.key}"
  target  = each.value
  type    = "https"
  regions = ["eu_west"]
  enabled = true
}

resource "digitalocean_uptime_alert" "down" {
  for_each = local.uptime_targets

  name       = "${local.prefix}-${each.key}-down"
  check_id   = digitalocean_uptime_check.this[each.key].id
  type       = "down"
  period     = "2m"
  comparison = "less_than"
  threshold  = 1

  notifications {
    email = var.alert_emails
  }
}

resource "digitalocean_uptime_alert" "tls_expiry" {
  for_each = local.uptime_targets

  name       = "${local.prefix}-${each.key}-tls-expiry"
  check_id   = digitalocean_uptime_check.this[each.key].id
  type       = "ssl_expiry"
  period     = "2m"
  comparison = "less_than"
  threshold  = 14 # days

  notifications {
    email = var.alert_emails
  }
}
