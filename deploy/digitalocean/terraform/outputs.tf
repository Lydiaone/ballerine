output "reserved_ip" {
  description = "Point DNS A records here (or let Terraform do it with dns_zone)."
  value       = digitalocean_reserved_ip.app.ip_address
}

output "droplet_id" {
  value = digitalocean_droplet.app.id
}

output "spaces_endpoint" {
  value = "https://${local.spaces_region}.digitaloceanspaces.com"
}

output "photos_bucket" {
  value = digitalocean_spaces_bucket.photos.name
}

output "backups_bucket" {
  value = digitalocean_spaces_bucket.backups.name
}

output "database_private_host" {
  value     = digitalocean_database_cluster.pg.private_host
  sensitive = true
}

output "database_port" {
  value     = digitalocean_database_cluster.pg.port
  sensitive = true
}

output "database_name" {
  value = digitalocean_database_db.kyc.name
}

output "database_user" {
  value = digitalocean_database_user.app.name
}

output "database_password" {
  value     = digitalocean_database_user.app.password
  sensitive = true
}

# Prisma 4.16 reads sslmode and connection_limit from the URL.
output "backend_database_url" {
  value     = "postgresql://${digitalocean_database_user.app.name}:${urlencode(digitalocean_database_user.app.password)}@${digitalocean_database_cluster.pg.private_host}:${digitalocean_database_cluster.pg.port}/${digitalocean_database_db.kyc.name}?sslmode=require&connection_limit=5"
  sensitive = true
}

# For backup-db.sh: pg_dump refuses Prisma's connection_limit parameter. kyc_app owns every table
# (it runs the migrations), so it can dump them all.
output "backup_database_url" {
  value     = "postgresql://${digitalocean_database_user.app.name}:${urlencode(digitalocean_database_user.app.password)}@${digitalocean_database_cluster.pg.private_host}:${digitalocean_database_cluster.pg.port}/${digitalocean_database_db.kyc.name}?sslmode=require"
  sensitive = true
}

# Extra (not in the original brief): the admin URI, needed once to grant
# schema rights to kyc_app. See README-terraform.md.
output "database_admin_private_uri" {
  value     = digitalocean_database_cluster.pg.private_uri
  sensitive = true
}

output "database_ca_certificate" {
  value     = data.digitalocean_database_ca.pg.certificate
  sensitive = true
}

output "app_spaces_access_key" {
  description = "Photos bucket, readwrite only."
  value       = digitalocean_spaces_key.app.access_key
  sensitive   = true
}

output "app_spaces_secret_key" {
  value     = digitalocean_spaces_key.app.secret_key
  sensitive = true
}

output "backup_spaces_access_key" {
  description = "Backups bucket, readwrite only."
  value       = digitalocean_spaces_key.backup.access_key
  sensitive   = true
}

output "backup_spaces_secret_key" {
  value     = digitalocean_spaces_key.backup.secret_key
  sensitive = true
}
