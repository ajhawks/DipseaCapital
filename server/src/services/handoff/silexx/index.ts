import type { OrderFields, SilexxRequestPreview } from '@silexx/shared';
import type { SilexxAdapter } from '../adapter.js';
import { SilexxClient } from './client.js';
import { describe, loadSilexxConfig, SilexxConfigError, type SilexxConfig, type SilexxMode } from './config.js';
import { PATHS, REST_BASE_PATH } from './contract.js';
import { assertCreateOrderSendable, SilexxGuardError } from './guards.js';
import { MappingRefusal, toCreateOrderRequest } from './mapping.js';
import { SilexxApiAdapter } from './silexxAdapter.js';

/**
 * Process-wide Silexx runtime (S5.2a): reads the configuration once and builds
 * at most one adapter, so the whole process shares one client and one token.
 */

export interface SilexxRuntime {
  mode: SilexxMode;
  adapter?: SilexxAdapter;
  /** Why handoff is unavailable, in words fit for the trader. Never contains secrets. */
  unavailableReason?: string;
  /** Present when the configuration was refused at startup. */
  configError?: string;
}

export const DRY_RUN_REASON =
  'Dry run: nothing is sent to Silexx. The exact request that would be sent is shown on the card.';

let runtime: SilexxRuntime | undefined;

/** Build (once) from the environment. `blockedReason` is the kill switch check run before every CreateOrder. */
export function silexxRuntime(blockedReason: () => Promise<string | undefined>): SilexxRuntime {
  if (runtime) return runtime;
  let cfg: SilexxConfig;
  try {
    cfg = loadSilexxConfig();
  } catch (err) {
    if (!(err instanceof SilexxConfigError)) throw err;
    // Unknown mode text is never echoed; the message names only the variables involved.
    runtime = { mode: 'off', configError: err.message, unavailableReason: `The Silexx adapter refused to start: ${err.message}` };
    return runtime;
  }
  if (cfg.mode === 'off') runtime = { mode: 'off', unavailableReason: 'Silexx is not configured on this server.' };
  else if (cfg.mode === 'dry_run') runtime = { mode: 'dry_run', unavailableReason: DRY_RUN_REASON };
  else runtime = { mode: cfg.mode, adapter: new SilexxApiAdapter(new SilexxClient({ config: cfg, blockedReason })) };
  return runtime;
}

/** Tests change the environment between cases. */
export function resetSilexxRuntime(): void {
  runtime = undefined;
}

/** A secret-free line for the startup log. */
export function silexxStartupSummary(blockedReason: () => Promise<string | undefined>): Record<string, unknown> {
  const r = silexxRuntime(blockedReason);
  if (r.configError) return { event: 'silexx_adapter_refused', mode: r.mode, error: r.configError };
  let summary: Record<string, unknown> = { mode: r.mode };
  try {
    summary = describe(loadSilexxConfig());
  } catch {
    // already reported above
  }
  return { event: 'silexx_adapter', ...summary };
}

const REDACTED_ACCOUNT = '<SILEXX_ACCOUNT_ID>';

/**
 * The exact CreateOrder that would be sent for these fields, for display in dry
 * run. Built by the same mapper and checked by the same guards as a real send.
 * The account, host and token are shown as placeholders: they never reach the client.
 */
export function buildDryRunPreview(draftId: string, version: number, fields: OrderFields, env = process.env): SilexxRequestPreview {
  const base = { mode: 'dry_run' as const, sent: false as const, draftId, version };
  const raw = (env['SILEXX_ACCOUNT_ID'] ?? '').trim();
  const configured = /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : undefined;
  const notes = ['Dry run: this request was built but not sent. Nothing reached Silexx.'];
  // Without a configured account the draft's account can't be checked yet; build without it.
  let mapFields = fields;
  if (configured === undefined && fields.account !== undefined) {
    const { account: _account, ...rest } = fields;
    mapFields = rest;
    notes.push("SILEXX_ACCOUNT_ID is not set, so the draft's account could not be checked.");
  }
  try {
    const req = toCreateOrderRequest(mapFields, configured ?? 1);
    assertCreateOrderSendable(req);
    if (fields.timeInForce === undefined) notes.push('Time in force was not set on the draft; Silexx would receive TIF_DAY.');
    return {
      ...base,
      method: 'POST',
      url: `https://<SILEXX_HOST>${REST_BASE_PATH}${PATHS.createOrder}`,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer <token from /application/login>' },
      body: { ...req, account_id: REDACTED_ACCOUNT },
      redacted: ['host', 'token', 'account_id'],
      notes,
    };
  } catch (err) {
    if (err instanceof MappingRefusal || err instanceof SilexxGuardError) {
      return { ...base, redacted: [], notes, refusal: err.message };
    }
    throw err;
  }
}
