/** Shared setup for the S5.2a Silexx tests. Everything talks to a stub on 127.0.0.1. */
import type { OrderDraft, OrderFields } from '@silexx/shared';
import type { ApiStub } from '../scripts/silexx-api-stub.js';
import { confirmDraft, createDrafts } from '../src/services/drafts/draftService.js';
import { SilexxClient, type SilexxClientOptions } from '../src/services/handoff/silexx/client.js';
import { loadSilexxConfig } from '../src/services/handoff/silexx/config.js';
import { SilexxApiAdapter } from '../src/services/handoff/silexx/silexxAdapter.js';

export const STUB_USER = 'stub-user';
export const STUB_PASS = 'stub-pass';
export const STUB_ACCOUNT = 1232;

export function stubEnv(stub: ApiStub, extra: Record<string, string> = {}): Record<string, string> {
  return {
    SILEXX_MODE: 'stub',
    SILEXX_HOST: stub.host,
    SILEXX_USERNAME: STUB_USER,
    SILEXX_PASSWORD: STUB_PASS,
    SILEXX_ACCOUNT_ID: String(STUB_ACCOUNT),
    SILEXX_TIMEOUT_MS: '300',
    ...extra,
  };
}

export function makeAdapter(
  stub: ApiStub,
  opts: Partial<SilexxClientOptions> = {},
): { adapter: SilexxApiAdapter; client: SilexxClient } {
  const client = new SilexxClient({ config: loadSilexxConfig(stubEnv(stub)), blockedReason: async () => undefined, ...opts });
  return { adapter: new SilexxApiAdapter(client), client };
}

export const LIMIT: OrderFields = { side: 'BUY', quantity: 100, symbol: 'AAPL', orderType: 'LIMIT', limitPrice: 195.5, assetClass: 'EQUITY' };
export const MARKET: OrderFields = { side: 'SELL', quantity: 10, symbol: 'MSFT', orderType: 'MARKET', assetClass: 'EQUITY' };
export const STOP: OrderFields = { side: 'SELL', quantity: 5, symbol: 'NVDA', orderType: 'STOP', stopPrice: 120, assetClass: 'EQUITY' };
export const STOP_LIMIT: OrderFields = {
  side: 'BUY', quantity: 25, symbol: 'SPY', orderType: 'STOP_LIMIT', stopPrice: 560, limitPrice: 561.25, timeInForce: 'DAY', assetClass: 'EQUITY',
};

export async function confirmedDraft(userId: string, fields: OrderFields): Promise<OrderDraft> {
  const [d] = await createDrafts(userId, [{ fields, rawSymbol: fields.symbol }]);
  return confirmDraft(userId, (d as OrderDraft).id, (d as OrderDraft).version);
}

export const createRequests = (stub: ApiStub) => stub.requests.filter((r) => r.path === '/api/v1/orders/create');
