import { classifyHost, hostRefusal, type SilexxMode } from './config.js';
import {
  CREATE_ORDER_FIELDS,
  CREATE_ORDER_REQUIRED,
  MANUAL_ROUTE,
  ORD_TYPES,
  PARENT_ORDER_FIELD,
  POSITION_EFFECTS,
  PRICE_TYPES,
  STAGE_ROUTE,
  TIFS_DOCUMENTED,
} from './contract.js';

/**
 * Last-line guards (S5.2a), applied by the transport immediately before bytes
 * leave the process, after all mapping. They don't trust the mapper: each one
 * re-checks the parsed request body. A tripped guard means nothing is sent.
 */

export class SilexxGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SilexxGuardError';
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Depth-first search for a key anywhere in a JSON value. */
function containsKey(v: unknown, key: string): boolean {
  if (Array.isArray(v)) return v.some((x) => containsKey(x, key));
  if (!isObject(v)) return false;
  return Object.keys(v).some((k) => k === key || containsKey(v[k], key));
}

/** True when any string anywhere in the value equals `needle` (case-insensitive). */
function containsString(v: unknown, needle: string): boolean {
  if (typeof v === 'string') return v.trim().toUpperCase() === needle;
  if (Array.isArray(v)) return v.some((x) => containsString(x, needle));
  return isObject(v) && Object.values(v).some((x) => containsString(x, needle));
}

const isPrice = (v: unknown): boolean =>
  isObject(v) && Object.keys(v).length === 1 && typeof v['value'] === 'number' && Number.isFinite(v['value']) && v['value'] > 0;

/**
 * A CreateOrder body may go out only if: route is exactly "STAGE"; "MANUAL"
 * appears nowhere; `parent_ord_id` appears nowhere; every key and enum value is
 * documented.
 */
export function assertCreateOrderSendable(body: unknown): void {
  if (!isObject(body)) throw new SilexxGuardError('CreateOrder body is not an object.');
  if (containsKey(body, PARENT_ORDER_FIELD)) {
    throw new SilexxGuardError(`${PARENT_ORDER_FIELD} is never sent: it would route a staged order.`);
  }
  if (containsString(body, MANUAL_ROUTE)) throw new SilexxGuardError('MANUAL is never sent: it marks an order as executed elsewhere.');
  if (body['route'] !== STAGE_ROUTE) throw new SilexxGuardError('CreateOrder route must be exactly STAGE.');

  for (const k of Object.keys(body)) {
    if (!(CREATE_ORDER_FIELDS as readonly string[]).includes(k)) throw new SilexxGuardError(`Undocumented CreateOrder field: ${k}.`);
  }
  for (const k of CREATE_ORDER_REQUIRED) {
    if (body[k] === undefined) throw new SilexxGuardError(`CreateOrder is missing ${k}.`);
  }
  const oneOf = (k: string, allowed: readonly string[]) => {
    if (typeof body[k] !== 'string' || !allowed.includes(body[k] as string)) throw new SilexxGuardError(`CreateOrder ${k} is not a documented value.`);
  };
  oneOf('ord_type', ORD_TYPES);
  oneOf('side', ['SIDE_BUY', 'SIDE_SELL']);
  oneOf('tif', TIFS_DOCUMENTED);
  oneOf('position_effect', POSITION_EFFECTS);
  oneOf('price_type', PRICE_TYPES);
  if (!Number.isSafeInteger(body['account_id']) || (body['account_id'] as number) <= 0) throw new SilexxGuardError('CreateOrder account_id is invalid.');
  if (!Number.isSafeInteger(body['qty']) || (body['qty'] as number) <= 0) throw new SilexxGuardError('CreateOrder qty is invalid.');
  const sym = body['symbol'];
  if (!isObject(sym) || Object.keys(sym).length !== 1 || typeof sym['value'] !== 'string' || sym['value'] === '') {
    throw new SilexxGuardError('CreateOrder symbol must be {"value": "<ticker>"}.');
  }
  for (const k of ['price', 'aux_price']) {
    if (body[k] !== undefined && !isPrice(body[k])) throw new SilexxGuardError(`CreateOrder ${k} must be {"value": <positive number>}.`);
  }
  const t = body['ord_type'];
  const needsPrice = t === 'ORD_TYPE_LIMIT' || t === 'ORD_TYPE_STOP_LIMIT';
  const needsAux = t === 'ORD_TYPE_STOP' || t === 'ORD_TYPE_STOP_LIMIT';
  if (needsPrice !== (body['price'] !== undefined) || needsAux !== (body['aux_price'] !== undefined)) {
    throw new SilexxGuardError('CreateOrder prices do not fit its order type.');
  }
}

/** The URL about to be called must still be on the allowlist for the current mode and lock. */
export function assertHostAllowed(url: string, mode: SilexxMode, liveUnlocked: boolean): void {
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    throw new SilexxGuardError('Refusing a malformed Silexx URL.');
  }
  const refusal = hostRefusal(mode, classifyHost(host), liveUnlocked);
  if (refusal) throw new SilexxGuardError(`Refusing to send: ${refusal}.`);
}
