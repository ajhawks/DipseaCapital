#!/usr/bin/env bash
# Deploy (or update) the app on the VM (S4.7). Run as `ubuntu`:
#
#   /opt/voe/app/deploy/oracle/deploy.sh             # latest main
#   /opt/voe/app/deploy/oracle/deploy.sh v1.2.0      # a tag
#   /opt/voe/app/deploy/oracle/deploy.sh 1a2b3c4     # a commit
#
# Fetches the code, builds the images on this VM, restarts what changed, waits
# until every service is healthy, then records the deployed commit so
# rollback.sh can return to the previous one. Database migrations run when the
# app starts; they are versioned and safe to run on every start.
set -euo pipefail
# shellcheck source=deploy/oracle/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Everything is inside main(), so bash has read the whole script before the git
# checkout below replaces this file with another version.
main() {
  local ref="${1:-origin/main}" commit host
  require_env_file
  mkdir -p "$VOE_STATE_DIR"

  cd "$VOE_APP_DIR"
  if [[ "${VOE_SKIP_GIT:-0}" == "1" ]]; then
    # Local test only: deploy the working tree as it is.
    commit="$(git rev-parse HEAD)"
    log "VOE_SKIP_GIT=1: deploying the current checkout ($commit) without fetching"
  else
    if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
      die "$VOE_APP_DIR has local changes; refusing to deploy over them (git status)."
    fi
    log "fetching from origin"
    git fetch --quiet --tags --prune origin
    commit="$(git rev-parse --verify --quiet "$ref^{commit}")" || die "unknown ref: $ref"
    git -c advice.detachedHead=false checkout --quiet --detach "$commit"
  fi
  log "deploying $(git log -1 --format='%h %s' "$commit")"

  log "building images (first build takes several minutes)"
  dc pull --quiet --ignore-buildable caddy db ollama
  dc build --pull app whisper

  log "starting services and waiting until they are healthy"
  if ! dc up -d --remove-orphans --wait --wait-timeout 600; then
    dc ps
    die "services did not become healthy. Logs: docker compose -p $VOE_PROJECT logs --tail=100 app. Previous version: rollback.sh"
  fi

  # Record what is running: current -> previous, new -> current.
  if [[ -f "$VOE_STATE_DIR/current" && "$(cat "$VOE_STATE_DIR/current")" != "$commit" ]]; then
    cp "$VOE_STATE_DIR/current" "$VOE_STATE_DIR/previous"
  fi
  echo "$commit" > "$VOE_STATE_DIR/current"
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$commit" >> "$VOE_STATE_DIR/history.log"

  # Load the language model into memory now, so the first trader's parse does not
  # wait for 5 GB to come off the disk. Best effort: skipped if not pulled yet.
  log "loading the language model into memory (best effort)"
  if dc exec -T app node -e "
    const m = process.env.LLM_MODEL;
    fetch('http://ollama:11434/api/generate', { method: 'POST', body: JSON.stringify({ model: m, keep_alive: -1 }), signal: AbortSignal.timeout(300000) })
      .then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200)); console.log('model loaded: ' + m); })
      .catch((e) => { console.error('model not loaded: ' + e.message); process.exit(1); });
  "; then :; else
    log "WARNING: the language model is not loaded (run fetch-model.sh --llm). Typed orders on the rule path still work."
  fi

  dc ps
  host="$(grep -E '^PUBLIC_HOSTNAME=' "$VOE_ENV_FILE" | cut -d= -f2- || true)"
  if [[ -n "$host" ]] && curl -fsS --max-time 10 -o /dev/null "https://$host/api/health" 2>/dev/null; then
    log "https://$host/api/health answers 200"
  else
    log "NOTE: https://$host/api/health did not answer from here yet (DNS or the first certificate may still be pending)."
  fi
  log "deployed $commit"
}

main "$@"
exit
