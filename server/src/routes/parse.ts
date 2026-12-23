import { Router } from 'express';
import type {
  ApiError,
  OrderFields,
  ParsedOrder,
  ParseRequest,
  ParseResponse,
} from '@silexx/shared';
import { parseRateLimiter } from '../middleware/rateLimiter.js';
import { sha256 } from '../services/audit/chain.js';
import { createDrafts } from '../services/drafts/draftService.js';
import { parseUtterance, ParserUnavailableError, type ParseOutcome } from '../services/parser/index.js';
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
  if (parsed.timeInForce !== undefined) fields.timeInForce = parsed.timeInForce;
  return fields;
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
      outcome = await parseUtterance(transcript, symbolOverride);
    } catch (err) {
      if (!(err instanceof ParserUnavailableError)) throw err;
      // The approved local model is down: fail safely, never fall back to another provider.
      const body: ApiError = { error: 'The parsing service is unavailable. Your existing drafts are unaffected.', code: 'PARSER_UNAVAILABLE' };
      res.status(503).json(body);
      return;
    }

    if (outcome.kind === 'refusal') {
      const { refusal, audit } = outcome;
      response.refusals.push(refusal);
      await store.transaction((tx) =>
        tx.audit({ userId, event: 'PARSE_REFUSAL', data: { code: refusal.code, path: outcome.path, ...(audit ?? {}) } }),
      );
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
