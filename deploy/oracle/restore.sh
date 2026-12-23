#!/usr/bin/env bash
# Restore the database from a backup made by backup.sh (S4.7). Run as `ubuntu`:
#
#   /opt/voe/app/deploy/oracle/restore.sh /opt/voe/backups/voe-20261222T030000Z.dump.gz
#
# REPLACES the current database. Steps:
#   1. stop the app (nobody can change anything mid-restore)
#   2. drop and recreate the database, restore the dump into it
#   3. start the app: migrations bring the schema up to date, and the startup
#      sweep moves any draft whose handoff was in progress to `uncertain`
#      (logged as handoff_sweep; never re-sent, S4.6). With Silexx off, no draft
#      is ever in progress, so normally nothing moves.
#   4. verify the audit hash chain (npm run audit:verify).
set -euo pipefail
# shellcheck source=deploy/oracle/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

file="${1:-}"
[[ -n "$file" && -f "$file" ]] || die "usage: $0 <backup .dump.gz> [--yes]"
require_env_file
gzip -t "$file" || die "$file is not a readable gzip file"

if [[ "${2:-}" != "--yes" ]]; then
  printf 'This REPLACES the live database with %s.\nType "restore" to continue: ' "$file"
  read -r answer
  [[ "$answer" == "restore" ]] || die "cancelled"
fi

start=$(date +%s)
log "making sure the database is running"
dc up -d --wait db

log "stopping the app"
dc stop app

log "recreating the database"
dc exec -T db psql -v ON_ERROR_STOP=1 -U voe -d postgres -q \
  -c 'DROP DATABASE IF EXISTS voe WITH (FORCE);' \
  -c 'CREATE DATABASE voe OWNER voe;'

log "restoring $file"
gunzip -c "$file" | dc exec -T db pg_restore -U voe -d voe --no-owner --exit-on-error

log "starting the app (migrations + startup sweep)"
dc up -d --wait app caddy
dc logs --no-log-prefix app | grep -E '"event":"(store_ready|handoff_sweep)"' | tail -n 2 || true

log "verifying the audit chain"
if dc exec -T app npm run --silent audit:verify --workspace=server; then
  log "restore complete in $(( $(date +%s) - start )) s; audit chain intact"
else
  die "audit:verify FAILED on the restored database. Do not use it; investigate before going on."
fi
