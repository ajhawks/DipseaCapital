/**
 * S5.2a: the Silexx adapter through the handoff state machine, against the
 * docs-shaped stub on 127.0.0.1. One case per stub mode, asserting the R-VERIFY
 * state, and that CreateOrder is never sent more than once per handoff.
 */
import type { HandoffState, OrderFields } from '@silexx/shared';
import { startSilexxApiStub, type ApiStub, type ApiStubMode } from '../scripts/silexx-api-stub.js';
import { getAvailability, reconcile, setAdapter, startHandoff } from '../src/services/handoff/handoffService.js';
import type { Store } from '../src/services/store/store.js';
import { closeStores, freshStore } from './helpers/store.js';
import { DraftError } from '../src/services/drafts/draftService.js';
import { confirmedDraft, createRequests, LIMIT, makeAdapter, STOP_LIMIT } from './silexxFixtures.js';
import { toCreateOrderRequest } from '../src/services/handoff/silexx/mapping.js';

let stub: ApiStub;
let store: Store;

beforeAll(async () => {
  stub = await startSilexxApiStub();
});
afterAll(async () => {
  await closeStores();
  setAdapter(undefined);
  await stub.close();
});
beforeEach(async () => {
  store = await freshStore();
  stub.setMode('ok');
  stub.requests.length = 0;
  stub.orders.length = 0;
});

async function handoffIn(mode: ApiStubMode, fields: OrderFields = LIMIT, user = 'alice') {
  const { adapter, client } = makeAdapter(stub);
  setAdapter(adapter);
  const c = await confirmedDraft(user, fields);
  stub.setMode(mode);
  const d = await startHandoff(user, c.id, c.version);
  return { d, adapter, client };
}

const CASES: [ApiStubMode, HandoffState, string][] = [
  ['ok', 'populated_verified', 'accepted with an order ID; read-back staged and matching'],
  ['reject', 'failed_known', 'Silexx refused the order: definitely not created'],
  ['timeout', 'populated_unverified', 'created but unanswered; follow-up lookup finds one new matching order (identity inferred)'],
  ['timeout-before-create', 'uncertain', 'unanswered and nothing visible: still unknown'],
  ['5xx', 'populated_unverified', '503 after creating: lookup finds it, never "verified"'],
  ['malformed', 'populated_unverified', 'unreadable 2xx: lookup finds it, never "verified"'],
  ['missing-id', 'populated_unverified', '2xx without an ID: lookup finds it, never "verified"'],
  ['rate-limit', 'failed_known', '429: nothing created'],
  ['lookup-mismatch', 'mismatch', 'accepted, but the read-back fields differ'],
  ['lookup-routed', 'safety_violation', 'accepted, but the read-back shows it routed'],
  ['lookup-error', 'populated_unverified', 'accepted, but read-back failed'],
];

it.each(CASES)('stub mode %s → %s (%s)', async (mode, expected) => {
  const { d } = await handoffIn(mode);
  expect(d.handoff.state).toBe(expected);
  // No idempotency key: never more than one CreateOrder per handoff, whatever happened.
  expect(createRequests(stub).length).toBeLessThanOrEqual(1);
  if (expected !== 'populated_verified') expect(d.handoff.verifiedBy).toBeUndefined();
});

it('ok: the ticket ID is the Silexx cur_ord_id and the read-back is audited as staged and matching', async () => {
  const { d } = await handoffIn('ok', STOP_LIMIT);
  expect(d.handoff).toMatchObject({ state: 'populated_verified', verifiedBy: 'read_back', silexxTicketId: stub.orders[0]?.cur_ord_id });
  const readBack = (await store.auditRows()).find((r) => r.event === 'HANDOFF_READ_BACK');
  expect(readBack?.data).toEqual({ status: 'draft', fieldsMatch: true });
  expect(stub.orders.every((o) => o.status === 'ORD_STATUS_STAGED' && o.route === 'STAGE')).toBe(true);
});

it('timeout: the inferred match is labelled as such and audited', async () => {
  const { d } = await handoffIn('timeout');
  expect(d.handoff.message).toMatch(/can't be sure it is this draft's ticket/);
  expect((await store.auditRows()).find((r) => r.event === 'HANDOFF_READ_BACK')?.data).toMatchObject({ identityInferred: true });
});

it('an identical order that existed before the send is never mistaken for ours', async () => {
  // First handoff stages an order; the second, identical one times out before creating anything.
  await handoffIn('ok');
  stub.requests.length = 0;
  // A different trader, so the duplicate warning doesn't apply; same account in Silexx.
  const { d } = await handoffIn('timeout-before-create', LIMIT, 'bob');
  expect(d.handoff.state).toBe('uncertain');
  expect(createRequests(stub)).toHaveLength(1);
});

it('mismatch: the differing field names are audited, not their values', async () => {
  await handoffIn('lookup-mismatch');
  expect((await store.auditRows()).find((r) => r.event === 'HANDOFF_READ_BACK')?.data).toEqual({ status: 'draft', fieldsMatch: false, mismatchedFields: ['qty'] });
});

it('routed on read-back trips the kill switch, and the next CreateOrder is refused', async () => {
  await handoffIn('lookup-routed');
  expect(await getAvailability()).toMatchObject({ enabled: false });
  const events = (await store.auditRows()).map((r) => r.event);
  expect(events).toEqual(expect.arrayContaining(['SAFETY_VIOLATION', 'KILL_SWITCH_TRIPPED']));
  stub.setMode('ok');
  stub.requests.length = 0;
  const c = await confirmedDraft('bob', { ...LIMIT, symbol: 'MSFT' });
  await expect(startHandoff('bob', c.id, c.version)).rejects.toMatchObject({ code: 'HANDOFF_DISABLED' });
  expect(createRequests(stub)).toHaveLength(0);
});

it('expired token: lookups refresh once and carry on; CreateOrder still goes out exactly once', async () => {
  const { adapter, client } = makeAdapter(stub);
  setAdapter(adapter);
  const first = await confirmedDraft('alice', LIMIT);
  expect((await startHandoff('alice', first.id, first.version)).handoff.state).toBe('populated_verified');
  expect(client.logins).toBe(1);
  stub.setMode('expired-token');
  stub.requests.length = 0;
  const second = await confirmedDraft('alice', { ...LIMIT, symbol: 'MSFT' });
  expect((await startHandoff('alice', second.id, second.version)).handoff.state).toBe('populated_verified');
  expect(client.logins).toBe(2);
  expect(createRequests(stub)).toHaveLength(1);
});

it('uncertain: lookup reconciliation does not invent an answer, and nothing is re-sent', async () => {
  const { d } = await handoffIn('timeout-before-create');
  expect(d.handoff.state).toBe('uncertain');
  stub.setMode('ok');
  const p = reconcile('alice', d.id);
  await expect(p).rejects.toBeInstanceOf(DraftError);
  await expect(p).rejects.toMatchObject({ code: 'HANDOFF_DISABLED' });
  expect(createRequests(stub)).toHaveLength(1);
  // The trader's own check still resolves it.
  expect((await reconcile('alice', d.id, 'absent')).state).toBe('awaiting_confirmation');
});

it('5xx after creating: the one follow-up lookup links the new order, labelled inferred, never verified', async () => {
  const { d } = await handoffIn('5xx');
  expect(d.handoff.state).toBe('populated_unverified');
  expect(d.handoff.silexxTicketId).toBe(stub.orders[0]?.cur_ord_id);
});

it('a refused mapping (GTC) sends nothing and keeps the confirmation', async () => {
  const { d } = await handoffIn('ok', { ...LIMIT, timeInForce: 'GTC' });
  expect(d).toMatchObject({ state: 'confirmed', handoff: { state: 'failed_known' } });
  expect(d.handoff.message).toMatch(/not confirmed for Silexx/);
  expect(createRequests(stub)).toHaveLength(0);
});

it('the pre-send record survives a restart, so a late order can still be identified (S5.2a persistence)', async () => {
  // Send times out and nothing is visible yet: uncertain.
  const { d } = await handoffIn('timeout-before-create');
  expect(d.handoff.state).toBe('uncertain');
  // Silexx creates the order late (simulated by staging the identical request directly).
  stub.setMode('ok');
  const { client } = makeAdapter(stub);
  await client.createOrder(toCreateOrderRequest(LIMIT, client.accountId));
  // "Restart": a brand-new adapter with no in-process memory, same store.
  setAdapter(makeAdapter(stub).adapter);
  const r = await reconcile('alice', d.id);
  // Found by matching against the saved pre-send order list; labelled inferred, never "verified".
  expect(r.handoff.state).toBe('populated_unverified');
  expect(r.handoff.verifiedBy).toBeUndefined();
});
