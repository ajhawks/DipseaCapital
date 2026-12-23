import type { Clarification, OrderDraft, OrderSide, ParsedOrder, Refusal } from '@silexx/shared';
import { extractWithLlm, LlmMalformedError, LlmUnavailableError, type LlmOrder } from '../nlp/index.js';
import { normalizeTranscript } from '../normalize/index.js';
import { resolveSymbol } from '../symbols/symbolTable.js';
import { ParseError } from './ParseError.js';
import { lexiconSide } from './sideLexicon.js';

/**
 * The one parse entry point (S2.1). The `/api/parse` route and the eval runner both
 * call `parseUtterance`, so the eval measures exactly what traders get.
 */

/** How the outcome was reached: `rule` = deterministic code alone, `llm` = the model was called. */
export type ParsePath = 'rule' | 'llm';

/** Extra facts for the audit log. Never the transcript text (D6). */
export type ParseAudit = Record<string, string | number | boolean>;

export type ParseOutcome =
  | { kind: 'order'; order: ParsedOrder; path: ParsePath }
  | { kind: 'clarification'; clarification: Clarification; path: ParsePath; audit?: ParseAudit }
  | { kind: 'refusal'; refusal: Refusal; path: ParsePath; audit?: ParseAudit; malformed?: boolean };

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

const DEFAULT_MIN_CONFIDENCE = 0.6;

/** Turn the model's reading into an order; the side comes from the lexicon (S2.3). */
function toOrder(llm: LlmOrder, side: ParsedOrder['side'], symbolOverride: string | undefined): ParsedOrder {
  const spokenSymbol = llm.symbol ?? '';
  const missingFields: (keyof OrderDraft)[] = [];
  if (side === undefined) missingFields.push('side');
  if (llm.quantity === undefined) missingFields.push('quantity');
  if (spokenSymbol.length === 0) missingFields.push('symbol');
  if (llm.orderType === undefined) missingFields.push('orderType');
  else if (llm.orderType === 'LIMIT' && llm.limitPrice === undefined) missingFields.push('limitPrice');
  else if (llm.orderType === 'STOP' && llm.stopPrice === undefined) missingFields.push('stopPrice');
  if (missingFields.length > 0) {
    throw new ParseError('MISSING_FIELDS', `Missing required fields: ${missingFields.join(', ')}.`, missingFields);
  }
  const resolvedSymbol =
    symbolOverride !== undefined && symbolOverride.trim().length > 0
      ? symbolOverride.trim().toUpperCase()
      : resolveSymbol(spokenSymbol).symbol;
  // The missing-field guard above makes these present.
  return {
    side: side as OrderSide,
    quantity: llm.quantity as number,
    rawSymbol: spokenSymbol,
    resolvedSymbol,
    orderType: llm.orderType as NonNullable<LlmOrder['orderType']>,
    assetClass: 'EQUITY',
    confidence: llm.confidence,
    ...(llm.orderType === 'LIMIT' ? { limitPrice: llm.limitPrice as number } : {}),
    ...(llm.orderType === 'STOP' ? { stopPrice: llm.stopPrice as number } : {}),
  };
}

export async function parseUtterance(transcript: string, symbolOverride?: string): Promise<ParseOutcome> {
  // S2.2: normalize first (fillers, spelled tickers, spoken numbers, corrections), so
  // the scope checks and the model see one clean, corrected utterance.
  const normalized = normalizeTranscript(transcript);
  const refusal = coreScopeRefusal(normalized.text);
  if (refusal) return { kind: 'refusal', refusal, path: 'rule' };

  let llm: LlmOrder;
  try {
    llm = await extractWithLlm(normalized.text);
  } catch (err) {
    if (err instanceof LlmUnavailableError) throw new ParserUnavailableError();
    if (err instanceof LlmMalformedError) {
      return {
        kind: 'refusal',
        refusal: { code: 'PARSE_FAILED', message: 'Could not understand the order. Please rephrase.' },
        path: 'llm',
        audit: { reason: 'LLM_MALFORMED_OUTPUT' },
        malformed: true,
      };
    }
    throw err;
  }

  const minConfidence = Number(process.env['LLM_MIN_CONFIDENCE'] ?? DEFAULT_MIN_CONFIDENCE);
  if (llm.confidence < (Number.isFinite(minConfidence) ? minConfidence : DEFAULT_MIN_CONFIDENCE)) {
    return {
      kind: 'refusal',
      refusal: { code: 'PARSE_FAILED', message: 'Not confident enough in the interpretation. Please repeat the order.' },
      path: 'llm',
      audit: { reason: 'LOW_MODEL_CONFIDENCE' },
    };
  }

  // S2.3: code decides the side from the verb lexicon. The model's side is only a
  // cross-check; if it disagrees, ask the trader and audit it. Never pick one.
  const lexSide = lexiconSide(normalized.tokens);
  if (lexSide === 'conflict' || (lexSide !== undefined && llm.side !== undefined && llm.side !== lexSide)) {
    return {
      kind: 'clarification',
      clarification: {
        code: 'LOW_CONFIDENCE',
        message: 'I am not certain whether this is a buy or a sell. Please say buy or sell.',
        missingFields: ['side'],
      },
      path: 'llm',
      audit: { reason: 'SIDE_CONFLICT', lexiconSide: lexSide, llmSide: llm.side ?? 'none' },
    };
  }

  try {
    return { kind: 'order', order: toOrder(llm, lexSide, symbolOverride), path: 'llm' };
  } catch (err) {
    if (!(err instanceof ParseError)) throw err;
    return fromParseError(err, 'llm');
  }
}
