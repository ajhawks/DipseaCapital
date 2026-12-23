import type { OrderSide, SymbolCandidate } from '@silexx/shared';
import { tagSlots, type Slot } from './slots.js';

/**
 * Deterministic parse of a normalized utterance (S2.4, pipeline step 2).
 *
 * Reads each field from tagged words and also reports whether every word was
 * accounted for. Only an utterance where every word is explained may skip the
 * LLM (the fast path); anything else goes to the model, and the fields read
 * here become the cross-check for what the model returns.
 */

/** Words that carry no order information of their own. */
const NEUTRAL = new Set([
  'shares', 'share', 'shs', 'of', 'the', 'a', 'an', 'at', 'for', 'me', 'please', 'could', 'can', 'would',
  'you', 'i', "i'd", 'id', "i'm", 'want', 'wanna', 'to', 'like', "let's", 'lets', 'let', 'go', 'ahead', 'and',
  'order', 'price', 'with', 'on', 'put', 'in', 'my', 'just', 'kindly', 'stock', 'stocks', 'some', 'few',
  'couple', 'is', 'be', 'it', 'we', 'need', 'place', 'enter', 'loss',
]);

export type DetOrderType = 'MARKET' | 'LIMIT' | 'STOP';

export interface Deterministic {
  /** Side from the lexicon; `conflict` when both a buy and a sell word were said. */
  side?: OrderSide | 'conflict';
  quantity?: number;
  /** A known ticker/name: one candidate = resolved, several = ambiguous. */
  symbol?: { text: string; candidates: SymbolCandidate[] };
  /** Words in the symbol position that match nothing known ("Zorblex", "AAPLE"). */
  unknownSymbol?: string;
  orderType?: DetOrderType;
  limitPrice?: number;
  stopPrice?: number;
  /** Time in force, only when it was said (S2.9). DAY is the only one a draft can hold. */
  timeInForce?: 'DAY';
  /** Both "stop" and "limit" (stop-limit), or "market" with a price. */
  orderTypeConflict?: boolean;
  /** More than one side phrase, symbol, quantity or price: several orders in one utterance. */
  multiOrder?: { reason: string };
  /** Words nothing above accounts for. Empty = the parse explains the whole utterance. */
  unexplained: string[];
}

export function parseDeterministic(tokens: readonly string[]): Deterministic {
  const slots = tagSlots(tokens);
  const of = (k: Slot['kind']) => slots.filter((s) => s.kind === k);
  const sides = of('side');
  const quantities = of('quantity');
  const prices = of('price');
  const symbols = of('symbol');
  const types = of('orderType');
  const tifs = of('timeInForce');

  const out: Deterministic = { unexplained: [] };

  const distinctTickers = new Set(symbols.map((s) => (s.candidates ?? []).map((c) => c.symbol).sort().join('|')));
  if (sides.length > 1) out.multiOrder = { reason: `side words: ${sides.map((s) => s.text).join(', ')}` };
  else if (distinctTickers.size > 1) out.multiOrder = { reason: 'more than one symbol' };
  else if (quantities.length > 1) out.multiOrder = { reason: 'more than one quantity' };
  else if (prices.length > 1) out.multiOrder = { reason: 'more than one price' };

  const sideSet = new Set(sides.map((s) => s.side));
  if (sideSet.size > 1) out.side = 'conflict';
  else if (sideSet.size === 1) out.side = [...sideSet][0] as OrderSide;

  if (quantities.length === 1) out.quantity = quantities[0]!.number as number;
  if (symbols.length >= 1 && distinctTickers.size === 1) {
    out.symbol = { text: symbols[0]!.text, candidates: symbols[0]!.candidates ?? [] };
  }

  const typeSet = new Set(types.map((t) => t.orderType));
  const price = prices.length === 1 ? prices[0]!.number : undefined;
  if (typeSet.has('STOP') && typeSet.has('LIMIT')) out.orderTypeConflict = true;
  else if (typeSet.has('MARKET') && (prices.length > 0 || typeSet.size > 1)) out.orderTypeConflict = true;
  else if (typeSet.has('STOP')) {
    out.orderType = 'STOP';
    if (price !== undefined) out.stopPrice = price;
  } else if (typeSet.has('MARKET')) out.orderType = 'MARKET';
  else if (typeSet.has('LIMIT') || prices.length > 0) {
    out.orderType = 'LIMIT';
    if (price !== undefined) out.limitPrice = price;
  }

  if (tifs.length > 0) out.timeInForce = 'DAY';

  // Which words are accounted for?
  const explained = new Array<boolean>(tokens.length).fill(false);
  for (const s of slots) for (let k = s.start; k < s.end; k++) explained[k] = true;
  tokens.forEach((t, k) => {
    if (NEUTRAL.has(t.toLowerCase())) explained[k] = true;
  });

  // No known symbol: the unexplained words in the symbol position are a spoken name
  // we don't know ("buy 100 shares of Zorblex Industries at market").
  if (symbols.length === 0) {
    const runs: [number, number][] = [];
    let k = 0;
    while (k < tokens.length) {
      if (explained[k] || !/^[a-z][a-z'.]*$/i.test(tokens[k]!)) {
        k++;
        continue;
      }
      let e = k;
      while (e < tokens.length && !explained[e] && /^[a-z][a-z'.]*$/i.test(tokens[e]!)) e++;
      runs.push([k, e]);
      k = e;
    }
    if (runs.length === 1) {
      const [s, e] = runs[0]!;
      const before = (tokens[s - 1] ?? '').toLowerCase();
      const prevSlot = slots.find((x) => x.end === s);
      const afterSlot = slots.find((x) => x.start === e || x.leadStart === e);
      const afterWord = (tokens[e] ?? '').toLowerCase();
      const symbolPosition =
        (before === 'of' || prevSlot?.kind === 'quantity' || prevSlot?.kind === 'side') &&
        (e === tokens.length || afterSlot !== undefined || ['shares', 'share', 'at', 'with', 'on', 'limit', 'stop'].includes(afterWord));
      if (symbolPosition && e - s <= 4) {
        out.unknownSymbol = tokens.slice(s, e).join(' ');
        for (let m = s; m < e; m++) explained[m] = true;
      }
    }
  }

  out.unexplained = tokens.filter((_, k) => !explained[k]);
  return out;
}
