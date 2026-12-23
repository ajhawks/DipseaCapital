import type { SymbolCandidate } from '@silexx/shared';
import { ParseError } from '../parser/ParseError.js';

/**
 * Static, in-repo symbol seed table (see docs/adr/002-static-symbol-resolution.md).
 *
 * Maps spoken company names / aliases to tickers. Intentionally offline and
 * deterministic — this is the seam where a real symbology API can later drop in
 * without changing callers. `resolveSymbol` is used only on the NLP path; the
 * regex parser keeps its identity mapping.
 */

interface SymbolEntry {
  symbol: string;
  name: string;
  /** Lowercased spoken forms that resolve to this ticker. */
  aliases: string[];
}

const SYMBOLS: SymbolEntry[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', aliases: ['apple'] },
  { symbol: 'MSFT', name: 'Microsoft Corporation', aliases: ['microsoft'] },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', aliases: ['alphabet', 'google'] },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', aliases: ['amazon'] },
  { symbol: 'TSLA', name: 'Tesla Inc.', aliases: ['tesla'] },
  { symbol: 'META', name: 'Meta Platforms Inc.', aliases: ['meta', 'facebook'] },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', aliases: ['nvidia'] },
  { symbol: 'NFLX', name: 'Netflix Inc.', aliases: ['netflix'] },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', aliases: ['jpmorgan', 'jp morgan', 'chase'] },
  { symbol: 'BAC', name: 'Bank of America Corporation', aliases: ['bank of america'] },
  { symbol: 'WMT', name: 'Walmart Inc.', aliases: ['walmart'] },
  { symbol: 'DIS', name: 'The Walt Disney Company', aliases: ['disney', 'walt disney'] },
  { symbol: 'KO', name: 'The Coca-Cola Company', aliases: ['coca cola', 'coca-cola', 'coke'] },
  { symbol: 'INTC', name: 'Intel Corporation', aliases: ['intel'] },
  { symbol: 'AMD', name: 'Advanced Micro Devices Inc.', aliases: ['amd', 'advanced micro devices'] },
  { symbol: 'BA', name: 'The Boeing Company', aliases: ['boeing'] },
  { symbol: 'DAL', name: 'Delta Air Lines Inc.', aliases: ['delta', 'delta air lines', 'delta airlines'] },

  // Intentional ambiguity: "United" maps to both an airline and a health insurer.
  { symbol: 'UAL', name: 'United Airlines Holdings Inc.', aliases: ['united', 'united airlines'] },
  { symbol: 'UNH', name: 'UnitedHealth Group Inc.', aliases: ['united', 'unitedhealth', 'united health'] },

  // Intentional ambiguity: "American" maps to both an airline and an express company.
  { symbol: 'AAL', name: 'American Airlines Group Inc.', aliases: ['american', 'american airlines'] },
  { symbol: 'AXP', name: 'American Express Company', aliases: ['american', 'american express', 'amex'] },
];

const KNOWN_TICKERS = new Set(SYMBOLS.map((e) => e.symbol));

/** Lowercased alias → list of matching candidates. */
const ALIAS_INDEX = new Map<string, SymbolCandidate[]>();
for (const entry of SYMBOLS) {
  const candidate: SymbolCandidate = { symbol: entry.symbol, name: entry.name };
  for (const alias of entry.aliases) {
    const key = normalize(alias);
    const existing = ALIAS_INDEX.get(key);
    if (existing) existing.push(candidate);
    else ALIAS_INDEX.set(key, [candidate]);
  }
}

/** Lowercase, collapse whitespace, strip surrounding punctuation. */
function normalize(input: string): string {
  return input
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ResolveResult {
  /** The resolved ticker. */
  symbol: string;
}

/**
 * Resolve a spoken symbol or company name to a ticker.
 *
 * - A clean, known ticker passes through.
 * - A single name/alias match resolves to its ticker.
 * - A name matching several tickers throws AMBIGUOUS_SYMBOL WITH candidates.
 * - No match throws AMBIGUOUS_SYMBOL without candidates.
 */
export function resolveSymbol(spoken: string): ResolveResult {
  const raw = spoken.trim();

  // Clean ticker: 1-5 letters that we recognise.
  const upper = raw.toUpperCase();
  if (/^[A-Z]{1,5}$/.test(upper) && KNOWN_TICKERS.has(upper)) {
    return { symbol: upper };
  }

  const matches = ALIAS_INDEX.get(normalize(raw));

  if (!matches || matches.length === 0) {
    // "Did you mean": close spellings become choices for the trader, never a silent fix.
    const suggestions = suggestSymbols(raw);
    if (suggestions.length > 0) {
      throw new ParseError(
        'AMBIGUOUS_SYMBOL',
        `"${raw}" is not a known symbol. Did you mean ${suggestions.map((c) => c.symbol).join(' or ')}? Choose one, or say the order again.`,
        undefined,
        suggestions,
      );
    }
    throw new ParseError(
      'AMBIGUOUS_SYMBOL',
      `Could not resolve "${raw}" to a known ticker symbol.`,
    );
  }

  // Dedupe by ticker (an alias like "united" can list the same symbol once each).
  const unique = dedupeBySymbol(matches);

  if (unique.length === 1) {
    return { symbol: unique[0]!.symbol };
  }

  throw new ParseError(
    'AMBIGUOUS_SYMBOL',
    `"${raw}" is ambiguous — please choose a ticker.`,
    undefined,
    unique,
  );
}

function dedupeBySymbol(candidates: SymbolCandidate[]): SymbolCandidate[] {
  const seen = new Set<string>();
  const out: SymbolCandidate[] = [];
  for (const c of candidates) {
    if (seen.has(c.symbol)) continue;
    seen.add(c.symbol);
    out.push(c);
  }
  return out;
}

// ── "Did you mean" (Phase 6) ─────────────────────────────────────────────────

/** Optimal string alignment distance: edits, plus swapping two adjacent letters. */
function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, d[i - 2]![j - 2]! + 1);
      }
      d[i]![j] = best;
    }
  }
  return d[a.length]![b.length]!;
}

/** How many edits a spoken form may be from a known one and still be suggested. */
function maxEdits(length: number): number {
  if (length < 3) return 0; // "AB" is one edit from too many things to be useful
  if (length <= 6) return 1;
  return 2;
}

/**
 * Known symbols spelled close to an unrecognised one ("AAPLE" → AAPL, "Microsfot" →
 * MSFT). Only ever offered as choices; the caller must not pick one on its own.
 */
export function suggestSymbols(spoken: string, limit = 3): SymbolCandidate[] {
  const key = normalize(spoken).replace(/[^a-z0-9 ]/g, '');
  const compact = key.replace(/ /g, '');
  const budget = maxEdits(compact.length);
  if (budget === 0) return [];
  const scored: { candidate: SymbolCandidate; distance: number }[] = [];
  for (const entry of SYMBOLS) {
    const forms = [entry.symbol.toLowerCase(), ...entry.aliases.map((a) => normalize(a))];
    let best = Infinity;
    for (const form of forms) {
      best = Math.min(best, editDistance(key, form), editDistance(compact, form.replace(/ /g, '')));
    }
    if (best <= budget) scored.push({ candidate: { symbol: entry.symbol, name: entry.name }, distance: best });
  }
  scored.sort((a, b) => a.distance - b.distance || a.candidate.symbol.localeCompare(b.candidate.symbol));
  return dedupeBySymbol(scored.map((s) => s.candidate)).slice(0, limit);
}

// ── Mentions in a sentence (used by the deterministic parser) ────────────────

export interface SymbolMention {
  /** Token index range [start, end) in the tokens passed in. */
  start: number;
  end: number;
  /** The words as spoken. */
  text: string;
  /** One candidate = resolved; several = ambiguous. */
  candidates: SymbolCandidate[];
}

const MAX_ALIAS_WORDS = Math.max(...[...ALIAS_INDEX.keys()].map((k) => k.split(' ').length));

/**
 * Every known ticker or company name in a token list, longest match first
 * ("bank of america" beats nothing; "united airlines" beats "united").
 */
export function findSymbolMentions(tokens: readonly string[]): SymbolMention[] {
  const out: SymbolMention[] = [];
  let i = 0;
  while (i < tokens.length) {
    let found: SymbolMention | undefined;
    for (let n = Math.min(MAX_ALIAS_WORDS, tokens.length - i); n >= 1 && !found; n--) {
      const words = tokens.slice(i, i + n);
      const key = normalize(words.join(' ').replace(/-/g, ' '));
      const byAlias = ALIAS_INDEX.get(key) ?? ALIAS_INDEX.get(normalize(words.join(' ')));
      if (byAlias) {
        found = { start: i, end: i + n, text: words.join(' '), candidates: dedupeBySymbol(byAlias) };
      } else if (n === 1 && /^[a-z]{1,5}$/i.test(words[0]!) && KNOWN_TICKERS.has(words[0]!.toUpperCase())) {
        const entry = SYMBOLS.find((e) => e.symbol === words[0]!.toUpperCase())!;
        found = { start: i, end: i + 1, text: words[0]!, candidates: [{ symbol: entry.symbol, name: entry.name }] };
      }
    }
    if (found) {
      out.push(found);
      i = found.end;
    } else {
      i++;
    }
  }
  return out;
}
