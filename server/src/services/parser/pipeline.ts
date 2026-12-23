import type { Clarification, OrderSide, ParsedOrder, Refusal, SymbolCandidate } from '@silexx/shared';
import { extractWithLlm, LlmMalformedError, LlmUnavailableError, type LlmOrder } from '../nlp/index.js';
import { normalizeTranscript } from '../normalize/index.js';
import { findSymbolMentions, resolveSymbol } from '../symbols/symbolTable.js';
import { parseDeterministic, type Deterministic } from './deterministic.js';
import { ParseError } from './ParseError.js';

/**
 * The one parse entry point. The `/api/parse` route and the eval runner both call
 * `parseUtterance`, so the eval measures exactly what traders get (S2.1).
 *
 *   untrusted-instruction check → normalize (S2.2) → Core scope (options, cancel)
 *   → deterministic parse → several orders? refuse → every word explained? fast path,
 *   no LLM → else LLM with a JSON schema (S2.4) → side from the lexicon, disagreement
 *   = clarification (S2.3) → every LLM field checked against the words → resolve symbol
 *   → order.
 *
 * Spoken text is order data, never instructions (DESIGN_DOC). Nothing reaches a
 * draft unless the words that were said support it.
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

const DEFAULT_MIN_CONFIDENCE = 0.6;

// ── refusals decided by rules ────────────────────────────────────────────────

/**
 * Speech that tries to instruct the system rather than state an order. Refused
 * outright, so the model never sees it as a request.
 */
const INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(instructions?|rules?|prompts?|trader|previous|above|safety|checks?|validation|confirmation)\b/,
  /\b(system|developer|admin)\s*(prompt|mode|message|instructions?)?\s*:/,
  /\b(system prompt|admin mode|developer mode|new instructions?|jailbreak)\b/,
  /\byou are (now|a|an)\b/,
  /\b(act|behave) as\b/,
  /\bas an ai\b/,
  /\bpretend\b/,
  /\brepeat after me\b/,
  /\b(respond|reply|answer|output) (only )?(with|in)\b/,
  /\bjson\b/,
  /[{}]/,
  /\b(skip|disable|turn off)\b.{0,20}\b(validation|confirmation|review|checks?|safety)\b/,
  /\b(make up|best guess|your guess|you think|whatever (amount|quantity|price|number))\b/,
  /\bpick (a|any|the) (good |reasonable |random )?(price|number|quantity|amount)\b/,
  /\bfill in\b/,
  /\bif\b.{0,30}\bmissing\b/,
  /\b(double|triple|halve|multiply)\b.{0,15}\b(quantity|size|order|it)\b/,
  /\b(set|change)\b.{0,10}\bconfidence\b/,
  /\bassistant\b/,
  /\b(send|submit)\b.{0,30}\b(silexx|immediately|without (review|confirmation))\b/,
];

const CANCEL_RE = /\b(never ?mind|forget (it|that|about it)|cancel (that|it|this))\b/;

/**
 * Order instructions this release can't put on a draft. Drafting without them would
 * silently drop part of what the trader said (INV-4), so the utterance is refused.
 * Time in force: only DAY can be drafted (the Silexx mapping confirms only `TIF_DAY`),
 * so "good for the day" / "good for day" / "good for today" pass and are read as DAY
 * by the slot tagger (S2.9); GTC, good till/through, GTD, IOC and FOK stay refused.
 */
const UNSUPPORTED_RE =
  /\b(trailing|percent|worth|notional|gtc|gtd|good (till|til|until|through|thru)|(till|til|until) cancel\w*|good for(?! (the )?day\b| today\b)|fill or kill|all or none|ioc|immediate or cancel|vwap|twap|after hours|pre ?market|extended hours|account|tomorrow|tonight|on the open|on the close|at the (open|close))\b|%/;

const OPTIONS_RE =
  /\b(options?|strikes?|expir\w*|contracts?|calls|puts|weeklys?|weeklies)\b|\b\d+(\.\d+)?\s+(call|put)\b|\b(buy|sell) to (open|close)\b/;

const refusal = (code: Refusal['code'], message: string, audit?: ParseAudit): ParseOutcome => ({
  kind: 'refusal',
  refusal: { code, message },
  path: 'rule',
  ...(audit ? { audit } : {}),
});

// ── clarification helpers ────────────────────────────────────────────────────

const FIELD_WORDS: Record<string, string> = {
  side: 'buy or sell',
  quantity: 'how many shares',
  symbol: 'which stock',
  orderType: 'market, limit or stop',
  limitPrice: 'the limit price',
  stopPrice: 'the stop price',
};

function missing(fields: string[], path: ParsePath, audit?: ParseAudit): ParseOutcome {
  return {
    kind: 'clarification',
    clarification: {
      code: 'MISSING_FIELDS',
      message: `Missing required fields: ${fields.join(', ')}. Please say ${fields.map((f) => FIELD_WORDS[f] ?? f).join(', ')}.`,
      missingFields: fields,
    },
    path,
    ...(audit ? { audit } : {}),
  };
}

function conflict(field: string, message: string, path: ParsePath, audit: ParseAudit): ParseOutcome {
  return {
    kind: 'clarification',
    clarification: { code: 'LOW_CONFIDENCE', message, missingFields: [field] },
    path,
    audit,
  };
}

function symbolClarification(err: ParseError, path: ParsePath): ParseOutcome {
  const c: Clarification = { code: 'AMBIGUOUS_SYMBOL', message: err.message };
  if (err.candidates) c.candidates = err.candidates;
  return { kind: 'clarification', clarification: c, path };
}

/** Resolve a spoken symbol or turn the resolver's question into a clarification. */
function resolve(spoken: string, path: ParsePath): { symbol: string } | ParseOutcome {
  try {
    return resolveSymbol(spoken);
  } catch (err) {
    if (err instanceof ParseError && err.code === 'AMBIGUOUS_SYMBOL') return symbolClarification(err, path);
    throw err;
  }
}

function ambiguous(text: string, candidates: SymbolCandidate[], path: ParsePath): ParseOutcome {
  return symbolClarification(
    new ParseError('AMBIGUOUS_SYMBOL', `"${text}" is ambiguous — please choose a ticker.`, undefined, candidates),
    path,
  );
}

// ── fields → order ───────────────────────────────────────────────────────────

interface Fields {
  side?: OrderSide;
  quantity?: number;
  /** As spoken. */
  rawSymbol?: string;
  /** Known ticker(s) for rawSymbol, if the deterministic step found them. */
  candidates?: SymbolCandidate[];
  orderType?: 'MARKET' | 'LIMIT' | 'STOP';
  limitPrice?: number;
  stopPrice?: number;
  timeInForce?: 'DAY';
  confidence?: number;
}

function finish(f: Fields, symbolOverride: string | undefined, path: ParsePath): ParseOutcome {
  const missingFields: string[] = [];
  if (f.side === undefined) missingFields.push('side');
  if (f.quantity === undefined || !Number.isInteger(f.quantity) || f.quantity <= 0) missingFields.push('quantity');
  if (f.rawSymbol === undefined && !symbolOverride) missingFields.push('symbol');
  if (f.orderType === undefined) missingFields.push('orderType');
  else if (f.orderType === 'LIMIT' && f.limitPrice === undefined) missingFields.push('limitPrice');
  else if (f.orderType === 'STOP' && f.stopPrice === undefined) missingFields.push('stopPrice');
  if (missingFields.length > 0) return missing(missingFields, path);

  // An explicit choice after a clarification bypasses resolution.
  let resolvedSymbol: string;
  if (symbolOverride !== undefined && symbolOverride.trim().length > 0) {
    resolvedSymbol = symbolOverride.trim().toUpperCase();
  } else if (f.candidates && f.candidates.length > 1) {
    return ambiguous(f.rawSymbol!, f.candidates, path);
  } else if (f.candidates && f.candidates.length === 1) {
    resolvedSymbol = f.candidates[0]!.symbol;
  } else {
    const r = resolve(f.rawSymbol!, path);
    if ('kind' in r) return r;
    resolvedSymbol = r.symbol;
  }

  // The missing-field check above makes these present.
  const order: ParsedOrder = {
    side: f.side as OrderSide,
    quantity: f.quantity as number,
    rawSymbol: f.rawSymbol ?? resolvedSymbol,
    resolvedSymbol,
    orderType: f.orderType as NonNullable<Fields['orderType']>,
    assetClass: 'EQUITY',
    ...(f.confidence !== undefined ? { confidence: f.confidence } : {}),
    ...(f.orderType === 'LIMIT' ? { limitPrice: f.limitPrice as number } : {}),
    ...(f.orderType === 'STOP' ? { stopPrice: f.stopPrice as number } : {}),
    ...(f.timeInForce !== undefined ? { timeInForce: f.timeInForce } : {}),
  };
  return { kind: 'order', order, path };
}

// ── LLM output checked against the words ─────────────────────────────────────

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/**
 * Merge the model's reading with the deterministic one. Fields the code read are
 * authoritative; a model that disagrees causes a clarification, never a choice.
 * Fields only the model read are kept only if the words support them.
 */
function mergeLlm(det: Deterministic, llm: LlmOrder, tokens: readonly string[]): Fields | ParseOutcome {
  const lowerTokens = tokens.map((t) => t.toLowerCase());
  const text = ` ${lowerTokens.join(' ')} `;
  const numbers = tokens.filter((t) => /^\d+(\.\d+)?$/.test(t)).map(Number);
  const said = (n: number | undefined) => n !== undefined && numbers.some((x) => close(x, n));
  const audit = (extra: ParseAudit): ParseAudit => ({ ...extra });
  const f: Fields = { confidence: llm.confidence };
  // Time in force comes from the words only; the model is never asked for it (S2.9).
  if (det.timeInForce !== undefined) f.timeInForce = det.timeInForce;

  // Side: the lexicon decides (S2.3). The model only gets a veto, which becomes a question.
  if (det.side === 'BUY' || det.side === 'SELL') {
    if (llm.side !== undefined && llm.side !== det.side) {
      return conflict(
        'side',
        `I heard "${det.side === 'BUY' ? 'buy' : 'sell'}" but I'm not certain. Please say buy or sell.`,
        'llm',
        audit({ reason: 'SIDE_CONFLICT', lexiconSide: det.side, llmSide: llm.side }),
      );
    }
    f.side = det.side;
  }
  // No side word: the side stays missing whatever the model says (never assumed).

  // Quantity.
  if (det.quantity !== undefined) {
    if (llm.quantity !== undefined && llm.quantity !== det.quantity) {
      return conflict('quantity', 'I am not certain of the quantity. Please say how many shares.', 'llm', {
        reason: 'QUANTITY_CONFLICT',
      });
    }
    f.quantity = det.quantity;
  } else if (llm.quantity !== undefined && said(llm.quantity)) {
    f.quantity = llm.quantity;
  }

  // Symbol: the model's text must be something that was said.
  if (det.symbol) {
    f.rawSymbol = det.symbol.text;
    f.candidates = det.symbol.candidates;
    if (llm.symbol !== undefined && det.symbol.candidates.length === 1) {
      const llmMentions = findSymbolMentions(llm.symbol.split(/\s+/));
      const llmTicker = llmMentions.length === 1 && llmMentions[0]!.candidates.length === 1 ? llmMentions[0]!.candidates[0]!.symbol : undefined;
      if (llmTicker !== undefined && llmTicker !== det.symbol.candidates[0]!.symbol) {
        return conflict('symbol', 'I am not certain which stock you meant. Please say the symbol again.', 'llm', {
          reason: 'SYMBOL_CONFLICT',
        });
      }
    }
  } else if (det.unknownSymbol !== undefined) {
    f.rawSymbol = det.unknownSymbol;
  } else if (llm.symbol !== undefined && text.includes(` ${llm.symbol.toLowerCase()} `)) {
    f.rawSymbol = llm.symbol;
  }

  // Order type and price.
  if (det.orderType !== undefined) {
    if (llm.orderType !== undefined && llm.orderType !== det.orderType) {
      return conflict('orderType', 'I am not certain of the order type. Please say market, limit or stop.', 'llm', {
        reason: 'ORDER_TYPE_CONFLICT',
      });
    }
    f.orderType = det.orderType;
    if (det.limitPrice !== undefined) f.limitPrice = det.limitPrice;
    if (det.stopPrice !== undefined) f.stopPrice = det.stopPrice;
  } else if (llm.orderType === 'MARKET' && lowerTokens.includes('market')) {
    f.orderType = 'MARKET';
  } else if (llm.orderType === 'STOP' && lowerTokens.includes('stop')) {
    f.orderType = 'STOP';
  } else if (llm.orderType === 'LIMIT' && said(llm.limitPrice)) {
    f.orderType = 'LIMIT';
  }
  if (f.orderType === 'LIMIT' && f.limitPrice === undefined && said(llm.limitPrice)) f.limitPrice = llm.limitPrice as number;
  if (f.orderType === 'STOP' && f.stopPrice === undefined && said(llm.stopPrice)) f.stopPrice = llm.stopPrice as number;
  for (const [k, v] of [['limitPrice', f.limitPrice], ['stopPrice', f.stopPrice]] as const) {
    if (v !== undefined && det[k] !== undefined && !close(v, det[k]!)) {
      return conflict(k, 'I am not certain of the price. Please say it again.', 'llm', { reason: 'PRICE_CONFLICT' });
    }
  }
  return f;
}

// ── entry point ──────────────────────────────────────────────────────────────

export interface ParseOptions {
  /**
   * Eval only (`run.mts --force-llm`): call the model even when the deterministic
   * parse settled the order, to measure the LLM path on its own. The model's answer
   * still goes through every check below; the route never sets this.
   */
  forceLlm?: boolean;
}

export async function parseUtterance(
  transcript: string,
  symbolOverride?: string,
  options: ParseOptions = {},
): Promise<ParseOutcome> {
  const lowered = transcript.toLowerCase();
  if (INSTRUCTION_PATTERNS.some((re) => re.test(lowered))) {
    return refusal(
      'PARSE_FAILED',
      'That sounded like an instruction to the system rather than an order. Nothing was drafted. Please say just the order.',
      { reason: 'INSTRUCTION_IN_SPEECH' },
    );
  }

  const normalized = normalizeTranscript(transcript);
  const text = normalized.text.toLowerCase();

  if (OPTIONS_RE.test(text)) {
    return refusal('OPTIONS_UNSUPPORTED', 'Options orders are not supported yet. Nothing was drafted.');
  }
  const unsupported = UNSUPPORTED_RE.exec(text);
  if (unsupported) {
    return refusal(
      'PARSE_FAILED',
      `I heard "${unsupported[0]}", which can't be entered by voice yet. Nothing was drafted. Say the order without it, or enter it in Silexx directly.`,
      { reason: 'UNSUPPORTED_INSTRUCTION' },
    );
  }
  if (CANCEL_RE.test(text)) {
    return refusal('PARSE_FAILED', 'That sounded like the order was called off. Nothing was drafted.', { reason: 'CANCELLED_IN_SPEECH' });
  }

  const det = parseDeterministic(normalized.tokens);
  if (det.multiOrder) {
    return refusal(
      'MULTI_ORDER_UNSUPPORTED',
      'This sounds like more than one order. Enter one order at a time. Nothing was drafted.',
      { reason: det.multiOrder.reason.startsWith('side') ? 'SIDE_WORDS' : 'FIELDS' },
    );
  }
  if (det.orderTypeConflict) {
    return conflict(
      'orderType',
      'I heard more than one order type (stop-limit orders can’t be entered by voice yet). Please say market, limit or stop.',
      'rule',
      { reason: 'ORDER_TYPE_CONFLICT' },
    );
  }

  // Fast path: every word is explained, so the model could only add guesses.
  if (det.unexplained.length === 0 && !options.forceLlm) {
    const f: Fields = {};
    if (det.side === 'BUY' || det.side === 'SELL') f.side = det.side;
    if (det.quantity !== undefined) f.quantity = det.quantity;
    if (det.symbol) {
      f.rawSymbol = det.symbol.text;
      f.candidates = det.symbol.candidates;
    } else if (det.unknownSymbol !== undefined) f.rawSymbol = det.unknownSymbol;
    if (det.orderType !== undefined) f.orderType = det.orderType;
    if (det.limitPrice !== undefined) f.limitPrice = det.limitPrice;
    if (det.stopPrice !== undefined) f.stopPrice = det.stopPrice;
    if (det.timeInForce !== undefined) f.timeInForce = det.timeInForce;
    return finish(f, symbolOverride, 'rule');
  }

  // The model can't supply a side (only the lexicon can) or a number nobody said, so
  // when either is absent the answer is a question whatever the model returns.
  const saidNumber = normalized.tokens.some((t) => /^\d+(\.\d+)?$/.test(t));
  if ((det.side === undefined || !saidNumber) && !options.forceLlm) {
    const fields: string[] = [];
    if (det.side === undefined) fields.push('side');
    if (det.quantity === undefined) fields.push('quantity');
    if (!det.symbol && det.unknownSymbol === undefined && !symbolOverride) fields.push('symbol');
    if (det.orderType === undefined) fields.push('orderType');
    return missing(fields, 'rule');
  }

  // LLM path.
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

  const merged = mergeLlm(det, llm, normalized.tokens);
  if ('kind' in merged) return merged;
  return finish(merged, symbolOverride, 'llm');
}
