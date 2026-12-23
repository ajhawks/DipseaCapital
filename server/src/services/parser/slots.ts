import type { OrderSide, SymbolCandidate } from '@silexx/shared';
import { findSymbolMentions } from '../symbols/symbolTable.js';
import { findSideMentions } from './sideLexicon.js';

/**
 * Tags the order fields in a normalized token list: which words are the side,
 * the quantity, a price, the symbol, the order type. Used by the correction
 * rewrite (normalize) and the deterministic parser.
 */

export type SlotKind = 'side' | 'quantity' | 'price' | 'symbol' | 'orderType';

export interface Slot {
  kind: SlotKind;
  /** Token range [start, end). */
  start: number;
  end: number;
  /** Start including lead-in words ("at", "with a limit of", "shares of"). */
  leadStart: number;
  side?: OrderSide;
  number?: number;
  /** True when a number's role was signalled ("at 195", "100 shares"), false when inferred. */
  explicit?: boolean;
  orderType?: 'MARKET' | 'LIMIT' | 'STOP';
  candidates?: SymbolCandidate[];
  text: string;
}

const NUMBER_RE = /^\d+(\.\d+)?$/;
const PRICE_LEAD = new Set(['at', 'limit', 'stop', 'price', '@', 'loss']);
const LEAD_WORDS = new Set(['at', 'the', 'a', 'an', 'with', 'on', 'of', 'for', 'limit', 'price', 'shares', 'share', 'stop', 'loss']);

const low = (t: string | undefined) => (t ?? '').toLowerCase();

function leadStart(tokens: readonly string[], start: number, allowed: ReadonlySet<string>): number {
  let s = start;
  while (s > 0 && allowed.has(low(tokens[s - 1]))) s--;
  return s;
}

export function tagSlots(tokens: readonly string[]): Slot[] {
  const slots: Slot[] = [];
  const taken = new Set<number>();
  const take = (slot: Slot) => {
    for (let k = slot.start; k < slot.end; k++) taken.add(k);
    slots.push(slot);
  };

  for (const m of findSideMentions(tokens)) {
    take({ kind: 'side', start: m.start, end: m.end, leadStart: m.start, side: m.side, text: m.phrase });
  }

  // Order-type words.
  for (let i = 0; i < tokens.length; i++) {
    if (taken.has(i)) continue;
    const w = low(tokens[i]);
    let orderType: Slot['orderType'];
    let end = i + 1;
    if (w === 'market') orderType = 'MARKET';
    else if (w === 'limit') orderType = 'LIMIT';
    else if (w === 'stop') {
      orderType = 'STOP';
      if (low(tokens[i + 1]) === 'loss') end = i + 2;
    }
    if (!orderType) continue;
    if (low(tokens[end]) === 'order' || (orderType === 'MARKET' && low(tokens[end]) === 'price')) end++;
    const lead = leadStart(tokens, i, new Set(['at', 'the', 'a', 'an', 'with', 'on', 'put', 'in']));
    take({ kind: 'orderType', start: i, end, leadStart: lead, orderType, text: tokens.slice(i, end).join(' ') });
  }

  // Numbers: price when signalled ("at", "limit", "stop", a decimal), else quantity.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (taken.has(i) || !NUMBER_RE.test(t)) continue;
    const n = Number(t);
    const next = low(tokens[i + 1]);
    let p = i - 1;
    while (p >= 0 && ['a', 'the', 'of', 'to', 'is', 'be', 'set'].includes(low(tokens[p]))) p--;
    const prevCue = p >= 0 && PRICE_LEAD.has(low(tokens[p]));
    const followedByShares = next === 'shares' || next === 'share' || next === 'shs';
    let kind: SlotKind;
    let explicit: boolean;
    if (followedByShares) {
      kind = 'quantity';
      explicit = true;
    } else if (prevCue || t.includes('.')) {
      kind = 'price';
      explicit = true;
    } else {
      kind = 'quantity';
      explicit = false;
    }
    const lead = kind === 'price' ? leadStart(tokens, i, LEAD_WORDS) : i;
    take({ kind, start: i, end: i + 1, leadStart: lead, number: n, explicit, text: t });
  }

  for (const m of findSymbolMentions(tokens)) {
    let overlaps = false;
    for (let k = m.start; k < m.end; k++) if (taken.has(k)) overlaps = true;
    if (overlaps) continue;
    take({
      kind: 'symbol',
      start: m.start,
      end: m.end,
      leadStart: leadStart(tokens, m.start, new Set(['of', 'shares', 'share'])),
      candidates: m.candidates,
      text: m.text,
    });
  }

  return slots.sort((a, b) => a.start - b.start);
}
