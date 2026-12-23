import { tagSlots, type Slot } from '../parser/slots.js';
import { findSymbolMentions } from '../symbols/symbolTable.js';
import { normalizeNumbers } from './numbers.js';

/**
 * Deterministic normalization (S2.2), the first pipeline step. Turns what was
 * spoken into a clean, predictable form before anything tries to read an order:
 *
 *   1. filler words removed            "um okay so buy uh 60"   → "buy 60"
 *   2. spelled tickers joined          "A A P L"                → "AAPL"
 *   3. spoken numbers and price idioms "one ninety five fifty"  → "195.50"
 *   4. self-corrections applied        "buy 100 at 195, make that 194" → "buy 100 at 194"
 *
 * A correction replaces only the field it corrects; every other field keeps what
 * was said first (DESIGN_DOC "the last clear correction applies only to the field
 * corrected"). Nothing here invents a value: what can't be read stays as words.
 */

export interface Normalized {
  /** The normalized utterance, single-spaced. */
  text: string;
  tokens: string[];
  /** Which steps changed something (for tracing, never the words themselves). */
  applied: ('filler' | 'spelled_ticker' | 'numbers' | 'correction')[];
}

// ── 1. tokens ────────────────────────────────────────────────────────────────

const TOKEN_RE = /\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\$?\d+(?:\.\d+)?|[a-z]+(?:'[a-z]+)?|[,;:!?{}"@]/gi;

export function tokenize(input: string): string[] {
  const cleaned = input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    // "coca-cola", "stop-loss", "a-a-p-l" → separate words
    .replace(/([a-z])-(?=[a-z])/gi, '$1 ');
  return cleaned.match(TOKEN_RE) ?? [];
}

// ── 2. fillers ───────────────────────────────────────────────────────────────

const FILLER_PHRASES: readonly string[][] = [
  ['okay', 'so'],
  ['ok', 'so'],
  ['you', 'know'],
  ['let', 'me', 'see'],
  ["let's", 'see'],
  ['i', 'guess'],
  ['kind', 'of'],
  ['sort', 'of'],
];
const FILLER_WORDS = new Set([
  'um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'hmm', 'hm', 'mm', 'mhm',
  'okay', 'ok', 'so', 'yeah', 'yep', 'alright', 'basically', 'like', 'well',
]);
/** "like" is a filler except after these ("I'd like to buy"). */
const LIKE_KEEPERS = new Set(["i'd", 'id', 'would', 'i', 'we', 'you', "we'd", "you'd"]);

function removeFillers(tokens: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const phrase = FILLER_PHRASES.find((p) => p.every((w, k) => (tokens[i + k] ?? '').toLowerCase() === w));
    if (phrase) {
      i += phrase.length;
      continue;
    }
    const w = tokens[i]!.toLowerCase();
    if (FILLER_WORDS.has(w) && !(w === 'like' && LIKE_KEEPERS.has((out.at(-1) ?? '').toLowerCase()))) {
      i++;
      continue;
    }
    out.push(tokens[i]!);
    i++;
  }
  return out;
}

// ── 3. spelled tickers ───────────────────────────────────────────────────────

function joinSpelledTickers(tokens: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    let j = i;
    while (j < tokens.length && /^[a-z]$/i.test(tokens[j]!)) j++;
    const run = tokens.slice(i, j);
    if (run.length >= 2) {
      const joined = run.join('').toUpperCase();
      const known = findSymbolMentions([joined]).length === 1;
      // Join when it spells a known ticker, or is long enough not to be stray letters.
      // "J P Morgan" → "JP Morgan" (an alias) is handled by the known-mention check below.
      const withNext = tokens[j] ? findSymbolMentions([`${joined} ${tokens[j]}`]).length === 1 : false;
      if (known || withNext || run.length >= 3) {
        out.push(joined);
        i = j;
        continue;
      }
    }
    out.push(tokens[i]!);
    i++;
  }
  return out;
}

// ── 4. corrections ───────────────────────────────────────────────────────────

const MARKERS: readonly string[][] = [
  ['actually', 'make', 'that'],
  ['actually', 'make', 'it'],
  ['no', 'no', 'wait'],
  ['no', 'wait'],
  ['wait', 'no'],
  ['no', 'sorry'],
  ['sorry', 'no'],
  ['sorry', 'i', 'mean'],
  ['no', 'i', 'mean'],
  ['scratch', 'that'],
  ['make', 'that'],
  ['make', 'it'],
  ['change', 'that', 'to'],
  ['change', 'it', 'to'],
  ['i', 'mean'],
  ['i', 'meant'],
  ['or', 'rather'],
  ['correction'],
  ['actually'],
  ['sorry'],
  ['rather'],
  ['no', 'no'],
  ['no'],
  ['wait'],
].sort((a, b) => b.length - a.length);

function markerAt(tokens: readonly string[], i: number): number {
  for (const m of MARKERS) {
    if (m.every((w, k) => (tokens[i + k] ?? '').toLowerCase() === w)) return m.length;
  }
  return 0;
}

/** Split at correction markers: [first, correction1, correction2, ...]. */
function splitAtMarkers(tokens: readonly string[]): string[][] {
  const segments: string[][] = [[]];
  let i = 0;
  while (i < tokens.length) {
    const n = markerAt(tokens, i);
    if (n > 0) {
      segments.push([]);
      i += n;
      continue;
    }
    segments.at(-1)!.push(tokens[i]!);
    i++;
  }
  return segments.map((s) => s.filter((t) => t !== ','));
}

const isNumberSlot = (s: Slot) => s.kind === 'quantity' || s.kind === 'price';

/**
 * Apply one correction to what came before it. The correction's first field says
 * what is being corrected; that field is replaced in place, and fields the
 * correction doesn't mention are kept.
 */
function applyCorrection(before: string[], correction: string[]): string[] | undefined {
  const slotsB = tagSlots(before);
  const slotsA = tagSlots(correction);
  if (slotsA.length === 0) return undefined; // "no wait, never mind": not a field correction
  if (slotsB.length === 0) return correction; // "sorry, buy 100 Apple": nothing to correct yet

  const first = { ...slotsA[0]! };
  // A bare number ("make that 194") corrects whichever number was said last.
  if (isNumberSlot(first) && !first.explicit) {
    const lastNumber = [...slotsB].reverse().find(isNumberSlot);
    if (lastNumber) first.kind = lastNumber.kind;
  }
  const kindsA = new Set(slotsA.map((s, i) => (i === 0 ? first.kind : s.kind)));
  const target = [...slotsB].reverse().find((s) => s.kind === first.kind);
  if (!target) return [...before, ...correction];

  const keepStart = first.kind === 'price' ? target.start : target.leadStart;
  // Keep the lead-in ("at") unless the correction brings its own.
  const correctionHasLead = first.kind === 'price' && first.leadStart < first.start;
  const head = before.slice(0, correctionHasLead ? target.leadStart : keepStart);
  const tail: string[] = [];
  for (const s of slotsB) {
    if (s.start < target.end || kindsA.has(s.kind)) continue;
    tail.push(...before.slice(s.leadStart, s.end));
  }
  // Words between the corrected field and the next field ("shares of") stay too.
  const out = [...head, ...correction, ...tail];
  return out.filter((t, i) => i === 0 || t.toLowerCase() !== out[i - 1]!.toLowerCase() || /^\d/.test(t));
}

function applyCorrections(tokens: string[]): { tokens: string[]; changed: boolean } {
  const segments = splitAtMarkers(tokens);
  if (segments.length === 1) return { tokens: segments[0]!, changed: false };
  let current = segments[0]!;
  let changed = false;
  for (const seg of segments.slice(1)) {
    const next = applyCorrection(current, seg);
    if (next === undefined) {
      // Not a field correction: keep everything as said, marker words dropped.
      current = [...current, ...seg];
    } else {
      current = next;
    }
    changed = true;
  }
  return { tokens: current, changed };
}

// ── pipeline ─────────────────────────────────────────────────────────────────

export function normalizeTranscript(transcript: string): Normalized {
  const applied: Normalized['applied'] = [];
  const raw = tokenize(transcript);

  let tokens = removeFillers(raw);
  if (tokens.length !== raw.length) applied.push('filler');

  const joined = joinSpelledTickers(tokens);
  if (joined.length !== tokens.length) applied.push('spelled_ticker');
  tokens = joined;

  const numbered = normalizeNumbers(tokens);
  if (numbered.join(' ') !== tokens.join(' ')) applied.push('numbers');
  tokens = numbered;

  const corrected = applyCorrections(tokens);
  if (corrected.changed) applied.push('correction');
  tokens = corrected.tokens.filter((t) => !/^[,;:!?]$/.test(t));

  return { text: tokens.join(' '), tokens, applied };
}
