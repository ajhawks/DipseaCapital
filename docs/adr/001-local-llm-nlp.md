# ADR 001 — Local LLM for Iteration 2 NLP parsing

**Status:** Accepted
**Date:** 2026-07-24
**Supersedes:** the earlier (abandoned) FastAPI/Postgres/Deepgram design records.

*`DESIGN.md` §-references are to the original design doc, removed in S0.1
(`git show dba25da:DESIGN.md`). The current spec is `DESIGN_DOC.md`.*

> **Update 2026-12-22 (S2.4, S4.6):** the `ENABLE_NLP` flag and the rigid regex
> parser described below are gone. Every utterance now goes through one pipeline:
> a deterministic fast path, then this local model only when needed; if the model
> is unreachable the server answers 503 with no fallback. On Render, `LLM_BASE_URL`
> must be unset or loopback, so hosting never calls a remote model. The decision
> itself (local model only, never a hosted LLM) is unchanged.

> **Amendment 2026-12-22 (owner decision D12, S4.7):** "local" means
> **firm-controlled and self-hosted**, not only "on a developer's Mac". The model
> may run on the firm's own Oracle Cloud Always Free VM, next to the app, as the
> internal `ollama` service in `deploy/oracle/docker-compose.yml`: no published
> port, reachable only on the VM's internal Docker network, enabled explicitly
> with `ALLOW_INTERNAL_LLM=ollama` (the server refuses any other non-loopback
> `LLM_BASE_URL` on a hosted deploy). Trade-intent text still never goes to a
> hosted LLM API or any third party's model. Render (the paid fallback) still
> allows only unset or loopback. Expect higher model-path latency on 2 ARM cores
> than on a Mac; the rule-based fast path is unchanged.

## Context

Iteration 1 ships a rule-based regex parser (`server/src/services/parser`) that only
accepts a rigid grammar (`<side> <qty> shares of <TICKER> at <price|market>`).
Iteration 2 (DESIGN.md §2, §6.4) adds free-form speech understanding behind the
`ENABLE_NLP` feature flag via the existing `interpretWithNLP()` seam.

We needed to pick how that NLP layer is powered. Options considered:

- **Hosted LLM API** (OpenAI / Anthropic) — highest accuracy, but adds per-call cost,
  a network dependency, and sends trade-intent text to a third party. For a compliance-
  sensitive trading tool that is an unwelcome data-egress path.
- **Local Llama over an OpenAI-compatible endpoint** (Ollama / LM Studio / llama.cpp).
- **Keep regex only** — rejected; it cannot handle free-form speech, which is the whole
  point of Iteration 2.

## Decision

Use a **local Llama model** served behind an **OpenAI-compatible `/v1/chat/completions`
endpoint**, called with the built-in `fetch` (no SDK). Configuration is entirely via the
repo-root `.env`:

- `LLM_BASE_URL` (default `http://localhost:11434/v1`)
- `LLM_MODEL` (e.g. `llama3.1:8b`)
- `LLM_TIMEOUT_MS` (default `15000`)
- `LLM_MIN_CONFIDENCE` (default `0.6`)

The model is asked to return strict JSON (`response_format: json_object`) matching
`ParsedOrder`. Recoverable problems (missing fields, ambiguous symbol, low confidence)
are surfaced as `ParseError` so the route returns a `422`, never a silent bad draft.

## Consequences

- **No data egress, no per-call cost, no cloud dependency** — trade intent never leaves
  the operator's infrastructure. This matches the compliance posture in DESIGN.md §15.
- **Provider-agnostic** — any runtime exposing the OpenAI chat API (Ollama, LM Studio,
  llama.cpp `server`) works by changing `LLM_BASE_URL`; swapping providers needs no code
  change.
- **No new npm dependency** — the NLP client mirrors the existing `fetch`-based
  `silexxClient.ts`.
- **Additive & reversible** — the regex parser path is untouched; with `ENABLE_NLP=false`
  (the default) behaviour is identical to Iteration 1.
- **Trade-off:** local small models are less accurate than frontier hosted models. We
  mitigate with a strict JSON contract, a confidence floor, deterministic symbol
  resolution (see ADR 002), and the unchanged human `ReviewPanel` confirm gate.
