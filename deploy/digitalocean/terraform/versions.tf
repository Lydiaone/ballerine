terraform {
  required_version = ">= 1.6"

  required_providers {
    digitalocean = {
      source = "digitalocean/digitalocean"

      # Minimum versions per resource (from memory of the provider changelog;
      # NOT verified against the registry, no network access when this was written):
      #   digitalocean_reserved_ip(+_assignment)  2.30+  (renamed from floating_ip)
      #   digitalocean_uptime_check / _alert      2.36+
      #   digitalocean_monitor_alert              2.x, DBaaS alert types are newer (2.4x+)
      #   digitalocean_spaces_key with grant{}    2.67+  (per-bucket Spaces keys)
      # The tightest one is digitalocean_spaces_key, so we require 2.67.
      version = ">= 2.67, < 3.0"
    }
  }
}

# Authentication (never put these in a tfvars file):
#   DIGITALOCEAN_TOKEN        API token (read+write)
#   SPACES_ACCESS_KEY_ID      \ a full-access Spaces key used ONLY by Terraform to
#   SPACES_SECRET_ACCESS_KEY  / create the buckets. It is not stored in state.
provider "digitalocean" {}
