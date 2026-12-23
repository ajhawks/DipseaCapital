import type { OrderSide } from '@silexx/shared';

/**
 * The side lexicon (S2.3): the only place that decides BUY vs SELL.
 *
 * Code, not the model, reads the side from these verbs. The LLM's opinion of the
 * side is only used as a cross-check: if it disagrees, the trader is asked
 * (DESIGN_DOC "If the deterministic side lexicon and LLM disagree, do not create
 * a draft"). A side with no verb from this list is never assumed.
 *
 * Phrases are matched longest first, so "get rid of" is SELL, not "get" = BUY.
 */
const PHRASES: readonly (readonly [string, OrderSide])[] = [
  // buy
  ['buy', 'BUY'],
  ['buying', 'BUY'],
  ['purchase', 'BUY'],
  ['pick up', 'BUY'],
  ['grab', 'BUY'],
  ['get me', 'BUY'],
  ['add', 'BUY'],
  ['go long', 'BUY'],
  ['get long', 'BUY'],
  ['load up on', 'BUY'],
  ['load up', 'BUY'],
  ['take', 'BUY'],
  ['buy to cover', 'BUY'],
  ['cover', 'BUY'],
  ['acquire', 'BUY'],
  ['scoop up', 'BUY'],
  // sell
  ['sell', 'SELL'],
  ['selling', 'SELL'],
  ['sell off', 'SELL'],
  ['sell short', 'SELL'],
  ['unload', 'SELL'],
  ['dump', 'SELL'],
  ['dump out of', 'SELL'],
  ['get rid of', 'SELL'],
  ['short', 'SELL'],
  ['go short', 'SELL'],
  ['offload', 'SELL'],
  ['take profit on', 'SELL'],
  ['take profits on', 'SELL'],
  ['take profit', 'SELL'],
  ['take profits', 'SELL'],
];
// Deliberately absent: "exit", "get out of", "liquidate", "trim", "close". They mean
// sell for a long position but buy for a short one, so the side must be asked.


const BY_LENGTH = [...PHRASES]
  .map(([p, side]) => [p.split(' '), side] as const)
  .sort((a, b) => b[0].length - a[0].length);

export interface SideMention {
  start: number;
  end: number;
  phrase: string;
  side: OrderSide;
}

/** Every side phrase in a (lowercased-on-compare) token list, longest match first. */
export function findSideMentions(tokens: readonly string[]): SideMention[] {
  const out: SideMention[] = [];
  let i = 0;
  while (i < tokens.length) {
    let hit: SideMention | undefined;
    for (const [words, side] of BY_LENGTH) {
      if (i + words.length > tokens.length) continue;
      if (words.every((w, k) => tokens[i + k]!.toLowerCase() === w)) {
        hit = { start: i, end: i + words.length, phrase: words.join(' '), side };
        break;
      }
    }
    if (hit) {
      out.push(hit);
      i = hit.end;
    } else {
      i++;
    }
  }
  return out;
}

/** Side by the lexicon: one side, `conflict` if both are spoken, or undefined if none. */
export function lexiconSide(tokens: readonly string[]): OrderSide | 'conflict' | undefined {
  const sides = new Set(findSideMentions(tokens).map((m) => m.side));
  if (sides.size === 0) return undefined;
  if (sides.size > 1) return 'conflict';
  return [...sides][0];
}
