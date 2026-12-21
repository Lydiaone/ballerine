variable "environment" {
  description = "Environment name. Prefixes every resource as kyc-<environment>."
  type        = string

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be \"staging\" or \"production\"."
  }
}

variable "region" {
  description = "DigitalOcean region for the droplet, VPC, database and reserved IP."
  type        = string
  default     = "fra1"
}

variable "spaces_region" {
  description = "Region for the Spaces buckets. Empty means the same as var.region."
  type        = string
  default     = ""
}

variable "name_suffix" {
  description = "Short unique string appended to bucket names (bucket names are global), e.g. a company slug."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,20}$", var.name_suffix))
    error_message = "name_suffix must be 2-21 characters: lowercase letters, digits and dashes."
  }
}

variable "droplet_size" {
  description = "Droplet size slug."
  type        = string
  default     = "s-4vcpu-8gb"
}

variable "ssh_key_fingerprints" {
  description = "Fingerprints (or IDs) of SSH keys already uploaded to DigitalOcean. Root gets these keys; the ops user gets a copy."
  type        = list(string)

  validation {
    condition     = length(var.ssh_key_fingerprints) > 0
    error_message = "Give at least one SSH key fingerprint, or nobody can log in."
  }
}

variable "ssh_allowed_cidrs" {
  description = "CIDRs allowed to reach SSH (TCP 22). No default on purpose. Must not be open to the world."
  type        = list(string)

  validation {
    condition     = length(var.ssh_allowed_cidrs) > 0 && !contains(var.ssh_allowed_cidrs, "0.0.0.0/0") && !contains(var.ssh_allowed_cidrs, "::/0")
    error_message = "ssh_allowed_cidrs must be non-empty and must not contain 0.0.0.0/0 or ::/0."
  }
}

variable "ci_deploy_public_key" {
  description = "Public SSH key line for the CI deploy user (restricted to deploy.sh). Empty means no key is installed."
  type        = string
  default     = ""

  validation {
    condition     = !can(regex("[\\r\\n]", trimspace(var.ci_deploy_public_key)))
    error_message = "ci_deploy_public_key must be a single line."
  }
}

variable "image_registry" {
  description = "Container registry prefix for the app images, e.g. ghcr.io/lydiaone."
  type        = string

  validation {
    condition     = length(var.image_registry) > 0
    error_message = "image_registry must not be empty."
  }
}

variable "kyc_domain" {
  description = "Full hostname of the hosted KYC page, e.g. kyc.example.com."
  type        = string

  validation {
    condition     = length(var.kyc_domain) > 0
    error_message = "kyc_domain must not be empty."
  }
}

variable "backoffice_domain" {
  description = "Full hostname of the back office, e.g. backoffice.example.com."
  type        = string

  validation {
    condition     = length(var.backoffice_domain) > 0
    error_message = "backoffice_domain must not be empty."
  }
}

variable "api_domain" {
  description = "Full hostname of the API, e.g. api.example.com."
  type        = string

  validation {
    condition     = length(var.api_domain) > 0
    error_message = "api_domain must not be empty."
  }
}

variable "dns_zone" {
  description = "DNS zone hosted in DigitalOcean (e.g. example.com). Empty means Terraform creates no DNS records."
  type        = string
  default     = ""
}

variable "db_size" {
  description = "Managed PostgreSQL node size slug."
  type        = string
  default     = "db-s-1vcpu-2gb"
}

variable "db_node_count" {
  description = "Number of database nodes. 1 = no standby. 2 = one standby node for automatic failover."
  type        = number
  default     = 1

  validation {
    condition     = contains([1, 2, 3], var.db_node_count)
    error_message = "db_node_count must be 1, 2 or 3."
  }
}

variable "db_maintenance_day" {
  description = "Day of the weekly database maintenance window (lowercase, e.g. sunday)."
  type        = string
  default     = "sunday"
}

variable "db_maintenance_hour" {
  description = "Start of the maintenance window, UTC, format HH:MM:SS."
  type        = string
  default     = "03:00:00"
}

variable "photo_noncurrent_days" {
  description = "Days to keep old (noncurrent) versions of photo objects."
  type        = number
  default     = 30
}

variable "backup_retention_days" {
  description = "Days to keep database backups under the db/ prefix."
  type        = number
  default     = 35
}

variable "alert_emails" {
  description = "Email addresses that receive monitoring and uptime alerts."
  type        = list(string)

  validation {
    condition     = length(var.alert_emails) > 0
    error_message = "alert_emails must contain at least one address."
  }
}

variable "enable_database_alerts" {
  description = "Create CPU/memory/disk alerts for the database cluster. Set false if your provider version rejects the dbaas alert types."
  type        = bool
  default     = true
}
