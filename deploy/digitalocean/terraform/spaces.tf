# The provider needs a Spaces key in its environment (SPACES_ACCESS_KEY_ID /
# SPACES_SECRET_ACCESS_KEY) to create buckets. See README-terraform.md.

resource "digitalocean_spaces_bucket" "photos" {
  name   = "${local.prefix}-photos-${var.name_suffix}"
  region = local.spaces_region
  acl    = "private" # photos must never be public. No CORS: the backend streams files.

  versioning {
    enabled = true
  }

  lifecycle_rule {
    id      = "expire-old-versions"
    enabled = true

    noncurrent_version_expiration {
      days = var.photo_noncurrent_days
    }

    abort_incomplete_multipart_upload_days = 1
  }
}

resource "digitalocean_spaces_bucket" "backups" {
  name   = "${local.prefix}-backups-${var.name_suffix}"
  region = local.spaces_region
  acl    = "private"

  versioning {
    enabled = true
  }

  lifecycle_rule {
    id      = "expire-db-dumps"
    enabled = true
    prefix  = "db/"

    expiration {
      days = var.backup_retention_days
    }
  }

  lifecycle_rule {
    id      = "expire-old-versions"
    enabled = true

    noncurrent_version_expiration {
      days = 7
    }
  }
}

# Least privilege: one key per purpose, each limited to one bucket.
# Needs provider >= 2.67 (digitalocean_spaces_key with grant blocks).
resource "digitalocean_spaces_key" "app" {
  name = "${local.prefix}-app-photos"

  grant {
    bucket     = digitalocean_spaces_bucket.photos.name
    permission = "readwrite"
  }
}

resource "digitalocean_spaces_key" "backup" {
  name = "${local.prefix}-backup"

  grant {
    bucket     = digitalocean_spaces_bucket.backups.name
    permission = "readwrite"
  }
}
