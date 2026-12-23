import { Router } from 'express';
import type {
  ApiError,
  Clarification,
  OrderFields,
  ParsedOrder,
  ParseRequest,
  ParseResponse,
} from '@silexx/shared';
import { parseRateLimiter } from '../middleware/rateLimiter.js';
import { sha256 } from '../services/audit/chain.js';
import { createDrafts } from '../services/drafts/draftService.js';
import { ParseError, parseTranscript } from '../services/parser/index.js';
import { coreScopeRefusal, parseUtterance, ParserUnavailableError, type ParseOutcome } from '../services/parser/pipeline.js';
import { getStore } from '../services/store/store.js';

const router = Router();

function isParseRequest(body: unknown): body is ParseRequest {
  return (
    typeof body === 'object' &&
    body !== null &&
    'transcript' in body &&
    typeof (body as { transcript: unknown }).transcript === 'string'
  );
}

// Required fields are guaranteed by the parsers: they throw ParseError otherwise.
function toFields(parsed: ParsedOrder): OrderFields {
  const fields: OrderFields = {
    side: parsed.side as OrderFields['side'],
    quantity: parsed.quantity as number,
    symbol: (parsed.resolvedSymbol ?? parsed.rawSymbol) as string,
    orderType: parsed.orderType as OrderFields['orderType'],
    assetClass: parsed.assetClass ?? 'EQUITY',
  };
  if (parsed.limitPrice !== undefined) fields.limitPrice = parsed.limitPrice;
  if (parsed.stopPrice !== undefined) fields.stopPrice = parsed.stopPrice;
  return fields;
}

// Legacy rigid parser, used while ENABLE_NLP is off (removed in S2.4).
function regexOutcome(transcript: string): ParseOutcome {
  const refusal = coreScopeRefusal(transcript);
  if (refusal) return { kind: 'refusal', refusal, path: 'rule' };
  try {
    return { kind: 'order', order: parseTranscript(transcript), path: 'rule' };
  } catch (err) {
    if (!(err instanceof ParseError)) throw err;
    if (err.code === 'PARSE_FAILED') return { kind: 'refusal', refusal: { code: 'PARSE_FAILED', message: err.message }, path: 'rule' };
    const c: Clarification = { code: err.code, message: err.message };
    if (err.missingFields) c.missingFields = err.missingFields.map(String);
    if (err.candidates) c.candidates = err.candidates;
    return { kind: 'clarification', clarification: c, path: 'rule' };
  }
}

router.post('/', parseRateLimiter, async (req, res, next): Promise<void> => {
  const userId = req.userId as string;

  if (!isParseRequest(req.body) || req.body.transcript.trim().length === 0) {
    const body: ApiError = { error: 'transcript is required and must be a non-empty string', code: 'INVALID_REQUEST' };
    res.status(400).json(body);
    return;
  }

  const { transcript, symbolOverride } = req.body;
  const store = getStore();
  const response: ParseResponse = { drafts: [], clarifications: [], refusals: [] };
  const transcriptMeta = { transcriptSha256: sha256(transcript), transcriptLength: transcript.length };

  try {
    await store.transaction((tx) => tx.audit({ userId, event: 'PARSE_REQUEST', data: transcriptMeta }));

    let outcome: ParseOutcome;
    try {
      outcome = process.env['ENABLE_NLP'] === 'true' ? await parseUtterance(transcript, symbolOverride) : regexOutcome(transcript);
    } catch (err) {
      if (!(err instanceof ParserUnavailableError)) throw err;
      // The approved local model is down: fail safely, never fall back to another provider.
      const body: ApiError = { error: 'The parsing service is unavailable. Your existing drafts are unaffected.', code: 'PARSER_UNAVAILABLE' };
      res.status(503).json(body);
      return;
    }

    if (outcome.kind === 'refusal') {
      const { refusal } = outcome;
      response.refusals.push(refusal);
      await store.transaction((tx) => tx.audit({ userId, event: 'PARSE_REFUSAL', data: { code: refusal.code, path: outcome.path } }));
      res.json(response);
      return;
    }
    if (outcome.kind === 'clarification') {
      const { clarification, audit } = outcome;
      response.clarifications.push(clarification);
      await store.transaction((tx) =>
        tx.audit({ userId, event: 'PARSE_CLARIFICATION', data: { code: clarification.code, path: outcome.path, ...(audit ?? {}) } }),
      );
      res.json(response);
      return;
    }

    const parsed = outcome.order;
    const fields = toFields(parsed);
    response.drafts = await createDrafts(userId, [{ fields, rawSymbol: parsed.rawSymbol ?? fields.symbol, transcript }]);
    res.json(response);
  } catch (err) {
    next(err);
  }
});

export default router;
