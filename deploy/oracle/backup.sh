#!/usr/bin/env bash
# Nightly database backup (S4.7). Run by the voe-backup.timer systemd timer
# (installed by bootstrap.sh) or by hand as `ubuntu`:
#
#   /opt/voe/app/deploy/oracle/backup.sh
#
# pg_dump in custom format, gzipped, into /opt/voe/backups (chmod 600). Checks
# the dump is readable, keeps 14 days, and optionally copies it to OCI Object
# Storage when OCI_BACKUP_BUCKET is set in /opt/voe/.env and the `oci` CLI is
# installed (docs/deploy-oracle.md §9). The VM's disk and Object Storage are
# encrypted at rest by Oracle.
set -euo pipefail
# shellcheck source=deploy/oracle/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

KEEP_DAYS="${KEEP_DAYS:-14}"
require_env_file
mkdir -p "$VOE_BACKUP_DIR"
chmod 700 "$VOE_BACKUP_DIR"
umask 077

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$VOE_BACKUP_DIR/voe-$stamp.dump.gz"
log "dumping the database to $out"
# -Z0: custom format without its own compression; gzip does it once.
dc exec -T db pg_dump -U voe -d voe --format=custom -Z0 | gzip -6 > "$out.part"
gzip -t "$out.part"
# The dump must list its contents, or it is not a usable backup.
entries="$(gunzip -c "$out.part" | dc exec -T db pg_restore --list | grep -c ' TABLE ' || true)"
[[ "$entries" -gt 0 ]] || { rm -f "$out.part"; die "the dump lists no tables; not keeping it."; }
mv "$out.part" "$out"
log "backup ok: $out ($(du -h "$out" | cut -f1), $entries table entries)"

log "removing backups older than $KEEP_DAYS days"
find "$VOE_BACKUP_DIR" -maxdepth 1 -name 'voe-*.dump.gz' -type f -mtime "+$((KEEP_DAYS - 1))" -print -delete

bucket="$(grep -E '^OCI_BACKUP_BUCKET=' "$VOE_ENV_FILE" | cut -d= -f2- || true)"
if [[ -n "$bucket" ]]; then
  if command -v oci >/dev/null 2>&1; then
    log "copying to OCI Object Storage bucket $bucket"
    oci os object put --bucket-name "$bucket" --file "$out" --name "$(basename "$out")" --no-multipart --force >/dev/null
    log "uploaded"
  else
    log "WARNING: OCI_BACKUP_BUCKET is set but the oci CLI is not installed; skipped the upload."
  fi
fi
