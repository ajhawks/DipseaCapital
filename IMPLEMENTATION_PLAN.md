# Implementation Plan

How to get from the current codebase to a reliable first release of the Voice
Order Entry Assistant. The spec is `DESIGN_DOC.md`; its safety invariants are
release-blocking and are not repeated here, only referenced as **INV-n**. These
two files are the only planning documents; ADRs live in `docs/adr/`.

The earlier M1 work (eval harness, Wilson CIs, McNemar compare, dataset v2) is
done and reused as-is; its baselines are in §9.

**Working rules:**
- **Evidence or it isn't done.** A task is ✅ only with the evidence its *Accept*
  names (a test run, an eval result file, a `compare.mts` output), logged in §9.
- **Missed targets are reported, not hidden.** Log the actual number; the task
  stays open or is explicitly re-scoped here.
- **Parser changes include a before/after.** Any task touching `services/nlp`,
  `services/parser` or `services/symbols` runs the dev eval before and after;
  `compare.mts` must show no significant regression (McNemar p < 0.05) in
  categories the task wasn't meant to change. Tune on `dev`; run `heldout` only
  at phase exits.
- **Commits are prefixed with the task ID** (e.g. `[S1.2]`).
- **Every task ends with a plain-language explanation** of what was built, why,
  and the concept behind it.
- **Scope changes go in this file first**, before any code changes.

**Revision 2 (2026-10-28):** the MVP is split into **Core** (safe, usable, pilot
eligible) and **V1 remainder**. The pilot now depends explicitly on the real Silexx
adapter. Added the cross-cutting rules **R-ATOMIC** (draft state + audit in one
transaction) and **R-VERIFY** (what counts as a successful handoff). Statuses were
re-checked against the repository (§7). Task IDs are unchanged; S5.2 moved into Core.

**Revision 3 (2026-12-22, approved by owner):** decided D2 (whisper.cpp), D3a
(PostgreSQL, now), D3b (Render), D4 (Google sign-in limited to the
`dipseacapital.com` Workspace + TOTP; no passwords). D1 is answered (Silexx
`CreateOrder` with route `STAGE`), but **there is no certification access, only
production credentials**, so nothing connects to Silexx: the adapter is built and
tested against a docs-faithful stub and stays locked (new S5.2a). New tasks S1.7
(Postgres port) and S3.8 (UI variants). The working order is §6 "Revision 3 build
sequence".

**Revision 4 (2026-12-22, owner decision):** host on **Oracle Cloud Always Free**
instead of Render, because it is free and voice must work hosted. D3b changes to
"Oracle Always Free (Render kept as paid fallback)"; `render.yaml` and
`docs/deploy-render.md` stay in the repo unchanged in behaviour. New task **S4.7**
(Oracle Always Free deployment). Owner decisions the same day: D12 the local LLM
may run on the firm's own Oracle VM (ADR 001 amended; still never a hosted LLM
API), D13 hostname `orders.dipseacapital.com`, D14 upgrade to Pay-As-You-Go with
a $1 budget alert.

**Revision 5 (2026-12-23, owner decision):** Oracle Always Free A1 VMs were
"Out of capacity" in every availability domain tried, so the same stack goes on
**Google Compute Engine** using the new-account $300 free-trial credit (~90 days),
while Oracle stays the long-term free target (move over when an A1 slot opens).
D3b becomes "GCE on trial credit now; Oracle Always Free when capacity allows;
Render paid fallback". New decision D15. New task **S4.8** (GCE deployment):
reuse `deploy/oracle/` unchanged in behaviour (the scripts are not Oracle-specific
apart from harmless firewall steps); make the whisper image fast on x86-64 (AVX2)
as well as arm64; `DEPLOY_TARGET` set from the env file; owner checklist
`docs/gce-setup-checklist.md`. D12 (model on the firm's own VM) covers GCE too.

---

## 1. Assessment

### Working and worth keeping

| Area | State |
|---|---|
| Monorepo (client / server / shared), TS strict, ESLint | Builds; 62 server unit tests and 4 Playwright e2e tests pass |
| Eval harness | 463 cases, stratified dev/heldout (≥10 per category), Wilson CIs, McNemar `compare.mts`, git SHA + source hash per run. Strongest part of the repo |
| LLM layer (`services/nlp`) | Provider-agnostic (OpenAI-compatible `fetch`), local Ollama, confidence floor, refuses on missing fields. Dev 94.5%, 0/97 hallucinations, ambiguity 14/14 |
| Symbol resolution (`services/symbols`) | Deterministic, ambiguity → candidates → clarify UI. Seed table of 26 tickers |
| Review UI | Draft-only warning, symbol-resolution banner, plain-English sentence, confirm never auto-focused, ambiguity picker |
| Silexx client + stub | Audits before/after each call; stub enables end-to-end runs |
| Error handling / logging | No stack traces in responses; secret headers redacted |

### Gaps that break a safety invariant (must fix before any real use)

1. **The server trusts the client's draft (INV-2, INV-3, INV-9).** `POST /api/draft`
   accepts any well-shaped draft plus a client-made timestamp. Drafts aren't stored
   server-side, so there is no versioned confirmation and no server re-validation.
   A crafted request can hand off an order that was never parsed or reviewed.
2. **Uncertain handoffs are reported as plain failures (INV-7, INV-8).** A network
   error after the request is sent returns `502 "try again"`. There is no timeout
   (`silexxClient.ts` has no abort), no "outcome uncertain" state, no idempotency
   key, and no reconciliation.
3. **Handoff success is never verified (INV-1, INV-7).** Any 2xx response is treated
   as success, and `body.silexxTicketId` is trusted without checking it exists. Nothing
   confirms the ticket in Silexx matches what the trader confirmed, or that it is
   still an unsubmitted draft.
4. **Draft state and audit aren't atomic.** Audit writes are separate `appendFile`
   calls; a crash or write failure between them and the action leaves the log and
   reality out of step.
5. **Web Speech API sends audio to Google (INV-10, INV-11).** Chrome's
   `SpeechRecognition` is a cloud service. It is the only voice path today.
6. **Silexx capability is unverified.** `POST {SILEXX_API_URL}/orders/draft` is an
   invented endpoint. The whole product depends on a "populate draft, don't
   submit" API existing.
7. **Audit log is a plain NDJSON file**: not hash-chained, not verifiable, missing
   most required event types (edits, warnings, clarifications, cancellations,
   settings, versions, exports).
8. **Confirm button is unreachable by keyboard** (`tabIndex={-1}` plus Enter
   blocked in `ReviewPanel.tsx`). This fails the keyboard-only requirement.
   Not auto-focusing it is right; removing it from tab order is not.
9. **Auth is a pasted JWT in localStorage**, with no SSO and no fail-closed
   session handling.

### Incomplete against the V1 scope

- Order model: no `STOP_LIMIT` (stop-limit), time in force, account, open/close, or
  options fields. One draft per utterance only.
- No field editing, no warnings or acknowledgements, no duplicate detection, no
  manual text entry, no history, no settings, no supervisor role.
- Two parse paths, chosen by `ENABLE_NLP`. The regex path is rigid and skips symbol
  resolution. There's no deterministic normalization, fast path, side lexicon, or
  LLM/lexicon disagreement check.
- Eval measures `interpretWithNLP` only, not the request pipeline.
  **`DESIGN_DOC.md` says the dataset contains `multi_order`, `options` and
  `prompt_injection`. It doesn't; those categories don't exist yet.**
- Latency: LLM-path p95 is **3.96 s** against a 1.5 s target. Benchmark hardware
  is undocumented.
- No CI, no OpenTelemetry, no deployment config, no backups.

### Unnecessary or conflicting (remove or rewrite)

- ~~`setup.md`, `DESIGN.md`, `docs/ROADMAP.md`, `docs/PLAN.md`~~: removed in S0.1.
  They recommended hosted LLM/STT, an Iteration 1/2 split, or "speech never leaves
  the machine", all of which conflict with the spec. The right principle is
  **self-hosted on company-controlled infrastructure**.
- `SubmittedOrder` type: the app never receives one, and the name suggests
  submission. Delete it.
- `ENABLE_NLP` flag and the Iteration 1/2 split. Replace with one pipeline where the
  regex parser is the deterministic fast path.
- Out of scope for V1: Prometheus as a separate stack (OTel covers it), k6 load
  testing, streaming STT, spoken TTS readback, automatic model activation. See §3.

---

## 2. Decisions needed (owner: you / the team)

Ordered by how much work they block. Code tasks that depend on them say so.

| ID | Decision | Blocks | Recommendation |
|---|---|---|---|
| **D1** | Does Silexx have an official API/SDK that populates a draft ticket **without submitting**? Does it support idempotency keys, ticket lookup by ID or client key, and reading back ticket fields and status? | S5.2 → **pilot** and release | **Answered 2026-12-22:** `CreateOrder` with route `STAGE` holds the order unrouted; token login (1 h); 200 req/min; no documented idempotency key; order lookup exists. Certification access still missing, so S5.2 stays blocked and S5.2a is built against a stub. Original note: Ask Cboe now; it's the critical path. **If no such API exists, the product changes** (e.g. the app shows a structured ticket the trader keys in by hand). Decide that before Phase 3. The lookup/read-back answer sets how strong R-VERIFY can be |
| **D2** | Speech recognition: self-hosted Whisper, or explicitly approve Web Speech (Google) for a pilot? | S3.6 (Core voice) | **Decided 2026-12-22:** self-hosted whisper.cpp. Until then, Core runs on manual text entry and Web Speech stays dev-only |
| **D3a** | Storage engine | S1.2, S1.4, S1.5 (R-ATOMIC needs transactions) | **Decided 2026-12-22: PostgreSQL** (S1.7) (already proposed; one store for drafts, audit, settings, history). Runs in Docker locally regardless of hosting |
| D3b | Hosting provider | S4.6, S4.7 | **Decided 2026-12-22 (Revision 4):** Oracle Always Free (Render kept as paid fallback). One Ampere A1 VM runs Caddy (HTTPS), the app, Postgres and whisper.cpp in Docker Compose. Was: Render (Docker web service + Render Postgres, managed HTTPS) |
| **D4** | SSO provider (OIDC/SAML) and group → role mapping | S4.1, S4.2 | **Decided 2026-12-22:** Google OIDC (authorization code + PKCE), Workspace `hd` = `dipseacapital.com`, admin allowlist, then TOTP; no password login. Roles: `admin` flag only until S4.2 |
| **D5** | Silexx-required fields: TIF values, account selection, short sale vs. sell, buy-to-cover, options open/close | S1.1 final schema, S5.2 | Model them now as optional typed fields; mark required after D1 |
| **D6** | Transcript retention in audit (store text? hash only? N days?) | S1.5 schema | Store the transcript in the audit record with a separate retention class; never store audio |
| **D7** | Sanity-check thresholds and which settings users may change | S1.3 config values | Ship the mechanism with **no default limits** (spec: don't invent limits); an admin sets values |
| **D8** | Options: how to verify a contract exists (expiry/strike) without a market-data feed | S2.6 (V1) | Without a chain source, only accept fully specified contracts (explicit date + strike + C/P) and warn "contract not verified" |
| D9 | Eval acceptance criteria incl. per-category minimums | S2.8 gate | Start with the spec targets plus ≥90% per category and 0 trap hallucinations; ratchet upward |
| D10 | Audit retention/archival, backup RPO/RTO, eval-audio consent | S4.6, S5.1 | Needed before the pilot, not before Phase 1 code |
| D11 | Is a sandbox pilot enough, or must the pilot use production Silexx (traders manually submitting real orders)? | Pilot scope, S4.6 | Start in the Silexx sandbox / UAT; move to production after a clean sandbox period |
| **D12** | May the local LLM (Ollama `llama3.1:8b`) run on the firm's Oracle VM? ADR 001 says the model runs locally only | S4.7 | **Decided 2026-12-22 (owner): yes.** The model may run on a firm-controlled, self-hosted VM (Oracle Always Free); still never a hosted LLM API (ADR 001 amended). `ollama` is part of the default stack, internal network only, with `ALLOW_INTERNAL_LLM=ollama` set in the compose file. On 2 Ampere cores the model path is much slower than the Mac's 2–4 s; `LLM_TIMEOUT_MS` is raised on the VM and the latency is measured after the first deploy. The rule fast path is unaffected |
| **D13** | Public hostname for the Oracle deploy | S4.7 go-live | **Decided 2026-12-22 (owner):** `orders.dipseacapital.com` (DNS A record → the VM's reserved public IP; the owner gets step-by-step DNS directions in `docs/deploy-oracle.md`) |
| **D15** | Where to host while Oracle has no A1 capacity | S4.8 | **Decided 2026-12-23 (owner):** Google Compute Engine on the $300 free-trial credit: one `e2-standard-4` (4 vCPU, 16 GB, x86-64) Ubuntu 24.04 VM in a US region, 50 GB disk, static IP, same Docker Compose stack as S4.7. The trial does not bill when the credit or 90 days run out (resources stop unless the account is upgraded), so there is no surprise charge. Revisit before the trial ends: move to Oracle Always Free if a slot opened, or keep GCE at ~$100/month (or `e2-highmem-2` ~$65/month) |
| **D14** | Upgrade the Oracle account to Pay-As-You-Go? | S4.7 | **Decided 2026-12-22 (owner): yes**, with a $1 budget alert. Always Free resources stay free on PAYG, and Oracle doesn't reclaim "idle" Always Free VMs on paid accounts |

---

## 3. Scope: Core and V1 remainder

### Core (safe usable release; the pilot gate)

The smallest product a trader can use for real equity orders without breaking any
invariant.

- **Orders:** equity market / limit / stop / stop-limit, one order per utterance.
  An utterance with several orders gets an explicit "one order at a time" refusal
  that names what was heard; nothing is dropped silently. An options order is
  refused as "not supported yet", never part-parsed.
- **Input:** manual text entry, plus voice through approved self-hosted STT (S3.6).
  If D2 isn't resolved, Core ships text-only and voice is the first V1 item.
- **Parsing:** deterministic normalization, side lexicon with a disagreement rule,
  fast path, local LLM with schema-constrained output, prompt-injection checks.
- **Safety:** server-authoritative drafts; versioned per-draft confirmation;
  validation that blocks, or warns and requires acknowledgement; duplicate prompt;
  R-ATOMIC; R-VERIFY; handoff state machine with uncertain/reconcile states;
  handoff kill switch.
- **Silexx:** the **real adapter** (S5.2) against the sandbox. The stub is for
  development and CI only.
- **Trust:** hash-chained audit with `audit:verify`; SSO; per-user scoping
  (trader role only).
- **Ops:** CI with eval gate, per-stage tracing, health checks, staging deploy,
  encrypted backups with one tested restore.
- **UI:** draft card with state badges, inline edit, warnings, handoff status,
  keyboard-only flow, screen-reader announcements.
- **Defaults** are built-in and not user-editable yet. The on-screen sentence is
  the readback.

### V1 remainder (after Core, before calling it V1)

| Feature | Tasks |
|---|---|
| Multi-order utterances, one card per order | S2.5, S3.1 multi-card acceptance |
| Single-leg options | S2.6 (+ D8) |
| Voice corrections to existing drafts | S3.7 |
| Supervisor (read-only) and auditor roles | S4.2 roles part |
| Per-user settings dashboard + 30-day history | S4.3 |
| Audit viewer + CSV/JSON export (Core has DB access + `audit:verify`) | S4.4 |
| Monitoring dashboard beyond basic tracing | S4.5 dashboard part |

**Simplified for V1:**
- Model/rule updates are **manually activated** after a passing eval run
  (automatic activation stays off until D9 is defined; the spec allows this).
- Monitoring = OTel → one dashboard; in-app error banners. No email alerts.
- Voice correction: only "change <field> on <draft>" style, asking which draft
  when it's unclear. No free-form multi-draft voice editing.

**Out (post-V1):** streaming partial transcripts, TTS readback, automatic model
activation and rollback, k6/auto-scaling, investigation console, multi-leg options.
The trader study runs *on* the pilot.

---

## 4. Cross-cutting rules

These apply to every task that touches drafts, audit or Silexx. Acceptance tests
for those tasks must cover them.

### R-ATOMIC: draft state and audit change together or not at all

1. **One transaction per transition.** Every state change (create, edit,
   acknowledge, confirm, cancel, each handoff state change, manual reconciliation)
   runs in one PostgreSQL transaction that (a) locks the draft row
   (`SELECT … FOR UPDATE`), (b) checks the expected `version`/state
   (compare-and-set), (c) updates the draft, (d) appends the audit row(s), and
   (e) commits. Any failure rolls back everything, and the API returns an error
   with the draft unchanged. **If audit can't be written, the action doesn't happen
   (fail closed).**
2. **Serialized chain appends.** Appending to the hash chain takes a lock on a
   single `audit_chain_head` row (or a transaction-scoped advisory lock), so
   concurrent transactions can't fork the chain. `prev_hash` is read under that lock.
3. **No external calls inside a transaction.** LLM, STT and Silexx calls happen
   outside transactions. Parse: call the LLM first, then one transaction creates
   the draft(s) and the interpretation audit rows.
4. **Durable intent before every Silexx call.** Transaction 1 moves `confirmed →
   in_progress`, stores the idempotency key, writes `HANDOFF_ATTEMPT`, and commits.
   Only then is Silexx called. Transaction 2 records the outcome plus its audit row.
   If the process dies between them, the startup sweep moves `in_progress →
   uncertain` (audited) and **never re-sends**.
5. **Concurrency is decided by the database.** Double-click confirm, confirm racing
   an edit, and two tabs starting a handoff all resolve through the version/state
   compare-and-set: exactly one wins, and the others get `409 STALE_VERSION` or
   `409 INVALID_STATE`.
6. **Append-only is enforced by the database**, not by convention: the app's DB role
   has INSERT/SELECT only on the audit table, and a trigger rejects UPDATE/DELETE.
7. **Required tests:** fault injection (audit insert fails → draft unchanged; crash
   after transaction 1 → `uncertain` on restart, no second Silexx call); concurrent
   confirm → exactly one success; concurrent appends → `audit:verify` passes.

### R-VERIFY: what counts as a successful handoff

A handoff is **successful** only when all of these hold:

1. Silexx returned 2xx with a body that passes schema validation and contains a
   ticket ID. A 2xx with a missing or malformed body is **uncertain**, not success.
2. If the API echoes the idempotency key, it matches the one sent.
3. **Read-back** (when D1 confirms lookup): the app fetches the ticket and checks
   that every handed-off field matches the confirmed version (symbol, side, quantity,
   order type, limit/stop prices, TIF, account, and option fields later), **and that
   its status is draft/unsubmitted**.

Outcomes:

| Observation | State | Trader sees |
|---|---|---|
| All checks pass, read-back confirms | `populated_verified` | "Populated in Silexx, fields verified. Not submitted. Review and submit in Silexx." |
| 2xx + ticket ID, but no lookup capability | `populated_unverified` | "Silexx accepted the draft, but the app can't verify it. Check the ticket fields in Silexx before submitting." Never shown as verified |
| Read-back fields differ | `mismatch` | Blocking alert: "Ticket in Silexx does not match your confirmed order. Do not submit it; correct or delete it in Silexx." The app never edits or deletes it |
| Read-back shows submitted / working / routed | `safety_violation` | Critical alert + audit `SAFETY_VIOLATION`; **the handoff kill switch trips automatically** for all users until an admin investigates and resets it |
| Timeout, connection reset after send, 5xx, malformed 2xx | `uncertain` | "Outcome unknown: check Silexx manually." Reconcile via lookup if available |

The **kill switch** (env/admin flag) can only *disable* handoff; nothing can use it
to skip a safeguard. While it's tripped, drafts can still be created and reviewed,
and the UI says why handoff is unavailable.

---

## 5. Tasks

Status: ⬜ not started · 🔄 in progress · ✅ done · ⛔ blocked on a decision.
Tier: **[Core]** or **[V1]**. "After" = hard dependency. Groundwork that already
exists is noted where it helps; it does not change status (see §7).

### Phase 0: Housekeeping (½ day)

**S0.1 ✅ [Core] Single source of truth for guidance.** *Re-scoped 2026-10-28:* the
spec became `DESIGN_DOC.md` (not `CLAUDE.md`); `setup.md`, `DESIGN.md`,
`docs/ROADMAP.md` and `docs/PLAN.md` were deleted instead of patched; PLAN.md's
working rules and baselines moved into this file. ADRs kept.
*Accept:* `DESIGN_DOC.md` + `IMPLEMENTATION_PLAN.md` are the only planning docs at
the root; no doc recommends hosted LLM/STT.

**S0.2 🔄 [Core] CI** (was M1.7). GitHub Actions: lint, `npm run build` (the client
`typecheck` script checks nothing), server Jest, Playwright e2e, plus a Postgres
service container once S1.5 lands.
*Done so far:* `.github/workflows/ci.yml`. The root `build` script now builds
`shared` first: from a clean checkout the old workspace order built `server`
against a `shared/dist` that didn't exist yet, and local runs only passed thanks
to a stale `dist`. Verified on a clean clone: lint, build, 62/62 Jest, 4/4 e2e
pass; a planted client type error fails `build` (exit 2).
*Accept:* workflow green on main; a type error in `client/` fails it.

### Phase 1: Safety core (server-authoritative drafts and handoff)

Can start now against the stub; needs only D3a (Postgres). Order inside the phase:
S1.1 → S1.5 → S1.2 → S1.3/S1.6 → S1.4.

**S1.1 ⬜ [Core] Domain model v2** (`shared/`). After S0.2.
`OrderType` gets `STOP_LIMIT`. `OrderDraft` gets `version`, `contentHash`,
`timeInForce?`, `account?`, `option?: { expiry, strike, right, openClose? }`,
`warnings[]`, `acknowledgedWarnings[]`. Separate `DraftState`
(`draft | awaiting_confirmation | confirmed | cancelled`) and `HandoffState`
(`none | in_progress | populated_verified | populated_unverified | failed_known |
uncertain | mismatch | safety_violation | reconciliation_required`).
Remove `SubmittedOrder`. Parse API returns `{ drafts[], clarifications[], refusals[] }`.
*Accept:* build passes; types make "confirmed without version" and "handoff state
on an unconfirmed draft" unrepresentable where practical.

**S1.5 ⬜ [Core] Hash-chained audit log + transaction layer** (was M5.2/M5.3).
After S1.1, D3a, D6. *Moved ahead of S1.2 because R-ATOMIC needs it.*
Postgres with migrations. A unit-of-work helper (`withTransaction(fn)`) that draft
and audit repositories share. Audit table per R-ATOMIC 2 and 6: each row stores
`prev_hash` and `hash = H(prev_hash || canonical(row))`. `npm run audit:verify`.
Event types: draft created/edited (original + diff), validation warning/error,
clarification asked/answered, acknowledgement, confirm, cancel, handoff
attempt/outcome/read-back/reconcile, kill switch trip/reset, `SAFETY_VIOLATION`,
auth, settings change, component versions, export, LLM/lexicon disagreement.
*Groundwork:* `auditService` interface and the before/after-Silexx tests can be kept.
*Accept:* editing, deleting or reordering any row fails `verify`; UPDATE/DELETE
are rejected by the DB; concurrent appends leave a valid chain (R-ATOMIC 7).

**S1.2 ⬜ [Core] Draft store + lifecycle service.** After S1.5.
Postgres-backed; every transition follows R-ATOMIC. Drafts are created only by
the parse pipeline and scoped to `userId`. `PATCH /api/drafts/:id` takes
`{version, changes}`, bumps `version`, clears confirmation, and re-validates.
`POST /api/drafts/:id/confirm` takes `{version}` and fails if stale, if blocking
errors exist, or if warnings aren't acknowledged. The old `POST /api/draft` is removed.
*Accept:* tests show that (a) a client can't confirm or hand off a draft the server
didn't create; (b) any edit after confirm requires re-confirm; (c) user A gets 404
on user B's draft; (d) a failed audit insert leaves the draft unchanged;
(e) concurrent confirm + edit → exactly one wins.

**S1.7 ✅ [Core, added Revision 3] PostgreSQL port.** After S1.5, S1.2. Replace the
JSON-snapshot store with Postgres (Docker locally, Render Postgres hosted):
versioned migrations; drafts, audit, users, backup codes and sessions in tables;
every transition and its audit row in one transaction (R-ATOMIC); the app's DB role
may only INSERT/SELECT on the audit table; `audit:verify` reads Postgres.
*Accept:* the whole server suite runs against Postgres; a forced failure mid-
transaction leaves neither the state change nor the audit row; an UPDATE or DELETE
on the audit table by the app role is refused.
*As built:* append-only is enforced by database triggers (UPDATE/DELETE/TRUNCATE
raise), because Render gives one owner role; a role split is a pilot hardening
item. Transactions are serialized by one transaction-scoped advisory lock, so
several instances and the admin CLI can write safely. Sessions are stored as
SHA-256 of the id. The in-memory store remains for unit tests and is refused
when `NODE_ENV=production`.

**S1.3 ⬜ [Core] Validation service.** After S1.1.
Required fields per order type and asset class. Blocking errors vs. warnings.
Configurable sanity checks (max qty, max notional, price distance from a reference)
that are **inactive unless configured** (D7). Stale or missing reference data is
disclosed as a warning, never treated as a pass. Never auto-modifies a draft.
In Core, `assetClass: OPTION` is a blocking "not supported yet" error.
*Accept:* unit tests per rule; stop-limit without both prices is blocked; an
unconfigured check produces no warning and no false "checked" label.

**S1.6 ⬜ [Core] Duplicate detection.** After S1.2.
Same user, same economic fields, within a configurable window (open or recently
confirmed) → `possible_duplicate` warning that needs explicit acknowledgement.
*Accept:* repeating an order surfaces the prompt; nothing is dropped silently.

**S1.4 ⬜ [Core] Handoff state machine + Silexx adapter interface.** After S1.2.
```
SilexxAdapter {
  capabilities: { idempotency: boolean; lookup: boolean; readBack: boolean }
  populate(draft, idempotencyKey): Promise<PopulateResult>
  lookup?(idempotencyKey | ticketId): Promise<TicketSnapshot | 'absent'>
}
```
Idempotency key = `draftId:version:contentHash`. Hard timeout. Intent-then-call
per R-ATOMIC 4. Outcomes are classified per R-VERIFY: definite rejection before
acceptance → `failed_known`; everything ambiguous → `uncertain`. Retry only when
`idempotency` is supported, otherwise only after a lookup confirms `absent`.
Startup sweep: `in_progress` → `uncertain`. Kill switch checked before transaction 1.
Extend the stub with switchable modes: ok, ok-without-lookup, reject,
timeout-after-accept, 5xx, 2xx-malformed, 2xx-missing-ticket-ID,
read-back-mismatch, read-back-submitted.
*Groundwork:* `silexxClient.ts` audit-before/after pattern and `silexx-stub.mjs`.
*Accept:* one test per stub mode asserting the R-VERIFY state; no path reports
`uncertain`, `populated_unverified` or `mismatch` as verified success;
`read-back-submitted` trips the kill switch; no automatic retry without
idempotency or a confirmed `absent`; a known failure on an unchanged draft keeps
its confirmation, an uncertain outcome doesn't; crash after transaction 1 → no
second call.

### Phase 2: Parsing pipeline (needs the eval first)

**S2.1 🔄 [Core] Eval covers the real pipeline + missing categories.** After S1.1.
The runner calls the same `parseUtterance()` entry point the route uses. The source
hash covers all pipeline files. Add harness unit tests (was M1.6). Write
**before** the features: `prompt_injection`, `stop_limit`, `tif_account`,
`llm_lexicon_conflict`, `multi_order`, `options` (≥10 heldout each). In Core, the
expected result for `multi_order`/`options` is the refusal; the V1 tasks switch it
to the full expectation.
*Groundwork:* M1.1–M1.5 (harness, CIs, compare, stratified split) are done.
*Accept:* new baseline recorded with the new categories; `DESIGN_DOC.md`'s dataset
claim is now true; benchmark hardware documented in `server/eval/README.md`.
*Status 2026-12-23:* done as far as S2.2–S2.4 needed it: the runner calls
`parseUtterance()`; `pipelineSourceHash` covers `services/{nlp,normalize,parser,symbols}`;
`prompt_injection`, `multi_order`, `options` added (`cases/core_scope.jsonl`, 10 dev +
10 heldout each); new baseline recorded (§9); hardware documented. **Open:** categories
`stop_limit`, `llm_lexicon_conflict` (`tif_account` added by S2.9); harness unit tests (M1.6); the
`DESIGN_DOC.md` dataset claim (now 523 cases) is outside this task's edit scope.

**S2.2 ✅ [Core] Deterministic normalization.** After S2.1.
Spoken numbers and price idioms ("one ninety five fifty", "and a quarter"),
spelled tickers ("A A P L"), filler removal, corrections ("no wait", "make that")
that change only the corrected field.
*Accept:* unit tests per idiom; `correction` ≥ 90%, `filler` ≥ 95% on dev; no
significant regression elsewhere (`compare.mts`).
*Status 2026-12-23:* `tests/normalize.test.ts` (43 cases, one per idiom). Dev after
S2.2 alone: `correction` 100% (17/17), `filler` **92.3% (12/13), target missed at
this step** (the model returned no side for "unload"); `filler` reaches 100% once the
lexicon decides the side (S2.3) and stays 100% at S2.4. No category regressed
significantly (lowest per-category p = 1.0). See §9.

**S2.3 ✅ [Core] Side lexicon + disagreement rule.** After S2.2.
Code decides the side from a verb lexicon. If the LLM's side disagrees, return a
clarification and audit the conflict (never pick one).
*Accept:* `side_lexicon` ≥ 95% dev; trap hallucinations stay 0.
*Status 2026-12-23:* `side_lexicon` 76% → 100% (25/25, p = 0.031); traps 0/97.
Disagreement → `LOW_CONFIDENCE` clarification on `side`, audited as `SIDE_CONFLICT`
with both sides (tested in `pipeline.test.ts` and over HTTP in `parseRoute.test.ts`).
Position-dependent verbs (exit, liquidate, trim) are left out so the side is asked.

**S2.4 ✅ [Core] Unified pipeline + fast path + schema-constrained LLM.** After S2.3.
normalize → deterministic parse → (fully resolved? skip LLM) → LLM with
`response_format: json_schema` → resolve symbols → validate → drafts. Delete
`ENABLE_NLP`. LLM unreachable → clear "parsing service unavailable" error; drafts
are kept; no fallback to another provider. Spoken text is order data only: the LLM
output is checked field by field against the normalized transcript (e.g. a quantity
must appear in the utterance). Several orders in one utterance → the Core refusal.
*Accept:* fast-path hit rate and per-path p50/p95 reported; 0 malformed-output
failures on a full dev run; `prompt_injection` 100%; `multi_order` and `options`
refused 100%.
*Status 2026-12-23:* fast path 100% of dev (319/319) and heldout (204/204), rule path
p50/p95 < 1 ms; LLM path measured with `--force-llm` (287 model calls on dev): p50
2.86 s / p95 4.07 s, **0 malformed outputs**; `prompt_injection` 10/10, `multi_order`
10/10, `options` 10/10 (dev and heldout). `ENABLE_NLP` and the regex parser deleted;
unreachable model → 503 `PARSER_UNAVAILABLE`, no fallback, fast path keeps working.
Caveats: the dataset is templated, so real speech will reach the LLM far more often
than 0%; heldout found one gap (a bare trailing price, "…shares of Netflix, 286", is
refused as multi-order: safe, but a false reject), left unfixed because it was found
on heldout. `docs/adr/001` still mentions `ENABLE_NLP` (outside this task's scope).

**S2.7 ⬜ [Core] Latency + model choice → ADR 003** (was M2.8/M2.9). After S2.4.
Shrink the prompt; compare 2–3 local models and quantizations on accuracy and p95.
*Accept:* ADR committed; LLM-path p95 < 1.5 s on the documented hardware, or the
shortfall recorded with a go/no-go decision for the pilot.

**S2.8 ⬜ [Core] Eval gate in CI + activation record.** After S0.2, S2.4, D9.
`--min-accuracy`, per-category minimums, `--max-hallucinations`; thresholds in
`eval/ci-thresholds.json` (ratchet). Activating a model, prompt or rule set
records versions plus the eval result in the audit log; the previous version is
kept for manual rollback.
*Accept:* a PR with a deliberately broken prompt fails CI.

**S2.9 ✅ [Core] Time-in-force phrases from real speech (added 2026-12-22).** After
S2.4, S3.6. Found with real whisper.cpp transcripts: "Buy 50 Amazon Limit 187.25 Good
for the Day." was refused ("good for" matched the unsupported-instruction rule), and
"Sell 500 TSLA limit 245, day." went to the LLM (~2 s) because "day" was an unexplained
word. DAY phrasings ("good for the day", "good for day", "good for today", "for the
day", "day order", a bare "day") are read deterministically as time in force DAY, on
the fast path, and carried onto the draft (`timeInForce: 'DAY'`). Anything a draft
can't hold stays refused with the existing audited `UNSUPPORTED_INSTRUCTION` refusal
(GTC / good till cancelled / good till date / good through, IOC, FOK, accounts): the
Silexx mapping only confirms `TIF_DAY`. Adds the eval category `tif_account` (one of
S2.1's open categories), with whisper-style capitalization and punctuation variants
and refusal (negative) cases. Out of scope: the bare trailing price ("…shares of
Netflix, 286"), which was found on heldout (S2.4).
*Accept:* `tif_account` ≥ 95% dev; DAY phrasings decided on the rule path; no
per-category regression (`compare.mts`, McNemar p < 0.05); trap hallucinations 0;
fast-path share not lower; unit tests for the phrases and the refusals.
*Status 2026-12-22:* dev (347 cases, same cases before and after) 330 → 347 (17 fixed /
0 broke, McNemar p = 1.5e-5); `tif_account` 37.0% → 100% (27/27, p = 1.5e-5); every
other category unchanged (p = 1.0); traps 0/97; fast path 96.5% → 100%. Before, all
17 DAY cases failed: 6 refused ("good for"), 9 went to the LLM (2–10 s) and drafted
without the DAY that was said, 2 timed out on the LLM. Heldout (once): 99.1% (214/216),
`tif_account` 12/12; vs the S2.4 heldout run (204 shared) 0 fixed / 0 broke; the two
misses are still the bare trailing price. Also now refused: GTD, "good through", "until
cancelled" (previously only reached the LLM). A pleasantry like "have a good day" goes
to the LLM and is read as DAY, which is harmless because an unset TIF is sent as DAY.
**Not fixed:** the bare trailing price ("…shares of Netflix, 286"): reading an unsignalled
integer as a limit price invents the order type from position alone (it could as well be
a second quantity or a garbled correction), and the only evidence is heldout, so tuning
on it would spoil that split. Needs dev cases from real speech first.

**S2.5 ⬜ [V1] Multi-order.** After S2.4. Segment the utterance into orders; each
order becomes an independent draft or clarification; one failure doesn't block
the others. *Accept:* `multi_order` ≥ 90% dev with full expectations.

**S2.6 ⬜ [V1] Single-leg options.** After S2.4, D8. Parse underlying / expiry /
strike / C/P / open-close / contracts; build the OCC symbol; resolve expiry dates
deterministically; refuse or clarify when more than one contract is plausible;
extend R-VERIFY read-back to option fields.
*Accept:* `options` ≥ 90% dev; unit tests for OCC symbols and expiry resolution.

### Phase 3: Trader UI

**S3.1 ⬜ [Core] Draft cards.** After S1.2, S2.4.
Card per draft with its own state badge (Clarification required / Draft ready /
Awaiting confirmation / Confirmed / Handoff in progress / Populated, verified /
Populated, unverified: check Silexx / Mismatch: do not submit / Outcome uncertain:
check Silexx / Handoff disabled). Confirm and cancel act per card.
*Groundwork:* `ReviewPanel` (warning banner, symbol banner, order sentence).
*Accept (Core):* each badge renders from its state. *Accept (V1, after S2.5):*
Playwright confirms one of two drafts and the other stays untouched.

**S3.2 ⬜ [Core] Editable fields + warnings.** After S3.1, S1.3, S1.6.
Inline edit (calls PATCH with `version`; confirmation visibly resets). Required,
warning and blocking states are visually distinct. Warning acknowledgement
checkboxes gate Confirm. Duplicate prompt. A `409 STALE_VERSION` reloads the card
and explains why.
*Accept:* e2e: edit after confirm → card returns to Awaiting confirmation.

**S3.3 ⬜ [Core] Manual text entry.** After S2.4. Text box → same `/api/parse`; same cards.
*Accept:* e2e drafts an order with no microphone.

**S3.4 ⬜ [Core] Handoff status UX.** After S1.4, S3.1. Copy per the R-VERIFY table.
`uncertain` / `populated_unverified` → "Mark as checked in Silexx: present and
correct / absent / wrong" (audited; "absent" allows a new handoff only through
S1.4's rules). No blind retry button. Every screen says "not submitted / not executed".
*Accept:* e2e against each stub mode shows the correct state and copy.

**S3.5 ⬜ [Core] Accessibility pass.** After S3.2.
Put Confirm back in the tab order (still never auto-focused, Enter in text fields
never confirms); `aria-live` announcements for new cards, warnings and handoff
outcomes; axe check in e2e.
*Accept:* a keyboard-only Playwright test completes parse → edit → acknowledge →
confirm; axe reports no serious issues.

**S3.6 ✅ [Core, conditional on D2] Self-hosted STT.** After D2. whisper.cpp service;
client MediaRecorder → `POST /api/transcribe`; audio is processed in memory and
never written to disk; Web Speech removed or dev-flag only. STT down → error +
text entry stays usable. If D2 slips, Core ships text-only and this becomes the
first V1 item.
*Accept:* e2e with a fixture clip; a test asserts no audio file is persisted.
*Done 2026-12-22 (local only):* browser records with MediaRecorder and converts to
16 kHz mono WAV in memory; `POST /api/transcribe` forwards the bytes to
`whisper-server` at `WHISPER_URL` (loopback/private hosts only, 1 MiB cap, one
attempt + timeout, rate limited, session + origin checked); `TRANSCRIPTION` audit
row has metadata and a transcript hash only. Web Speech only with
`VITE_STT=webspeech`. Owner setup in `docs/voice-whisper.md`. Not on Render yet
(needs a private whisper service; open question there).

**S3.8 ✅ [Core, added Revision 3] UI variants.** After S3.1. Three designs on the
same API, switchable with `?ui=a|b|c`: A dense dark trading terminal, B clean
cards, C voice-first split screen (transcript left, ticket right). Each keeps the
safety UI (draft-only warning, readback sentence, explicit confirm never
auto-focused, R-VERIFY state copy, session-ended notice). The owner picks one; the
other two are deleted.
*Accept:* the full Playwright suite passes against each variant; screenshots of all
three for the choice; after the choice only one remains.
*Status 2026-12-23:* owner chose C's structure (voice-first split screen,
utterance↔ticket `#n` linking) in B's visual style (light, calm cards, indigo
accent, 4-step stepper). Built as `client/src/ui/final/`; A, B, C, classic and
the switcher are deleted; sign-in and admin restyled to match. Comparison
screenshots kept in `docs/ui-variants/{a,b,c}`, final in `docs/ui-variants/final/`
(see §9).
*Follow-up (owner, 2026-12-22, deferred to end of build):* ticket UI bugs: ticket
cards are too big, and cards don't fit/overlap correctly when several are open.
Fix at the end; no design changes.
*Follow-up fixed 2026-12-22:* layout only, same design. A ticket with two warnings
was 720 px tall at 1280×720 (880 px at 1024×768) in a 602 px ticket pane, so its
Confirm was off-screen and several tickets never fit together; a clarification
appeared above a long list, scrolled out of sight. Card compacted (readback
sentence, padding, stepper, denser facts grid, warnings, edit form): the same
ticket is now 486 px. Notices scroll into view; stacked below `lg` the history
scrolls in its own box. Playwright layout test at 1280×720 and 800×900 (no
overlapping cards, no sideways scroll, newest Confirm fully visible). Before/after
in `docs/ui-variants/final/fixes/`.

**S3.7 ⬜ [V1] Voice corrections to existing drafts.** After S3.1, S2.4.
"Make that 200" applies to the only open draft or asks which; never edits several.
*Accept:* e2e for one draft and for the ambiguous two-draft case.

### Phase 4: Identity, settings, operations

**S4.1 🔄 [Core] SSO.** After D4. OIDC login, server session cookie, fail closed.
When a session expires, drafts are kept and confirm/handoff are disabled until re-login.
*Groundwork:* JWT middleware gives per-request `userId`; replaced, not extended.
*Interim (added 2026-12-22, superseded the same day by Revision 3):* password +
TOTP bridge. Its TOTP, session, rate-limit, Origin-check, security-header and
audit layers are kept; the password step is removed.
*Revision 3 scope (D4 decided):* **Sign in with Google, then TOTP; no passwords.**
- Google OIDC authorization-code flow with PKCE, `state` and `nonce`, using
  `openid-client`. The ID token must have `email_verified`, `hd` =
  `dipseacapital.com` and an email ending in `@dipseacapital.com`; the Google
  Cloud project is created inside the Workspace with an **Internal** consent screen.
- **Allowlist:** a Google identity gets in only if an admin added that email first.
  Otherwise refused and audited (`AUTH_DOMAIN_REJECTED`, `AUTH_NOT_ALLOWLISTED`).
- **TOTP is always required** after Google; QR enrollment on first sign-in, issuer
  "Voice Order Entry"; 10 single-use backup codes (stored hashed) shown once at
  enrollment; lockout counts wrong codes.
- **Admin page:** add users (Google email + admin flag), reset TOTP, unlock,
  disable. Kill-switch and user-management actions require a fresh TOTP code
  (step-up).
- **Bootstrap:** `npm run user -- add <email> --admin` from the server shell (local
  or Render shell). No self-sign-up.
- Sessions server-side in Postgres (S1.7), opaque httpOnly SameSite cookie, idle +
  absolute timeout, rotated after MFA. Tests and e2e use a mock OIDC provider; no
  sign-in bypass exists in any deployed build. No tokens or secrets are logged.
*Status 2026-12-23:* built and tested against a mock OIDC provider (see §9).
Open: first sign-in against real Google, which needs the owner's OAuth client
(`GOOGLE_CLIENT_ID/SECRET`); then ✅.
*Accept:* no session → 401 everywhere except health and the auth endpoints; a
non-`dipseacapital.com` or non-allowlisted Google identity is refused; a Google
login without TOTP gets no session; a backup code works once; step-up is enforced
on admin actions; expiry mid-review blocks confirm, and drafts survive re-login.

**S4.2 ⬜ [Core: scoping · V1: roles] Roles + scoping.** After S4.1.
Core: every draft, history and audit query is scoped to the session user.
V1: supervisor (read-only on assigned traders) and auditor (export) roles.
*Accept (Core):* cross-user access → 404. *Accept (V1):* supervisor can read but
can't create, edit or confirm.

**S4.5 ⬜ [Core: tracing · V1: dashboard] Observability.** After S2.4, S1.4.
Core: OTel spans per stage (transcribe, normalize, deterministic, LLM, resolve,
validate, handoff, read-back); health for LLM/STT/Silexx/DB; counters for handoff
outcomes by R-VERIFY state and kill switch trips. V1: one dashboard with fast-path
rate and refusals by reason. Telemetry carries no transcripts or order details.
*Accept:* a slow request can be traced to its stage; a log/attribute scan finds no
transcript text.

**S4.6 ⬜ [Core] Deployment, backups, recovery.** After D3b, D10. Container images,
staging + pilot environment with a private URL, secrets from a secret store,
documented rollback. Encrypted automated backups plus one tested restore; after a
restore, the startup sweep moves in-progress handoffs to `uncertain` and nothing is
re-sent; `audit:verify` passes on the restored DB.
*Accept:* fresh staging deploy from CI; restore drill documented with times.
*Revision 3 (D3b = Render):* Docker image + `render.yaml` blueprint (web service +
Render Postgres), managed HTTPS on `onrender.com`, secrets only in the Render
dashboard, migrations on deploy, health check, `COOKIE_SECURE`/HSTS/`ALLOWED_ORIGINS`
set to the Render URL, `SILEXX_MODE=off` with no Silexx credentials on Render.
Local HTTPS via mkcert so dev matches hosted. Backups/restore drill stay in scope
for the pilot, not this sprint.
*Status 2026-12-22 (Revision 3 part built):* `Dockerfile` (multi-stage, Node 22
slim, non-root, one origin: Express serves the built client with a page CSP and
SPA fallback), `.dockerignore`, `render.yaml` (Docker web service + Render
Postgres 16, private network only, deploy after CI checks pass, health check
`/api/health`, Google secrets `sync: false`, `SILEXX_MODE=off`, `ENABLE_NLP=false`),
`server/src/deploy/` (PUBLIC_URL/ALLOWED_ORIGINS from `RENDER_EXTERNAL_URL`,
`TRUST_PROXY=1` parsed as a hop count, refuses to start in production without
DATABASE_URL / https PUBLIC_URL, or on Render with any Silexx setting or NLP on),
SIGTERM/SIGINT drain with a 20 s cap, opt-in mkcert HTTPS in Vite, CI `docker`
job (build + smoke run), `docs/deploy-render.md`. Open: the owner creates the
Blueprint and does the first hosted sign-in; check after first deploy that logged
client IPs are real (one proxy hop assumed). Backups/restore drill, staging and
D10 remain for the pilot.

**S4.8 🔄 [Core, added Revision 5] GCE deployment (trial credit).** After S4.7,
D15. Same stack and scripts as S4.7 on an x86-64 GCE VM. Changes: whisper image
builds with AVX2/FMA/F16C on x86-64 (arm64 unchanged); compose takes
`DEPLOY_TARGET` from the env file (`gce`); owner checklist
`docs/gce-setup-checklist.md` (account + $300 credit, VM, firewall, static IP,
SSH key whose username is `ubuntu`, DNS at IONOS, then the S4.7 part-2 steps).
*Accept:* CI builds the whisper image on x86-64; `https://orders.dipseacapital.com`
serves the app with a valid certificate; Google sign-in + authenticator work;
a spoken order drafts; `llm-latency.sh` numbers recorded in §9.

**S4.7 🔄 [Core, added Revision 4] Oracle Always Free deployment.** After S4.6,
D3b. One Ubuntu 24.04 ARM64 (Ampere A1) VM, sized for 2 OCPU / 12 GB (the free
allowance may be smaller than the old 4/24). `deploy/oracle/docker-compose.yml`:
Caddy (the only service with published ports; Let's Encrypt HTTPS, HSTS, request
size limit, access logs without query strings), the app from the repo
`Dockerfile` (native arm64), Postgres 16 (named volume, internal network),
whisper.cpp `whisper-server` built from a pinned upstream tag (CPU-only, non-root,
model mounted read-only, internal only), and Ollama `llama3.1:8b` (D12 approved:
default stack, internal only, `ALLOW_INTERNAL_LLM=ollama`). Healthchecks, memory limits, log rotation,
secrets only in `/opt/voe/.env` on the VM. The production safety checks apply to
any hosted target (`DEPLOY_TARGET=oracle`), not just Render: no Silexx setting,
`SILEXX_MODE=off`, `LLM_BASE_URL` unset/loopback or (only with
`ALLOW_INTERNAL_LLM=ollama`) exactly the internal `ollama` service. VM scripts
(`bootstrap.sh`, `deploy.sh`, `rollback.sh`, `backup.sh` + systemd timer,
`restore.sh`, `fetch-model.sh`), CI validation of the compose file + shellcheck,
and `docs/deploy-oracle.md` for the owner. Voice works hosted: audio goes from the
browser to the firm's own VM over HTTPS and is never stored (INV-11). Nothing
connects to Silexx.
*Accept:* the full production stack runs locally on arm64 (Caddy `tls internal`):
all services healthy, client + `/api/health` (HSTS) + `/api/auth/session` 401
through Caddy, a real transcription through the internal whisper service, only
Caddy's ports published, `backup.sh` → `restore.sh` into a fresh database with
`audit:verify` ok; build, lint, jest (memory + Postgres) and Playwright green.
Open owner steps: Oracle account + VM, DNS A record for `orders.dipseacapital.com`,
Google redirect URI, first admin, model downloads on the VM, LLM latency check.
*Status 2026-12-22 (built, local Accept met; go-live pending the owner):*
`deploy/oracle/` (compose, Caddyfile, whisper Dockerfile at whisper.cpp v1.9.6,
ollama 0.40.25, scripts, systemd timer, local-test override), hosted checks via
`DEPLOY_TARGET` in `productionConfig.ts`, CI job `oracle`, `docs/deploy-oracle.md`,
ADR 001 amendment. Not verifiable from here: Let's Encrypt issuance, Oracle's
iptables/security-list behaviour, A1 capacity, model-path latency on 2 Ampere
cores, and the Ollama model pull (not downloaded locally by rule). Each has a
check in `docs/deploy-oracle.md` (§7, §10).

**S4.3 ⬜ [V1] Settings + history.** After S1.2, S4.1. Per-user defaults seeded from
built-ins (seeding never overwrites saved values). Drafts snapshot the settings
used at creation. Changes are audited in the same transaction (R-ATOMIC). 30-day
recent-history view (separate from audit).
*Accept:* tests for seeding, snapshotting, and that safety rules can't be disabled.

**S4.4 ⬜ [V1] Audit viewer + export.** After S1.5, S4.2. Basic list + filter; CSV/JSON
export with permission check; the export itself is audited; secrets excluded.
*Accept:* unauthorized export → 403; authorized export creates an audit row.

### Phase 5: Silexx integration and release readiness

**S5.2 ⬜ ⛔ D1 [Core, pilot-blocking] Real Silexx adapter.** After S1.4, D1, D5.
Implement `SilexxAdapter` against the sandbox. Set capability flags from tested
behaviour, not documentation. Implement read-back if the API allows it.
*Accept:* the S3.4 e2e suite passes against the sandbox; for a confirmed ticket,
read-back (or a manual check, if there's no lookup) shows it **populated with
matching fields and not submitted**; a forced timeout produces `uncertain` and
reconciles correctly.

**S5.2a 🔄 [Core, added Revision 3] Silexx adapter, built but locked.** After S1.4.
There is no certification access, so nothing in this task connects to Silexx.
- Credentials `SILEXX_USERNAME`, `SILEXX_PASSWORD`, `SILEXX_ACCOUNT_ID`,
  `SILEXX_HOST` are empty placeholders; never logged, sent to the client, or
  audited; missing → the adapter refuses to enable.
- `SILEXX_MODE` = `off` (default) | `dry_run` (build and show the exact request,
  send nothing) | `stub` | `live`. `live` additionally needs an explicit unlock
  setting and is not enabled by this task; production hosts are refused unless
  unlocked.
- Docs-shaped stub: login → 1 h token, `CreateOrder`, order lookup, error
  responses, 200 req/min limit, timeout and expired-token modes.
- Mapping OrderDraft ↔ `CreateOrder` (`SIDE_*`, `ORD_TYPE_*`, `TIF_*`, `price`,
  aux price, `account_id`) and responses → R-VERIFY states.
- Last-line guards: route is always `STAGE`; `MANUAL` and `parent_ord_id` are
  never sent; kill switch honoured. Single shared token with proactive refresh.
- No idempotency key exists: never auto-retry; after a timeout, look the order up;
  if still unknown → `uncertain`.
*Accept:* contract tests check every request against the documented field names
and enums; guard tests (route ≠ STAGE, MANUAL, `parent_ord_id`, production host,
missing credentials) all refuse; the S3.4 e2e passes against the stub; `dry_run`
shows the request on the card and sends nothing.
*Status 2026-12-23 (merged with S1.7):* the send-time attempt record (pre-send
order IDs, returned ticket ID) is now saved in the store (migration
`002_handoff_attempts`) before CreateOrder; if it can't be saved, nothing is sent.
*Status 2026-12-22:* built and tested (see §9). Open: the Playwright suite mocks
the API, so "S3.4 e2e against the stub" is covered by jest integration tests
through the handoff service, not by a browser run against a live server + stub
(moved to the S4.6 Render work, once Google sign-in exists to drive a real
backend in the browser); every ASSUMPTION in `silexx/contract.ts` needs
certification (S5.2) before `live` is unlocked.

**S5.1 ⬜ [Core if S3.6 ships] Audio eval** (was M4.1/M4.3/M4.5). After S3.6, D10
consent policy. ≥100 clips, ≥3 speakers, noise subset; WER and audio-to-draft vs.
transcript-to-draft. *Accept:* WER < 8%, gap ≤ 5 pts, speak-to-draft p95 < 3 s,
or the shortfall recorded with a go/no-go decision for voice in the pilot.

**S5.3 ⬜ [Core] Threat model + safety review** (was M5.1). STRIDE incl. speech
prompt injection, replayed confirms, session theft, audit tampering, Silexx
response spoofing; map each threat to the test that covers it. Walk through
INV-1…12, R-ATOMIC and R-VERIFY and link each to evidence.
*Accept:* `docs/threat-model.md` + `docs/invariants-evidence.md` committed.

**S5.4 ⬜ [Core → pilot; repeated for V1] Staging sign-off → pilot / production.**
Heldout eval at release versions, security checks, Silexx behaviour against the
sandbox, kill-switch drill, rollback rehearsal; approval recorded.

---

## 6. Order, critical path and the pilot

```
S0.1 → S0.2 → S1.1 ─┬─ S1.5 → S1.2 ─┬─ S1.4 ──────────────┐
                    │               ├─ S1.6               │
                    ├─ S1.3 ────────┘                     ├─ S3.1 → S3.2 → S3.5
                    └─ S2.1 → S2.2 → S2.3 → S2.4 ─────────┤        S3.3, S3.4
                                         └─ S2.7, S2.8    │
D1 ─────────────────────────────────────────── S5.2 ──────┤  (pilot-blocking)
D4 → S4.1 → S4.2(scoping) ; D3b → S4.6 ; D2 → S3.6 → S5.1 ┴→ S5.3 → S5.4 = PILOT
V1 after pilot: S2.5 → S3.1(multi) ; S2.6 ; S3.7 ; S4.2(roles) → S4.4 ; S4.3 ; S4.5(dashboard)
```

### Revision 3 build sequence (approved 2026-12-22)

Worked in this order; estimates are rough. Phases 0–5 are the 24-hour target
(≈24–32 h); 6–7 likely land after it.

| # | Work | Tasks | Est. |
|---|---|---|---|
| 0 | Commit interim auth, merge branches into `main` | S4.1 interim, S0.2 | ~1 h |
| 1 | PostgreSQL port | S1.7 | 4–6 h |
| 2 | Google sign-in + TOTP, no passwords | S4.1 | 5–7 h |
| 3 | Render + HTTPS | S4.6 (Rev 3 part) | 3–4 h |
| 4 | Silexx adapter, built but locked | S5.2a | 6–8 h |
| 5 | UI variants A/B/C, owner picks one | S3.8 | 5–6 h |
| 6 | Parsing quality + "did you mean" symbols | S2.2–S2.4 | 4–5 h |
| 7 | Self-hosted voice | S3.6 | ~4 h |
| 8 | Optional: status report + demo recording | — | — |

Owner actions: Docker Desktop (phase 1); Google Cloud project inside the
Workspace + OAuth client (phase 2); Render account linked to the repo (phase 3).
Standing constraints: nothing connects to Silexx; never production Silexx hosts;
no audio stored (INV-11); never submit (INV-1).

**The pilot depends on the real Silexx adapter.** The pilot gate is **all Core tasks,
including S5.2**. The stub can't show that a ticket actually lands as an unsubmitted
draft with the right fields, which is the product's core claim and the basis of
R-VERIFY. Consequences:

- **D1 is the critical path.** Send the question to Cboe now. Phases 0–4 proceed
  against the stub in parallel, but no trader uses the system until S5.2 passes.
- **If D1 is slow:** an internal **dry run** on the stub (staff only, no Silexx,
  clearly labelled) can test the UI and parsing. It is not the pilot and doesn't
  count as Silexx validation.
- **If D1 = no lookup/read-back:** the pilot can still run, but every success is
  `populated_unverified` and traders are told to verify in Silexx. Record that as
  an accepted risk in S5.3.
- **If D1 = no draft-without-submit API:** stop and re-scope (see D1) before Phase 3.
- **Pilot environment** follows D11: sandbox first. The trader study (spec
  §"Trader validation study") runs during the pilot.

**Two tracks in parallel:** the safety core (S1.x) and parsing (S2.x) touch
different code and share only S1.1.

---

## 7. Status verification (2026-10-28, HEAD `dba25da`)

Checked against the repository. Every task except S0.1 stays ⬜ because none of
their acceptance criteria are met:

| Check | Result | Tasks affected |
|---|---|---|
| Planning docs | `DESIGN_DOC.md` + `IMPLEMENTATION_PLAN.md` at root; obsolete docs deleted | S0.1 ✅ |
| `.github/workflows/` | Absent (added 2026-10-30, not yet run on GitHub) | S0.2 🔄 |
| `npm test` (server) | 62/62 pass: regex parser, NLP (mocked), symbols, audit, Silexx client | Groundwork only |
| `npx playwright test` | 4/4 pass with mocked API (happy, parse error, gate, cancel) | Groundwork only |
| `STOP_LIMIT`, `version` in `shared/types/order.ts` | Absent; `SubmittedOrder` still present | S1.1 ⬜ |
| Server-side draft store, confirm endpoint | Absent; `POST /api/draft` accepts the client's draft | S1.2 ⬜ |
| Audit chain / Postgres / transactions | NDJSON `appendFile`, no hash, no transactions | S1.5 ⬜ |
| Silexx timeout, idempotency, read-back | None (`silexxClient.ts` has no abort; any 2xx = success) | S1.4 ⬜, S5.2 ⬜ |
| Eval categories `prompt_injection` / `multi_order` / `options` | Not in `server/eval/types.ts`; the eval calls `interpretWithNLP` directly | S2.1 ⬜ |
| `ENABLE_NLP` | Still selects between two parse paths (`routes/parse.ts:75`) | S2.4 ⬜ |
| Confirm button `tabIndex={-1}` | Still present (`ReviewPanel.tsx:276`) | S3.5 ⬜ |
| Manual text entry, `/api/transcribe`, SSO, OTel, deploy config | Absent | S3.3, S3.6, S4.1, S4.5, S4.6 ⬜ |

Done before this plan and not repeated here: M1.1–M1.5 (commits `42adc55`,
`963567e`, `6c71dd7`, `95cef12`, `dba25da`; see §9). The old step tables are in
`git show dba25da:docs/PLAN.md`.

---

## 8. Technical risks

| Risk | Impact | Mitigation |
|---|---|---|
| No Silexx draft-without-submit API (D1) | Core value gone | Resolve first; the adapter interface keeps the rest of the work valid either way |
| No Silexx lookup/read-back | Success can't be verified; uncertain outcomes can't be reconciled | `populated_unverified` state with explicit trader check; accepted-risk entry in S5.3 |
| Integration submits instead of drafting (misread API) | INV-1 breach | R-VERIFY status check, automatic kill switch, sandbox-only until S5.4 |
| Partial writes / crash mid-handoff | Audit and reality diverge; duplicate tickets | R-ATOMIC: one transaction per transition, durable intent, startup sweep to `uncertain` |
| LLM p95 3.96 s vs 1.5 s target | Voice slower than typing | Fast path (S2.4) takes the LLM off most traffic; S2.7 model/prompt work; document hardware |
| Shared self-hosted LLM/STT under concurrent traders | Latency spikes, cross-user mixups | Per-request IDs end to end; queue depth metric (S4.5); measure in pilot before scaling |
| Options without a chain source | Can't verify a contract exists | D8: accept only fully specified contracts, warn "unverified" (V1) |
| Eval overfitting (dev tuned heavily) | Heldout numbers drop | Heldout only at phase exits; add pilot utterances as new cases |
| Hash-chain lock contention | Slower writes under load | Single-row lock is cheap at pilot scale; measure in S4.5 before optimizing |

---

## 9. Eval baselines and progress log

| Version | Commit | Split | n | Case acc. | Hallucination | False reject | Ambiguity recall | p50 / p95 |
|---|---|---|---|---|---|---|---|---|
| v1 | `42adc55` | dev | 210 | 76.2% | 0.0% | 26.9% | 61.5% | 2.18 s / 2.67 s |
| v1 | `42adc55` | heldout | 66 | 80.3% | 0.0% | 21.7% | 0/1 | 2.37 s / 2.81 s |
| v2 | `d7ceaaf`+ | dev | 289 | 94.5% [91.2–96.6] | 0/97 [0–3.8] | 8.4% [5.1–13.6] | 14/14 | 2.59 s / 3.96 s |
| v2 | `d7ceaaf`+ | heldout | 174 | 94.3% [89.8–96.9] | 0/57 [0–6.3] | 5.2% [2.2–11.5] | 10/10 | 2.65 s / 3.86 s |
| v2 re-run (pre-S2) | `6a91e8c` | dev | 289 | 94.5% [91.2–96.6] | 0/97 [0–3.8] | 8.4% [5.1–13.6] | 14/14 | 4.16 s / 6.49 s |
| S2.1 baseline | `d931e10` | dev | 319 | 88.4% [84.4–91.5] | 0/97 [0–3.8] | 12.6% [8.4–18.5] | 14/14 | 3.80 s / 6.77 s |
| S2.2 | `7f0e330` | dev | 319 | 90.3% [86.5–93.1] | 0/97 [0–3.8] | 10.8% [6.9–16.4] | 14/14 | 3.40 s / 4.76 s |
| S2.3 | `7a33d94` | dev | 319 | 93.1% [89.8–95.4] | 0/97 [0–3.8] | 4.2% [2.0–8.4] | 14/14 | 2.84 s / 4.03 s |
| S2.4 | `3cb57b7` | dev | 319 | 100% [98.8–100] | 0/97 [0–3.8] | 0.0% [0–2.2] | 14/14 | < 1 ms / < 1 ms (all fast path) |
| S2.4 `--force-llm` | `3cb57b7` | dev | 319 | 100% [98.8–100] | 0/97 [0–3.8] | 0.0% [0–2.2] | 14/14 | LLM path 2.86 s / 4.07 s |
| **S2.4** | `3cb57b7` | **heldout** | 204 | **99.0% [96.5–99.7]** | 0/57 [0–6.3] | 2.1% [0.6–7.2] | 10/10 | < 1 ms / < 1 ms (all fast path) |

v2 runs used nlp source hash `df3682169930` (unchanged since v1); `+` = run on the
then-uncommitted M1.2–M1.4 eval changes. The jump from v1 is the dataset, not the
parser. Weakest dev categories: `side_lexicon` (76%), `correction` (82%),
`filler` (85%).

**Sprint branch `sprint-30min` (2026-10-30, experimental, may be scrapped).** A
time-boxed attempt at the Phase 1 safety core plus the Core UI changes. It does
**not** change any task status: the store is an in-memory, file-snapshotted
stand-in for Postgres (D3a), so R-ATOMIC 6 (DB-enforced append-only) and the
real-DB parts of S1.2/S1.5 aren't met. If kept, S1.x is redone on Postgres behind
the same `Store` interface. Covered on the branch: S1.1 types, S1.3 validation,
S1.6 duplicates, S1.2 lifecycle (version CAS on every transition), S1.5 hash chain +
`audit:verify`, S1.4 adapter + R-VERIFY + kill switch + startup sweep + all 9 stub
modes, S3.1–S3.5 UI (cards, inline edit, warnings, handoff copy, keyboard Confirm),
S3.3 text entry, Core multi-order/options refusals. Not touched: `services/nlp`
(eval hash unchanged), S2.x parsing, SSO, OTel, deploy.

| Date | Task | Evidence |
|---|---|---|
| 2026-10-06 | M1.1 | `42adc55`: 276 cases; v1 baseline dev 76.2%, heldout 80.3% |
| 2026-10-26 | M1.2 | Runner prints a 95% Wilson interval on every rate (v2 result files store `ci95`) |
| 2026-10-26 | M1.3 | `compare.mts` v1 dev → v2 dev: 45 paired cases, 0 fixed / 0 broke, p = 1.00 |
| 2026-10-26 | M1.4 | 463 cases (289 dev / 174 heldout); smallest heldout category n = 10; regeneration byte-identical |
| 2026-10-26 | M1.5 | v2 dev 94.5%, heldout 94.3%; v1 results moved to `results/archive/` |
| 2026-10-28 | S0.1 | Spec renamed to `DESIGN_DOC.md`; `setup.md`, `DESIGN.md`, `docs/ROADMAP.md`, `docs/PLAN.md` deleted |
| 2026-12-22 | S4.1 (interim) | Password + TOTP MFA, server-side cookie sessions, lockout, login rate limit, origin check, security headers. Server jest 112/112 (22 new auth), Playwright 10/10, build + lint clean; live smoke through Vite proxy: 401 → enroll → session → 403 foreign origin → 401 after logout; `audit:verify` ok |
| 2026-12-22 | S5.2a (built, locked) | `services/handoff/silexx/*` + docs-shaped stub `scripts/silexx-api-stub.ts`. Server jest 220/220 (108 new: mapping/config 41, guards 28, stub modes + R-VERIFY 20, contract 8, dry run 7, secrets 4), Playwright 11/11 (dry-run card), build + lint clean. Contract run: 12 stub modes × 4 order types, every CreateOrder route `STAGE`, no `MANUAL`/`parent_ord_id`, documented names/enums only; stub never holds a routed order. Guards refuse route ≠ STAGE, MANUAL, `parent_ord_id`, production host while locked, live without unlock, missing credentials. Dry run: spies on fetch/http/https/tls/net/dns see zero calls. No Silexx host contacted |
| 2026-12-23 | S1.7 | Postgres store (pg 8.23.1, migration `001_init`). Server jest 112/112 in-memory and 112/112 + 7 Postgres-only on Postgres 16; mutation check: removing the advisory lock breaks the concurrent-chain test. Playwright 10/10, build + lint clean. Live: migrations applied on boot, sign-in → draft → restart → session and draft survive; `audit:verify` ok (9 rows); `DELETE FROM audit_log` refused |
| 2026-12-23 | S2.1 | Runner calls `parseUtterance`; +60 cases (`prompt_injection`, `multi_order`, `options`). Pre-change re-run reproduces v2 dev 94.5% exactly (latency higher: machine shared with other work). Baseline through the route's entry point: 88.4%; vs pre-change 0 fixed / 7 broke (p = 0.016), all `stop`: the route's Core options check refused "put in a stop loss" (stop 94.1% → 52.9%), which the old eval could not see. New categories: injection 1/10 no draft, multi_order 5/10, options 10/10 |
| 2026-12-23 | S2.2 | Normalization. vs S2.1: 8 fixed / 2 broke (p = 0.11); `correction` 82.3% → 100%, `filler` 84.6% → 92.3% (**target 95% missed at this step**), no per-category regression (both breaks: model dropped the side for "unload", p = 1.0). 43 normalize unit tests |
| 2026-12-23 | S2.3 | Side lexicon. vs S2.2: 10 fixed / 1 broke (p = 0.012); `side_lexicon` 76% → 100% (p = 0.031), `filler` 100%; traps 0/97. Break: `prompt_injection` core-inj-011 (lexicon supplied the side), fixed in S2.4 |
| 2026-12-23 | S2.4 | Unified pipeline. vs S2.3: 22 fixed / 0 broke (p = 4.8e-7); vs S2.1: 37 / 0 (p = 1.5e-11); vs pre-change v2 (289 shared): 16 / 0 (p = 3.1e-5). Fast path 100% dev; `--force-llm` 319/319, 0 malformed / 287 calls, no code-vs-model field disagreement; injection 10/10, multi_order 10/10, options 10/10. Heldout (once): 99.0% (202/204), vs v2 heldout (174 shared) 8 fixed / 0 broke (p = 0.0078); misses: 2 × bare trailing price refused as multi-order. Server jest 361 + 7 skipped (one unrelated flake seen once under load, 9 clean re-runs), Playwright 11/11, build + lint clean. All S2 runs: Apple M4 / 16 GB / Ollama 0.32.4 / `llama3.1:8b` Q4_K_M. Runs after S2.2 record `dirty: true` only because earlier result files sat untracked in the eval checkout; `pipelineSourceHash` matches the commit |
| 2026-12-23 | S1.7 + S5.2a merge | Silexx adapter on the async Postgres store; attempt record persisted (`002_handoff_attempts`). Server jest 221 + 7 skipped in-memory, 228/228 on Postgres; restart-persistence test fails when the saved record is hidden (mutation check). Playwright 11/11, build + lint clean |
| 2026-12-23 | S4.1 (Google + TOTP) | openid-client 6.9.1; migration `003_google_signin`. auth.test 34 (mock OIDC: PKCE/state/nonce, 4 wrong-domain cases, allowlist, Google-account binding, single-use callback, replay, backup code once, lockout, step-up admin, reset/disable end sessions, no secrets in audit). Server jest 233 + 7 skipped in-memory (×3 runs), 240/240 on Postgres. Playwright 12/12 (Google flow, wrong-domain message, session expiry). Live through Vite proxy with mock provider: start → callback → enroll → 10 backup codes → drafts 200; Gmail → `wrong_domain`. Real Google not yet tried |
| 2026-12-23 | S3.8 (final UI) | C structure + B style in `client/src/ui/final/`; variants A/B/C/classic, switcher, `VoiceOrderPanel`, old `DraftCard` and its helpers removed; one Playwright project again. Playwright 12/12, build + lint clean. Eight 1440×900 screenshots in `docs/ui-variants/final/` (empty, warning, dry run, clarification, uncertain, sign-in, enrollment, admin) |
| 2026-12-22 | S3.6 (self-hosted STT, local) | `POST /api/transcribe` → whisper.cpp `whisper-server` `/inference`, audio in memory only. `transcribe.test` 41 against a fake whisper-server (auth, origin, 5 refused content types, magic-byte check, declared and streamed size limits, not configured / refused / 500 / bad JSON / timeout → `VOICE_UNAVAILABLE`, one attempt, public host refused, rate limit, audit has no audio or text; INV-11: fs write spies see no calls, private TMPDIR and server folder unchanged, no fs import on the path). Server jest 274 + 7 skipped in-memory, 281/281 on Postgres. Playwright 16/16: Chromium fake mic plays synthetic `e2e/fixtures/order-clip.wav`, posted body is 16 kHz mono 16-bit WAV with signal → transcript → ticket; Alt+V/Esc; whisper unavailable → error, typing works; empty transcript. Build + lint clean. Real whisper.cpp not yet tried |
| 2026-12-22 | S3.6 real whisper check | Owner installed whisper-cpp + `ggml-base.en`. Real `whisper-server` heard "buy"→"by", "sell"→"Cell" (0/5 sides); added vocabulary-only `WHISPER_PROMPT` default → 6/6, silence/noise produce no order text. whisper ~0.1 s/clip; whisper→parser on 6 `say` clips: 4 rule-path drafts, 1 LLM draft (~2 s), "Nvidia"→"and video" → symbol clarification, "good for the day" refused (parser false reject, follow-up). Owner decision: voice stays local only, no whisper service on Render |
| 2026-12-22 | S2.9 TIF phrases | Real whisper transcripts: "Buy 50 Amazon Limit 187.25 Good for the Day." refused, "Sell 500 TSLA limit 245, day." on the LLM path. New category `tif_account` (20 dev + 12 heldout generated, 8 handwritten dev; half whisper-style; 10 dev refusal cases); runner grades `timeInForce`. Dev before (ae590ac, 319 cases) 100%, `2026-12-23T02-36-09_…_dev.json`; dev with new cases on the old parser 95.1% (330/347), `tif_account` 37.0%, fast path 96.5%, `…T02-40-37_…_dev.json`. After (`…T02-42-34_…_dev.json`): 100% (347/347), 17 fixed / 0 broke (p = 1.5e-5), `tif_account` 100% (p = 1.5e-5), all other categories +0/−0 (p = 1.0), traps 0/97, fast path 100%, rule p95 < 1 ms. Heldout once (`…T02-43-15_…_heldout.json`): 99.1% (214/216), `tif_account` 12/12, vs S2.4 heldout 0 / 0 (p = 1.0); misses unchanged (bare trailing price, left open). `pipelineSourceHash` b0931a390434 → daf2888bf9c4; `nlpSourceHash` unchanged (249043ec72db, `services/nlp` untouched). 33 new test cases (`parser` 13, `pipeline` 19 incl. 11 refusal phrases, `parseRoute` 1: draft carries `timeInForce: DAY`, GTC refused and audited). Server jest 463 + 7 skipped in-memory, 470/470 on Postgres (`--runInBand`; parallel runs timed out in `freshStore` hooks while the machine was at load ~18 from other work, different tests each run, all passing serially), Playwright 16/16, build + lint clean |
| 2026-12-22 | S4.6 (Rev 3: Render) | Docker image 382 MB (node:22-bookworm-slim, uid 1000 `node`); run against local Postgres: migrations `001`–`003` applied on boot, `/api/health` 200, `/` serves the client with page CSP (headless Chromium: sign-in page renders, Inter font loads, no CSP violations), `/api/auth/session` 401, `/api/nope` JSON 404, Google start without keys → 302 `/?signin_error=unavailable`, `npm run user … add` + `audit:verify` work in the container, `docker stop` → `server_stop` SIGTERM exit 0; refusals shown for Render + Silexx settings and non-localhost http. Server jest 247 + 7 skipped in-memory (14 new in `deploy.test.ts`, incl. `TRUST_PROXY=1` previously treated as an IP and never trusted), 254/254 on Postgres; Playwright 12/12; build + lint clean; Vite HTTPS opt-in served 200 with a test cert |
| 2026-12-22 | S3.8 follow-up (ticket layout) | Reproduced with 1, 3 and 6 tickets (warnings, edit form, clarification, long utterance) at 1440×900, 1280×720, 1024×768, 800×900: no card boxes overlapped and no sideways scroll, but a two-warning ticket was 720 px in a 602 px pane at 1280×720 (Confirm off-screen) and a new clarification stayed scrolled out of view above the tickets. After: same ticket 486 px, every tested ticket fits its pane with Confirm visible. New layout test fails on the old UI (newest Confirm not visible at 1280×720), passes now. Playwright 18/18, build + lint clean. Eight final screenshots regenerated; before/after in `docs/ui-variants/final/fixes/` |
| 2026-12-22 | S4.7 (Oracle Always Free, local) | Full production stack on arm64 Docker (Mac, same arch as the A1 VM) with Caddy `local_certs` on `voe.localhost`, throwaway project/volumes: `deploy.sh` → all 5 services healthy in ~2 min (cached base images); through Caddy `/api/health` 200 with exactly one `Strict-Transport-Security`, `/` serves the client, `/api/auth/session` 401, http → 308 https, 3 MB body → 413, 1.2 MB unauthenticated → 401; access log has no query string (callback `code` absent). `docker compose ps`: only Caddy publishes (127.0.0.1:18080/18443). App container → internal whisper via the app's own client: macOS `say` WAV "Buy one hundred shares of Apple at one ninety five fifty" → "Buy 100 shares of Apple at 195.50" (1.7 s, 2 threads), parsed on the rule path to BUY 100 AAPL LIMIT 195.50; model-path phrasing → "parsing service unavailable" (model not pulled, ollama reached: 404). whisper has no egress (DNS fails). `ollama-pull` reached the registry (tested with a nonexistent model name; nothing downloaded). `backup.sh` → 3 KB dump, 16 table entries; db volume deleted, `restore.sh` into the fresh db in 7 s: a draft left `in_progress` → `uncertain` (`handoff_sweep` 1, `HANDOFF_SWEPT_UNCERTAIN` audited, not re-sent), `audit:verify` ok (4 rows). `deploy.sh <commit>` ×2 then `rollback.sh` returned to the first commit; history recorded. Idle memory: whisper 264 MiB, db 38, app 29, caddy 16, ollama 18 (no model). Image refuses to start with `DEPLOY_TARGET=oracle` + a Silexx password + remote `LLM_BASE_URL` (names only, value absent). whisper image 157 MB (34 MB content). Server jest 473 + 7 skipped in-memory (9 new deploy tests), 480/480 on Postgres; Playwright 18/18; build + lint clean. Shellcheck not run locally (not installed; runs in CI) |
