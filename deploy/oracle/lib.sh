#!/usr/bin/env bash
# shellcheck disable=SC2034  # the variables are used by the scripts that source this
# Shared settings for the deploy/oracle scripts (S4.7). Sourced, not run.
# Everything can be overridden from the environment (the local test does that);
# on the VM the defaults are right.

VOE_ROOT="${VOE_ROOT:-/opt/voe}"
VOE_APP_DIR="${VOE_APP_DIR:-$VOE_ROOT/app}"
VOE_ENV_FILE="${VOE_ENV_FILE:-$VOE_ROOT/.env}"
VOE_STATE_DIR="${VOE_STATE_DIR:-$VOE_ROOT/state}"
VOE_BACKUP_DIR="${VOE_BACKUP_DIR:-$VOE_ROOT/backups}"
VOE_MODELS_DIR="${VOE_MODELS_DIR:-$VOE_ROOT/models}"
VOE_PROJECT="${VOE_PROJECT:-voe}"
VOE_COMPOSE_FILE="${VOE_COMPOSE_FILE:-$VOE_APP_DIR/deploy/oracle/docker-compose.yml}"
# Extra compose file layered on top (used only by the local test).
VOE_COMPOSE_EXTRA="${VOE_COMPOSE_EXTRA:-}"

log() { printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*" >&2; exit 1; }

# docker compose with this deployment's project, env file and compose file(s).
dc() {
  local files=(-f "$VOE_COMPOSE_FILE")
  if [[ -n "$VOE_COMPOSE_EXTRA" ]]; then files+=(-f "$VOE_COMPOSE_EXTRA"); fi
  docker compose -p "$VOE_PROJECT" --env-file "$VOE_ENV_FILE" "${files[@]}" "$@"
}

require_env_file() {
  [[ -f "$VOE_ENV_FILE" ]] || die "$VOE_ENV_FILE is missing (run bootstrap.sh, then fill it in)."
  local mode
  mode="$(stat -c '%a' "$VOE_ENV_FILE" 2>/dev/null || stat -f '%Lp' "$VOE_ENV_FILE")"
  if [[ "$mode" != "600" && "$mode" != "400" ]]; then
    die "$VOE_ENV_FILE must be readable only by its owner: chmod 600 $VOE_ENV_FILE"
  fi
}
