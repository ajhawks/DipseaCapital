/**
 * Spoken numbers and price idioms → digits (S2.2).
 *
 * Works on a token list and rewrites each run of number words into one digit
 * token. It only converts what has one reading; anything it can't read with
 * certainty is left as words or as separate numbers, so a later step asks
 * instead of guessing (INV-4).
 *
 *   "two hundred fifty"        → 250        "fifteen hundred"      → 1500
 *   "a thousand", "a dozen"    → 1000, 12   "one fifty" (idiom)    → 150
 *   "one ninety five fifty"    → 195.50     "four ten"             → 410
 *   "ninety five and a quarter"→ 95.25      "twelve dollars and fifty cents" → 12.50
 *   "one ninety five point five" → 195.5    "1,500" / "$42.10"     → 1500 / 42.10
 */

const ONES: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000 };
const FRACTIONS: Record<string, number> = { quarter: 0.25, half: 0.5, 'three quarters': 0.75 };

/** Words after which a number is a price, not a quantity. */
export const PRICE_CUES = new Set(['at', 'limit', 'stop', 'price', 'of', '@']);

const isNumberWord = (w: string) => w in ONES || w in TENS || w in SCALES;
const isDigits = (w: string) => /^\d+(\.\d+)?$/.test(w);
const lower = (w: string | undefined) => (w ?? '').toLowerCase();

/** A run of number words read as a plain cardinal ("two hundred and fifty"), or undefined. */
function cardinal(words: string[]): number | undefined {
  let total = 0;
  let current = 0;
  let sawAny = false;
  let lastKind: 'none' | 'ones' | 'teen' | 'tens' | 'scale' = 'none';
  for (const w of words) {
    if (w === 'and') {
      if (lastKind !== 'scale') return undefined;
      continue;
    }
    if (w in SCALES) {
      if (lastKind === 'scale' && SCALES[w]! <= 100) return undefined;
      const scale = SCALES[w]!;
      if (scale === 100) current = (current === 0 ? 1 : current) * 100;
      else {
        total += (current === 0 ? 1 : current) * scale;
        current = 0;
      }
      lastKind = 'scale';
    } else if (w in TENS) {
      if (lastKind === 'ones' || lastKind === 'teen' || lastKind === 'tens') return undefined;
      current += TENS[w]!;
      lastKind = 'tens';
    } else if (w in ONES) {
      const v = ONES[w]!;
      if (w === 'oh') return undefined;
      if (lastKind === 'ones' || lastKind === 'teen') return undefined;
      if (lastKind === 'tens' && v >= 10) return undefined;
      current += v;
      lastKind = v >= 10 ? 'teen' : 'ones';
    } else {
      return undefined;
    }
    sawAny = true;
  }
  return sawAny ? total + current : undefined;
}

/**
 * Split a run with no scale words into spoken groups below 100:
 * "one ninety five fifty" → [1, 95, 50]; "four ten" → [4, 10].
 */
function groups(words: string[]): number[] | undefined {
  const out: number[] = [];
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    if (w in TENS) {
      const next = words[i + 1];
      if (next !== undefined && next in ONES && ONES[next]! > 0 && ONES[next]! < 10 && next !== 'oh') {
        out.push(TENS[w]! + ONES[next]!);
        i += 2;
      } else {
        out.push(TENS[w]!);
        i += 1;
      }
    } else if (w === 'oh' && words[i + 1] !== undefined && words[i + 1]! in ONES) {
      // "four oh five" → [4, 05]
      out.push(ONES[words[i + 1]!]!);
      i += 2;
    } else if (w in ONES) {
      out.push(ONES[w]!);
      i += 1;
    } else {
      return undefined;
    }
  }
  return out;
}

/**
 * Read a run of number words. `priceContext` allows the two-pair price idiom
 * ("twelve fifty" → 12.50); outside a price it stays two numbers.
 * Returns the digit strings to emit in place of the run.
 */
function readRun(words: string[], priceContext: boolean): string[] | undefined {
  if (words.some((w) => w in SCALES) || words.includes('and')) {
    const v = cardinal(words);
    return v === undefined ? undefined : [String(v)];
  }
  const g = groups(words);
  if (!g || g.length === 0) return undefined;
  if (g.length === 1) return [String(g[0])];
  // Idiom: a single digit then a two-digit group is hundreds: "one fifty" = 150,
  // "four ten" = 410, "one ninety five" = 195. A further two-digit group is cents.
  const [a, b, c, ...rest] = g as [number, number, number | undefined, ...number[]];
  if (a >= 1 && a <= 9 && b >= 10 && b <= 99 && words[0] !== 'oh') {
    const whole = a * 100 + b;
    if (c === undefined) return [String(whole)];
    if (rest.length === 0 && c >= 0 && c <= 99 && priceContext) return [`${whole}.${String(c).padStart(2, '0')}`];
    return undefined;
  }
  // Two two-digit groups in a price: "twelve fifty" = 12.50, "forty two ten" = 42.10.
  if (g.length === 2 && a >= 10 && b >= 10 && priceContext) return [`${a}.${String(b).padStart(2, '0')}`];
  // Anything else stays as separate numbers so nothing is merged by guesswork.
  return g.map(String);
}

function formatMoney(whole: number, cents: number): string {
  return cents === 0 ? String(whole) : `${whole}.${String(cents).padStart(2, '0')}`;
}

/**
 * Rewrite number words in a token list. Tokens are compared lowercased; the
 * returned list holds digits where number words were.
 */
export function normalizeNumbers(tokens: readonly string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    const w = lower(tok);

    // "$42.10", "1,500", "42.10$"
    const money = /^\$?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?\$?$/.exec(tok);
    if (money && /[\d]/.test(tok)) {
      let digits = tok.replace(/[$,]/g, '');
      if (tok.startsWith('$') && out.at(-1) !== 'at') out.push('at');
      // "2 thousand", "1.5 million"
      const scale = SCALES[lower(tokens[i + 1])];
      if (scale !== undefined && scale >= 1000) {
        digits = String(Math.round(Number(digits) * scale));
        i++;
      }
      // "95 dollars" / "95 bucks" is a price.
      const unit = lower(tokens[i + 1]);
      if (unit === 'dollars' || unit === 'dollar' || unit === 'bucks') {
        if (!PRICE_CUES.has(lower(out.at(-1))) && out.at(-1) !== 'at') out.push('at');
        out.push(digits);
        i += 2;
        continue;
      }
      out.push(digits);
      i++;
      continue;
    }

    // "a dozen", "a hundred", "a thousand"
    if ((w === 'a' || w === 'an') && lower(tokens[i + 1]) === 'dozen') {
      out.push('12');
      i += 2;
      continue;
    }
    if (w === 'dozen' && out.length > 0 && isDigits(out.at(-1)!)) {
      out.push(String(Number(out.pop()) * 12));
      i++;
      continue;
    }
    const startsWithA = (w === 'a' || w === 'an') && (lower(tokens[i + 1]) === 'hundred' || lower(tokens[i + 1]) === 'thousand');
    if (!isNumberWord(w) && !startsWithA) {
      out.push(tok);
      i++;
      continue;
    }

    // Collect the run of number words ("and" allowed inside a cardinal).
    let j = startsWithA ? i + 1 : i;
    const words: string[] = startsWithA ? ['one'] : [];
    while (j < tokens.length) {
      const x = lower(tokens[j]);
      if (isNumberWord(x)) {
        words.push(x);
        j++;
      } else if (x === 'and' && isNumberWord(lower(tokens[j + 1])) && words.some((y) => y in SCALES) && !(lower(tokens[j + 1]) in SCALES)) {
        words.push('and');
        j++;
      } else {
        break;
      }
    }

    const prev = lower(out.at(-1));
    const next = lower(tokens[j]);
    const priceContext =
      PRICE_CUES.has(prev) || next === 'dollars' || next === 'dollar' || next === 'bucks' || next === 'point' || next === 'and';
    let emitted = readRun(words, priceContext);
    if (!emitted) {
      // Unreadable: keep the original words so nothing is silently invented.
      for (let k = i; k < j; k++) out.push(tokens[k]!);
      i = j;
      continue;
    }

    // Price suffixes on a single value: "point five", "and a quarter", "dollars and fifty cents".
    if (emitted.length === 1) {
      let value = emitted[0]!;
      let k = j;
      const kw = (n: number) => lower(tokens[k + n]);
      if (kw(0) === 'point') {
        const digits: string[] = [];
        let m = k + 1;
        while (m < tokens.length && lower(tokens[m]) in ONES && ONES[lower(tokens[m])]! < 10) {
          digits.push(String(ONES[lower(tokens[m])]));
          m++;
        }
        if (digits.length > 0 && !value.includes('.')) {
          value = `${value}.${digits.join('')}`;
          k = m;
        }
      } else if (kw(0) === 'and' && (kw(1) === 'a' || kw(1) === 'one') && (kw(2) === 'quarter' || kw(2) === 'half')) {
        value = String(Number(value) + FRACTIONS[kw(2)]!);
        k += 3;
      } else if (kw(0) === 'and' && kw(1) === 'three' && (kw(2) === 'quarters' || kw(2) === 'quarter')) {
        value = String(Number(value) + 0.75);
        k += 3;
      } else if (kw(0) === 'dollars' || kw(0) === 'dollar' || kw(0) === 'bucks') {
        k += 1;
        // "... dollars and twenty five cents" / "... dollars twenty five"
        let m = k;
        if (lower(tokens[m]) === 'and') m++;
        const centWords: string[] = [];
        while (m < tokens.length && (lower(tokens[m]) in ONES || lower(tokens[m]) in TENS)) {
          centWords.push(lower(tokens[m]));
          m++;
        }
        const cents = centWords.length ? cardinal(centWords) : undefined;
        if (cents !== undefined && cents < 100 && (lower(tokens[m]) === 'cents' || lower(tokens[m]) === 'cent')) {
          value = formatMoney(Number(value), cents);
          k = m + 1;
        } else if (cents !== undefined && cents < 100 && centWords.length > 0 && lower(tokens[k]) !== 'and') {
          value = formatMoney(Number(value), cents);
          k = m;
        }
      }
      if (k !== j) {
        if (!PRICE_CUES.has(prev)) out.push('at');
        emitted = [value];
        j = k;
      } else if (kw(0) === 'cents' || kw(0) === 'cent') {
        // "fifty cents" alone
        if (Number(value) < 100) {
          if (!PRICE_CUES.has(prev)) out.push('at');
          emitted = [`0.${value.padStart(2, '0')}`];
          j = k + 1;
        }
      }
    }

    out.push(...emitted);
    i = j;
  }
  return out;
}
