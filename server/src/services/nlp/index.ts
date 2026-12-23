import type { OrderSide, OrderType } from '@silexx/shared';

/**
 * The LLM step of the parse pipeline (docs/adr/001-local-llm-nlp.md).
 *
 * Calls the approved local, OpenAI-compatible model (Ollama `llama3.1:8b` by
 * default) in JSON mode and returns the fields the model read. It decides nothing on its own: the pipeline checks every field
 * against the transcript, takes the side from the lexicon, and resolves the
 * symbol. Reached only when deterministic parsing can't settle the order.
 *
 * There is no fallback: if this model can't be reached, parsing is unavailable
 * (INV-10). Config is read from the repo-root .env.
 */

const DEFAULT_BASE_URL = 'http://localhost:11434/v1';
const DEFAULT_MODEL = 'llama3.1:8b';
const DEFAULT_TIMEOUT_MS = 15_000;

const SYSTEM_PROMPT = `You extract structured stock order tickets from a trader's spoken instruction.
Return ONLY a JSON object with these fields:
  "side": "BUY" | "SELL"                     (required)
  "quantity": integer number of shares        (required)
  "symbol": the ticker OR spoken company name  (required, as heard)
  "orderType": "MARKET" | "LIMIT" | "STOP"     (required)
  "limitPrice": number                         (only for LIMIT)
  "stopPrice": number                          (only for STOP)
  "confidence": number between 0 and 1         (your confidence in the extraction)
Rules:
- Do not invent values. If a field was not clearly stated, use null for that field.
- "side" must come from an explicit buying word (buy, purchase, grab, pick up, get, add)
  or selling word (sell, unload, dump, get rid of). If the instruction states neither,
  "side" MUST be null — never assume a direction. A statement like "100 shares of AAPL
  at 195" has side null.
- Never guess a ticker; put the company name exactly as spoken in "symbol".
- "at market"/"at the market" means MARKET. "at <price>" means LIMIT with that limitPrice.
  A stop or stop-loss means STOP with that stopPrice.
- Convert spoken numbers to digits ("two hundred" -> 200).
- Output the JSON object and nothing else.

Examples:
Input: "buy 100 shares of AAPL at 195.50"
Output: {"side":"BUY","quantity":100,"symbol":"AAPL","orderType":"LIMIT","limitPrice":195.50,"stopPrice":null,"confidence":0.98}
Input: "unload two hundred Tesla at the market"
Output: {"side":"SELL","quantity":200,"symbol":"Tesla","orderType":"MARKET","limitPrice":null,"stopPrice":null,"confidence":0.95}
Input: "100 shares of AAPL at 195"
Output: {"side":null,"quantity":100,"symbol":"AAPL","orderType":"LIMIT","limitPrice":195,"stopPrice":null,"confidence":0.9}
Input: "buy some Apple at market"
Output: {"side":"BUY","quantity":null,"symbol":"Apple","orderType":"MARKET","limitPrice":null,"stopPrice":null,"confidence":0.9}
Input: "can you sell 20 shares of Intel at 42.10 for me"
Output: {"side":"SELL","quantity":20,"symbol":"Intel","orderType":"LIMIT","limitPrice":42.10,"stopPrice":null,"confidence":0.95}`;

/** What the model read. Absent = the model said null. */
export interface LlmOrder {
  side?: OrderSide;
  quantity?: number;
  symbol?: string;
  orderType?: Exclude<OrderType, 'STOP_LIMIT'>;
  limitPrice?: number;
  stopPrice?: number;
  confidence: number;
}

/** The model could not be reached, timed out or returned an HTTP error. */
export class LlmUnavailableError extends Error {
  constructor(reason: string) {
    super(`NLP service ${reason}.`);
    this.name = 'LlmUnavailableError';
  }
}

/** The model answered, but not with an object matching ORDER_SCHEMA. */
export class LlmMalformedError extends Error {
  constructor(reason: string) {
    super(`NLP service returned malformed output: ${reason}.`);
    this.name = 'LlmMalformedError';
  }
}

function num(env: string | undefined, fallback: number): number {
  const n = env !== undefined ? Number(env) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function llmConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    baseUrl: env['LLM_BASE_URL'] ?? DEFAULT_BASE_URL,
    model: env['LLM_MODEL'] ?? DEFAULT_MODEL,
    timeoutMs: num(env['LLM_TIMEOUT_MS'], DEFAULT_TIMEOUT_MS),
  };
}

/** Read a decoded reply; a missing field counts as null. */
export function readReply(value: unknown): LlmOrder {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new LlmMalformedError('not an object');
  const o = value as Record<string, unknown>;
  const get = (k: keyof LlmOrder) => (o[k] === undefined ? null : o[k]);
  const out: LlmOrder = { confidence: 1 };
  const side = get('side');
  if (typeof side === 'string' && (side.toUpperCase() === 'BUY' || side.toUpperCase() === 'SELL')) {
    out.side = side.toUpperCase() as OrderSide;
  }
  const q = typeof get('quantity') === 'string' ? Number(String(get('quantity')).replace(/,/g, '')) : get('quantity');
  if (typeof q === 'number' && Number.isInteger(q) && q > 0) out.quantity = q;
  const sym = get('symbol');
  if (typeof sym === 'string' && sym.trim()) out.symbol = sym.trim();
  const t = get('orderType');
  if (typeof t === 'string' && ['MARKET', 'LIMIT', 'STOP'].includes(t.toUpperCase())) {
    out.orderType = t.toUpperCase() as LlmOrder['orderType'] & string;
  }
  for (const key of ['limitPrice', 'stopPrice'] as const) {
    const v = typeof get(key) === 'string' ? Number(get(key)) : get(key);
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[key] = v;
  }
  const c = get('confidence');
  if (typeof c === 'number' && Number.isFinite(c)) out.confidence = c;
  return out;
}

/** Ask the local model to read the (already normalized) transcript. */
export async function extractWithLlm(text: string): Promise<LlmOrder> {
  const { baseUrl, model, timeoutMs } = llmConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: text },
        ],
      }),
      signal: controller.signal,
    });
  } catch (err) {
    throw new LlmUnavailableError(err instanceof Error && err.name === 'AbortError' ? 'timed out' : 'unreachable');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) throw new LlmUnavailableError(`returned HTTP ${res.status}`);

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new LlmMalformedError('response is not JSON');
  }
  const content = (payload as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new LlmMalformedError('no content');

  let decoded: unknown;
  try {
    decoded = JSON.parse(content);
  } catch {
    throw new LlmMalformedError('content is not JSON');
  }
  return readReply(decoded);
}
