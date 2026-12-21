# Terraform for the KYC system on DigitalOcean

`terraform validate` passes with Terraform 1.17.3 and the DigitalOcean provider 2.113.0
(pinned in `.terraform.lock.hcl` for linux_amd64; commit that file when it changes. On a Mac,
`terraform init` adds its own platform's hash to it, which is fine to commit).
It has never been run with `plan` or `apply` against a real account, so expect small fixes on
the first run. See "Not verified" at the bottom.

Per-bucket Spaces keys need `digitalocean_spaces_key` with `grant` blocks.
This module uses them (provider 2.67 or newer). If your provider rejects them,
do not fall back to a full-access key. Create two keys by hand in the
DigitalOcean panel, each limited to one bucket, and delete the two
`digitalocean_spaces_key` resources and their outputs.

## Prerequisites

- Terraform 1.6 or newer (1.10 or newer for state locking).
- A DigitalOcean API token with read and write access.
- An SSH key uploaded to DigitalOcean. You need its fingerprint.
- A temporary full-access Spaces key. Terraform uses it only to create buckets.
  It is not stored in state.
- A private Spaces bucket for Terraform state (see `backend.tf.example`).
- `../bin/deploy.sh`, `../bin/backup-db.sh` and `../bin/make-secrets.sh` must exist. They are read
  at plan time.

## Run it

```sh
export DIGITALOCEAN_TOKEN=...
export SPACES_ACCESS_KEY_ID=...
export SPACES_SECRET_ACCESS_KEY=...

cp backend.tf.example backend.tf        # edit bucket and key
cp staging.tfvars.example staging.tfvars  # edit values

# State bucket credentials (a different key from the one above):
export AWS_ACCESS_KEY_ID=...
export AWS_SECRET_ACCESS_KEY=...

terraform init
terraform plan  -var-file=staging.tfvars
terraform apply -var-file=staging.tfvars
```

For production use a different `key` in `backend.tf` (or `terraform init -reconfigure`)
and `-var-file=production.tfvars`. One state per environment. Never share one.

The state holds the database password and Spaces keys. Keep the state bucket
private. Never commit state, `*.tfvars` or `backend.tf`.

## What it creates

Everything is named `kyc-<environment>-...` and grouped in one DigitalOcean project.

- A VPC, one Ubuntu 24.04 droplet (set up by cloud-init) and a reserved IP.
- A cloud firewall: 80 and 443 open, SSH only from `ssh_allowed_cidrs`, ICMP.
- Managed PostgreSQL 17, private network only. Only the droplet can connect.
  Database `kyc`, user `kyc_app`.
- Two private Spaces buckets: photos and backups (versioned, with expiry rules).
- Two Spaces keys, each limited to one bucket.
- CPU, memory and disk alerts for the droplet and the database.
- Uptime checks with alerts for the API, KYC page and back office.
- Optional DNS records and a CAA record (only if `dns_zone` is set).

The droplet is never replaced when you change `user_data`, SSH keys or the image.
To rebuild it on purpose, use `terraform apply -replace=digitalocean_droplet.app`.
The reserved IP moves to the new droplet.

## Monthly cost (estimates)

List prices from memory, in USD. Check the DigitalOcean pricing page.

| Item | Staging | Production |
| --- | --- | --- |
| Droplet | 2 vCPU / 4 GB, about $24 | 4 vCPU / 8 GB, about $48 |
| PostgreSQL 1 vCPU / 2 GB | 1 node, about $30 | 2 nodes, about $60 |
| Spaces (250 GB included) | $5 each | $5 each |
| Reserved IP (attached), monitoring, uptime checks | $0 | $0 |
| Total | about $59 | about $113 (about $83 with one DB node) |

Spaces billing is per account, so two environments in one account share one $5 base fee.
Extra storage and traffic cost more.

## What to do next

1. Get the outputs for the secrets files: `terraform output -raw` with `backend_database_url`,
   `backup_database_url`, `app_spaces_access_key`, `app_spaces_secret_key`,
   `backup_spaces_access_key`, `backup_spaces_secret_key`; and `terraform output` for
   `spaces_endpoint`, `photos_bucket` and `backups_bucket`. `database_ca_certificate` is for
   checking the database's certificate. The return-URL allow list and the privacy notice URL
   are yours to choose; they do not come from Terraform.
2. Give `kyc_app` rights on its database. A fresh PostgreSQL 15+ user cannot
   create tables in `public`. Connect once as the admin user
   (`terraform output -raw database_admin_private_uri`, from the droplet) and run
   `GRANT ALL ON SCHEMA public TO kyc_app;` while connected to the `kyc` database.
   If migrations still fail, also run `ALTER DATABASE kyc OWNER TO kyc_app;`.
3. SSH to the droplet as `ops`, run `sudo /opt/kyc/bin/make-secrets.sh`, and fill in its
   CHANGE_ME values from the outputs above (see `../README.md`). Cloud-init never writes secrets.
4. Point DNS at `terraform output reserved_ip` (skip if `dns_zone` was set).
5. Run the first deploy. See `../README.md`.

Cloud-init needs a few minutes after the droplet is created. Check with
`cloud-init status --wait` on the droplet.

## Not verified

`terraform validate` checks argument names and types, not values or the account. Checked:
the rendered cloud-init parses as YAML and carries the three scripts unchanged. Not checked:

- The lowest provider version in `versions.tf` (2.67, for `digitalocean_spaces_key`); only
  2.113.0 was tried.
- The database alert types in `monitoring.tf` (`v1/dbaas/alerts/...`) and the uptime alert
  values for the `down` type (`comparison`, `threshold`): the API checks them only on apply.
  If apply rejects the database ones, set `enable_database_alerts = false` and create those
  alerts in the panel.
- The database user password is available right after creation. The Prisma URL output depends on it.
- Droplet cloud-init `write_files` with `defer: true` needs cloud-init 23.4 or newer. Ubuntu 24.04 has it.
