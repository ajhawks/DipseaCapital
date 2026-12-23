#!/usr/bin/env bash
# Download the two models onto the VM (S4.7). Run as `ubuntu` after bootstrap.sh
# and after filling in /opt/voe/.env:
#
#   /opt/voe/app/deploy/oracle/fetch-model.sh            # both models
#   /opt/voe/app/deploy/oracle/fetch-model.sh --whisper  # only the speech model
#   /opt/voe/app/deploy/oracle/fetch-model.sh --llm      # only the language model
#
# 1. whisper ggml-base.en.bin (~142 MiB) from the official whisper.cpp model
#    repository on Hugging Face, checked against a known SHA-256.
# 2. The Ollama language model (llama3.1:8b, ~4.9 GB) into the ollama volume,
#    pulled by a throwaway container (the running ollama service has no
#    internet access). Owner decision D12.
# Safe to re-run: a model that is already there and correct is kept.
set -euo pipefail
# shellcheck source=deploy/oracle/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

WHISPER_URL_SRC="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin"
# SHA-256 of ggml-base.en.bin. Cross-checked 2026-12-22: a copy downloaded from
# the URL above had this SHA-256 and SHA-1 137c40403d78fd54d454da0f9bd998f78703390c,
# the SHA-1 whisper.cpp's models/README.md lists for base.en. You can also compare
# it with the "SHA256" shown on the file's Hugging Face page.
WHISPER_SHA256="a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002"

want_whisper=1 want_llm=1
case "${1:-}" in
  --whisper) want_llm=0 ;;
  --llm) want_whisper=0 ;;
  "") ;;
  *) die "usage: $0 [--whisper|--llm]" ;;
esac

sha256_of() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1 || shasum -a 256 "$1" | cut -d' ' -f1; }

fetch_whisper() {
  local dest="$VOE_MODELS_DIR/ggml-base.en.bin"
  mkdir -p "$VOE_MODELS_DIR"
  if [[ -f "$dest" && "$(sha256_of "$dest")" == "$WHISPER_SHA256" ]]; then
    log "whisper model already present and verified: $dest"
    return
  fi
  log "downloading whisper model (~142 MiB)"
  curl -fL --retry 3 --proto '=https' --tlsv1.2 -o "$dest.part" "$WHISPER_URL_SRC"
  local got
  got="$(sha256_of "$dest.part")"
  log "SHA-256: $got"
  if [[ "$got" != "$WHISPER_SHA256" ]]; then
    rm -f "$dest.part"
    die "checksum mismatch (expected $WHISPER_SHA256). Nothing was installed."
  fi
  mv "$dest.part" "$dest"
  chmod 644 "$dest"
  log "whisper model verified and saved: $dest"
}

fetch_llm() {
  require_env_file
  log "pulling the language model into the ollama volume (~4.9 GB, several minutes)"
  dc --profile setup run --rm ollama-pull
  log "language model ready. deploy.sh loads it into memory after each deploy."
}

if (( want_whisper )); then fetch_whisper; fi
if (( want_llm )); then fetch_llm; fi
