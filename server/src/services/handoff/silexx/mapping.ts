import type { OrderFields, OrderType } from '@silexx/shared';
import type { TicketSnapshot } from '../adapter.js';
import {
  STAGE_ROUTE,
  STAGED_STATUSES,
  type CreateOrderRequest,
  type CreateOrderResponse,
  type ListedOrder,
} from './contract.js';

/**
 * OrderDraft fields ↔ Silexx CreateOrder (S5.2a). Pure functions, no I/O.
 * Anything the documentation doesn't settle is refused rather than guessed.
 */

/** The draft can't be expressed as a documented CreateOrder. Nothing is sent. */
export class MappingRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MappingRefusal';
  }
}

const ORD_TYPE: Record<OrderType, CreateOrderRequest['ord_type']> = {
  MARKET: 'ORD_TYPE_MARKET',
  LIMIT: 'ORD_TYPE_LIMIT',
  STOP: 'ORD_TYPE_STOP',
  STOP_LIMIT: 'ORD_TYPE_STOP_LIMIT',
};

const price = (n: number | undefined, what: string): { value: number } => {
  if (n === undefined || !Number.isFinite(n) || n <= 0) throw new MappingRefusal(`A positive ${what} is required.`);
  return { value: n };
};

/**
 * Build the CreateOrder body for a confirmed draft. Always route STAGE, always
 * the configured account, never a parent order id.
 */
export function toCreateOrderRequest(f: OrderFields, accountId: number): CreateOrderRequest {
  if (f.assetClass !== 'EQUITY') throw new MappingRefusal('Only equity orders can be sent to Silexx in this release.');
  if (!Number.isSafeInteger(f.quantity) || f.quantity <= 0) throw new MappingRefusal('Quantity must be a positive whole number.');
  const symbol = f.symbol.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(symbol)) throw new MappingRefusal('The symbol is not a plain equity ticker.');
  if (f.side !== 'BUY' && f.side !== 'SELL') throw new MappingRefusal('Side must be BUY or SELL.');
  // Only TIF_DAY is documented (p12–p15). Unset means DAY, which is shown on the
  // card in dry run; anything else waits for certification.
  if (f.timeInForce !== undefined && f.timeInForce !== 'DAY') {
    throw new MappingRefusal(`Time in force ${f.timeInForce} is not confirmed for Silexx yet; use DAY.`);
  }
  // The draft's free-text account must name the configured account or be empty.
  // The configured value is never echoed back.
  if (f.account !== undefined && f.account.trim() !== '' && f.account.trim() !== String(accountId)) {
    throw new MappingRefusal('The account on this draft is not the Silexx account this server is configured for.');
  }

  const req: CreateOrderRequest = {
    account_id: accountId,
    ord_type: ORD_TYPE[f.orderType],
    // ASSUMPTION: equities use AUTO, as in the p13 equity example.
    position_effect: 'POSITION_EFFECT_AUTO',
    price_type: 'PRICE_TYPE_PER_UNIT',
    qty: f.quantity,
    route: STAGE_ROUTE,
    side: f.side === 'BUY' ? 'SIDE_BUY' : 'SIDE_SELL',
    symbol: { value: symbol },
    tif: 'TIF_DAY',
  };
  switch (f.orderType) {
    case 'MARKET':
      if (f.limitPrice !== undefined || f.stopPrice !== undefined) throw new MappingRefusal('A market order carries no prices.');
      break;
    case 'LIMIT':
      if (f.stopPrice !== undefined) throw new MappingRefusal('A limit order carries no stop price.');
      req.price = price(f.limitPrice, 'limit price');
      break;
    case 'STOP':
      if (f.limitPrice !== undefined) throw new MappingRefusal('A stop (market) order carries no limit price.');
      req.aux_price = price(f.stopPrice, 'stop price');
      break;
    case 'STOP_LIMIT':
      req.price = price(f.limitPrice, 'limit price');
      req.aux_price = price(f.stopPrice, 'stop price');
      break;
  }
  return req;
}

/** The order id from a CreateOrder response, or undefined when the body doesn't carry one. */
export function orderIdFrom(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const b = body as CreateOrderResponse;
  for (const v of [b.cur_ord_id, b.id]) if (typeof v === 'string' && v.trim() !== '') return v;
  return undefined;
}

const idsOf = (o: ListedOrder): string[] =>
  [o.cur_ord_id, o.id, o.perm_ord_id].filter((v): v is string => typeof v === 'string' && v !== '');

/** True when a listed order has the identity `orderId`. */
export const hasId = (o: ListedOrder, orderId: string): boolean => idsOf(o).includes(orderId);

const samePrice = (a: { value: number } | undefined, b: { value?: number } | undefined): boolean =>
  a === undefined ? b === undefined || b.value === undefined || b.value === 0 : b?.value !== undefined && Math.abs(a.value - b.value) < 1e-9;

/** Names of the economic fields where the listed order differs from what was sent. */
export function mismatchedFields(sent: CreateOrderRequest, got: ListedOrder): string[] {
  const out: string[] = [];
  if (got.account_id !== sent.account_id) out.push('account_id');
  if ((got.symbol?.value ?? '').toUpperCase() !== sent.symbol.value) out.push('symbol');
  if (got.side !== sent.side) out.push('side');
  if (got.ord_type !== sent.ord_type) out.push('ord_type');
  if (got.qty !== sent.qty) out.push('qty');
  if (!samePrice(sent.price, got.price)) out.push('price');
  if (!samePrice(sent.aux_price, got.aux_price)) out.push('aux_price');
  if (got.tif !== sent.tif) out.push('tif');
  return out;
}

/**
 * Silexx's view of an order → the R-VERIFY ticket status. Only an order that is
 * provably staged (route STAGE, a staged status, no child orders, nothing
 * filled) counts as an unsubmitted draft. Everything else is a safety violation.
 */
export function statusOf(o: ListedOrder, all: readonly ListedOrder[]): TicketSnapshot['status'] {
  const ids = idsOf(o);
  if (all.some((c) => c !== o && typeof c.parent_ord_id === 'string' && ids.includes(c.parent_ord_id))) return 'routed';
  if (typeof o.parent_ord_id === 'string' && o.parent_ord_id !== '') return 'routed';
  if (o.route !== STAGE_ROUTE) return 'routed';
  if (typeof o.cum_qty === 'number' && o.cum_qty > 0) return 'filled';
  if (typeof o.status === 'string' && (STAGED_STATUSES as readonly string[]).includes(o.status)) return 'draft';
  return 'unknown';
}

/** Back to app fields, for display and the generic snapshot. Account is never copied out. */
export function fieldsFromListed(o: ListedOrder, confirmed: OrderFields): OrderFields {
  const type = (Object.keys(ORD_TYPE) as OrderType[]).find((k) => ORD_TYPE[k] === o.ord_type) ?? confirmed.orderType;
  const out: OrderFields = {
    side: o.side === 'SIDE_BUY' ? 'BUY' : 'SELL',
    quantity: typeof o.qty === 'number' ? o.qty : NaN,
    symbol: o.symbol?.value ?? '',
    orderType: type,
    assetClass: 'EQUITY',
  };
  if (o.price?.value !== undefined) out.limitPrice = o.price.value;
  if (o.aux_price?.value !== undefined) out.stopPrice = o.aux_price.value;
  return out;
}

/** Turn a listed order into an R-VERIFY snapshot compared against exactly what was (or would be) sent. */
export function snapshotOf(
  o: ListedOrder,
  all: readonly ListedOrder[],
  sent: CreateOrderRequest,
  confirmed: OrderFields,
  identityInferred: boolean,
): TicketSnapshot {
  const diff = mismatchedFields(sent, o);
  return {
    ticketId: idsOf(o)[0] ?? '?',
    fields: fieldsFromListed(o, confirmed),
    status: statusOf(o, all),
    fieldsMatch: diff.length === 0,
    mismatchedFields: diff,
    ...(identityInferred ? { identityInferred: true } : {}),
  };
}
