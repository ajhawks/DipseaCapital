#!/usr/bin/env bash
# Redeploy the previously deployed commit (S4.7). Run as `ubuntu`:
#
#   /opt/voe/app/deploy/oracle/rollback.sh
#
# Rolls back code only, never data. Running it twice returns to where you
# started (each deploy records the one before it). History: /opt/voe/state/history.log
# Only commits that contain deploy/oracle/ (S4.7 or later) can be deployed.
set -euo pipefail
# shellcheck source=deploy/oracle/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ -f "$VOE_STATE_DIR/previous" ]] || die "no previous deploy recorded in $VOE_STATE_DIR/previous"
previous="$(cat "$VOE_STATE_DIR/previous")"
log "rolling back to $previous"
exec "$(dirname "${BASH_SOURCE[0]}")/deploy.sh" "$previous"
