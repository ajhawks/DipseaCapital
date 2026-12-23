import type { OrderFields } from '@silexx/shared';
import type { AdapterCapabilities, LookupContext, PopulateResult, SilexxAdapter, TicketSnapshot } from '../adapter.js';
import { SilexxRequestError, type SilexxClient } from './client.js';
import type { CreateOrderRequest, ListedOrder } from './contract.js';
import { assertCreateOrderSendable, SilexxGuardError } from './guards.js';
import { getStore, type HandoffAttemptRecord, type HandoffAttemptRepo } from '../../store/store.js';
import { hasId, MappingRefusal, mismatchedFields, orderIdFrom, snapshotOf, toCreateOrderRequest } from './mapping.js';

/**
 * SilexxAdapter over the documented API (S5.2a): CreateOrder with route STAGE,
 * read-back through ListOrders.
 *
 * Silexx has no idempotency key, so `capabilities.idempotency` is false and a
 * CreateOrder is never re-sent. After an ambiguous send (timeout, 5xx,
 * unreadable 2xx) the adapter lists the account's orders once: an order that
 * wasn't there before the send and matches every field is reported as
 * `identityInferred` (never verified); anything else is `uncertain`.
 */

/** Saved per send (S5.2a). `baseline` = order IDs on the account just before the send; absent when that listing failed. */
type Attempt = HandoffAttemptRecord;

const idsOf = (o: ListedOrder): string[] =>
  [o.cur_ord_id, o.id, o.perm_ord_id].filter((v): v is string => typeof v === 'string' && v !== '');

export class SilexxApiAdapter implements SilexxAdapter {
  readonly capabilities: AdapterCapabilities = { idempotency: false, lookup: true, readBack: true };
  /**
   * Attempt records live in the store (Postgres in production), written before
   * the send, so a restart doesn't make later lookups less precise.
   */
  constructor(
    private readonly client: SilexxClient,
    private readonly attemptRepo: () => HandoffAttemptRepo = () => getStore().handoffAttempts,
  ) {}

  private save(key: string, a: Attempt): Promise<void> {
    return this.attemptRepo().put(key, a);
  }

  async populate(fields: OrderFields, idempotencyKey: string): Promise<PopulateResult> {
    let req: CreateOrderRequest;
    try {
      req = toCreateOrderRequest(fields, this.client.accountId);
      assertCreateOrderSendable(req);
    } catch (err) {
      if (err instanceof MappingRefusal) return { kind: 'rejected', reason: `Not sent: ${err.message}` };
      if (err instanceof SilexxGuardError) return { kind: 'rejected', reason: `Blocked by a safety guard: ${err.message}` };
      throw err;
    }

    // What was on the account before we sent, so an ambiguous send can be resolved
    // without mistaking an older identical order for ours. Best effort.
    const attempt: Attempt = {};
    try {
      attempt.baseline = (await this.client.listOrders()).flatMap(idsOf);
    } catch {
      delete attempt.baseline;
    }
    // Durable before the external call: if saving fails, nothing is sent.
    try {
      await this.save(idempotencyKey, attempt);
    } catch {
      return { kind: 'rejected', reason: 'Not sent: the attempt record could not be saved.' };
    }

    const out = await this.client.createOrder(req);
    if (out.kind === 'not_sent') return { kind: 'rejected', reason: out.reason };
    if (out.kind === 'ambiguous') return this.afterAmbiguous(idempotencyKey, attempt, req, out.reason);

    const { status } = out;
    if (status >= 200 && status < 300) {
      const id = orderIdFrom(out.body);
      if (!id) return this.afterAmbiguous(idempotencyKey, attempt, req, 'Silexx answered without an order ID.');
      attempt.ticketId = id;
      await this.save(idempotencyKey, attempt).catch(() => undefined); // the draft also records the ticket ID
      return { kind: 'accepted', ticketId: id };
    }
    // ASSUMPTION: the gateway answers 401 and 429 before processing the order.
    if (status === 401) return { kind: 'rejected', reason: 'The Silexx session had expired, so nothing was created.' };
    if (status === 429) return { kind: 'rejected', reason: 'Silexx rate limit reached, so nothing was created.' };
    if (status === 408 || status === 409 || status >= 500 || status < 200 || (status >= 300 && status < 400)) {
      return this.afterAmbiguous(idempotencyKey, attempt, req, `Silexx returned ${status}.`);
    }
    return { kind: 'rejected', reason: `Silexx rejected the order (${status}).` };
  }

  /** One read-only lookup after an ambiguous send. Never re-sends. */
  private async afterAmbiguous(key: string, attempt: Attempt, req: CreateOrderRequest, reason: string): Promise<PopulateResult> {
    if (!attempt.baseline) return { kind: 'uncertain', reason: `${reason} The order can't be looked up safely.` };
    let list: ListedOrder[];
    try {
      list = await this.client.listOrders();
    } catch {
      return { kind: 'uncertain', reason: `${reason} The follow-up lookup failed.` };
    }
    const found = this.newMatches(list, attempt.baseline, req);
    if (found.length === 1) {
      const id = idsOf(found[0] as ListedOrder)[0] as string;
      attempt.ticketId = id;
      attempt.inferred = true;
      await this.save(key, attempt).catch(() => undefined);
      return { kind: 'accepted', ticketId: id, identityInferred: true };
    }
    const why = found.length === 0 ? 'The order is not visible in Silexx.' : 'Several matching orders appeared in Silexx.';
    return { kind: 'uncertain', reason: `${reason} ${why}` };
  }

  /** Top-level orders that appeared since the baseline and match every sent field. */
  private newMatches(list: readonly ListedOrder[], baselineIds: readonly string[], req: CreateOrderRequest): ListedOrder[] {
    const baseline = new Set(baselineIds);
    return list.filter(
      (o) =>
        !idsOf(o).some((id) => baseline.has(id)) &&
        idsOf(o).length > 0 &&
        !(typeof o.parent_ord_id === 'string' && o.parent_ord_id !== '') &&
        mismatchedFields(req, o).length === 0,
    );
  }

  /**
   * Read the ticket back. Never returns 'absent': the docs give no way to prove
   * an order doesn't exist, so "not found" is an error (the outcome stays unknown).
   */
  async lookup(idempotencyKey: string, context?: LookupContext): Promise<TicketSnapshot | 'absent'> {
    if (!context) throw new SilexxRequestError('Silexx lookup needs the confirmed fields.');
    let req: CreateOrderRequest;
    try {
      req = toCreateOrderRequest(context.fields, this.client.accountId);
    } catch (err) {
      throw new SilexxRequestError(err instanceof Error ? err.message : 'Cannot map the draft.');
    }
    const attempt = await this.attemptRepo().get(idempotencyKey);
    const ticketId = context.ticketId ?? attempt?.ticketId;
    const list = await this.client.listOrders();

    if (ticketId) {
      const o = list.find((x) => hasId(x, ticketId));
      if (!o) throw new SilexxRequestError('The Silexx order was not found in the lookup.');
      // Identity is proven only for an ID Silexx itself returned to this process.
      const proven = attempt?.ticketId === ticketId && attempt.inferred !== true;
      return snapshotOf(o, list, req, context.fields, !proven);
    }
    if (!attempt?.baseline) throw new SilexxRequestError('Without a Silexx order ID the order cannot be identified safely.');
    const found = this.newMatches(list, attempt.baseline, req);
    if (found.length !== 1) throw new SilexxRequestError(found.length === 0 ? 'No matching order found.' : 'Several matching orders found.');
    const o = found[0] as ListedOrder;
    attempt.ticketId = idsOf(o)[0] as string;
    attempt.inferred = true;
    await this.save(idempotencyKey, attempt).catch(() => undefined);
    return snapshotOf(o, list, req, context.fields, true);
  }
}
