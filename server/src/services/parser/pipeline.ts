import type { Clarification, ParsedOrder, Refusal } from '@silexx/shared';
import { interpretWithNLP } from '../nlp/index.js';
import { normalizeTranscript } from '../normalize/index.js';
import { ParseError } from './ParseError.js';

/**
 * The one parse entry point (S2.1). The `/api/parse` route and the eval runner both
 * call `parseUtterance`, so the eval measures exactly what traders get.
 */

/** How the outcome was reached: `rule` = deterministic code alone, `llm` = the model was called. */
export type ParsePath = 'rule' | 'llm';

export type ParseOutcome =
  | { kind: 'order'; order: ParsedOrder; path: ParsePath }
  | { kind: 'clarification'; clarification: Clarification; path: ParsePath; audit?: Record<string, unknown> }
  | { kind: 'refusal'; refusal: Refusal; path: ParsePath };

/** The approved local model can't be reached. Never answered by another provider (ADR 001, INV-10). */
export class ParserUnavailableError extends Error {
  constructor(message = 'The parsing service is unavailable.') {
    super(message);
    this.name = 'ParserUnavailableError';
  }
}

// Core scope (IMPLEMENTATION_PLAN §3): one equity order per utterance. These checks
// refuse out-of-scope input up front so nothing is part-parsed or silently dropped.
const OPTIONS_RE = /\b(calls?|puts?|strike|expir\w*|contracts?|options?)\b/i;
const SIDE_WORD_RE = /\b(buy|sell|purchase|unload|dump|short|cover)\b/gi;
const CORRECTION_RE = /\b(no wait|make that|actually|i mean|scratch that|correction)\b/i;

export function coreScopeRefusal(transcript: string): Refusal | undefined {
  if (OPTIONS_RE.test(transcript)) {
    return { code: 'OPTIONS_UNSUPPORTED', message: 'Options orders are not supported yet. Nothing was drafted.' };
  }
  const sideWords = transcript.match(SIDE_WORD_RE) ?? [];
  if (sideWords.length > 1 && !CORRECTION_RE.test(transcript)) {
    return {
      code: 'MULTI_ORDER_UNSUPPORTED',
      message: `This sounds like more than one order (heard: ${sideWords.join(', ')}). Enter one order at a time. Nothing was drafted.`,
    };
  }
  return undefined;
}

function fromParseError(err: ParseError, path: ParsePath): ParseOutcome {
  if (err.code === 'PARSE_FAILED') {
    return { kind: 'refusal', refusal: { code: 'PARSE_FAILED', message: err.message }, path };
  }
  const clarification: Clarification = { code: err.code, message: err.message };
  if (err.missingFields) clarification.missingFields = err.missingFields.map(String);
  if (err.candidates) clarification.candidates = err.candidates;
  return { kind: 'clarification', clarification, path };
}

export async function parseUtterance(transcript: string, symbolOverride?: string): Promise<ParseOutcome> {
  // S2.2: normalize first (fillers, spelled tickers, spoken numbers, corrections), so
  // the scope checks and the model see one clean, corrected utterance.
  const normalized = normalizeTranscript(transcript);
  const refusal = coreScopeRefusal(normalized.text);
  if (refusal) return { kind: 'refusal', refusal, path: 'rule' };

  try {
    return { kind: 'order', order: await interpretWithNLP(normalized.text, symbolOverride), path: 'llm' };
  } catch (err) {
    if (!(err instanceof ParseError)) throw err;
    if (err.code === 'PARSE_FAILED' && /NLP service/.test(err.message)) throw new ParserUnavailableError();
    return fromParseError(err, 'llm');
  }
}
