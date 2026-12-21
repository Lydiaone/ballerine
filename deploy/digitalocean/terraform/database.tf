resource "digitalocean_database_cluster" "pg" {
  name                 = "${local.prefix}-pg"
  engine               = "pg"
  version              = "17"
  size                 = var.db_size
  region               = var.region
  node_count           = var.db_node_count # 2 adds a standby node for automatic failover
  private_network_uuid = digitalocean_vpc.main.id

  maintenance_window {
    day  = var.db_maintenance_day
    hour = var.db_maintenance_hour
  }
}

resource "digitalocean_database_db" "kyc" {
  cluster_id = digitalocean_database_cluster.pg.id
  name       = "kyc"
}

resource "digitalocean_database_user" "app" {
  cluster_id = digitalocean_database_cluster.pg.id
  name       = "kyc_app"
}

# Only the droplet tag may connect. No public IPs.
resource "digitalocean_database_firewall" "pg" {
  cluster_id = digitalocean_database_cluster.pg.id

  rule {
    type  = "tag"
    value = digitalocean_tag.app.id
  }
}

data "digitalocean_database_ca" "pg" {
  cluster_id = digitalocean_database_cluster.pg.id
}
