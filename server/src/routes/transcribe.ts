import express, { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import type { ApiError, TranscribeResponse } from '@silexx/shared';
import { transcribeRateLimiter } from '../middleware/rateLimiter.js';
import { sha256 } from '../services/audit/chain.js';
import { getStore } from '../services/store/store.js';
import { looksLike, SttUnavailableError, transcribe, wavDurationMs, whisperConfig } from '../services/stt/whisper.js';

/**
 * POST /api/transcribe (S3.6): the request body is the audio clip itself.
 *
 * INV-11: the audio is held in memory only. express.raw buffers it (bounded by
 * MAX_AUDIO_BYTES), it is forwarded to the local whisper.cpp server, and then
 * dropped. It is never written to disk, logged, audited or stored. The audit row
 * records only that a transcription happened (size, duration, latency, outcome)
 * and, like PARSE_REQUEST, a hash and length of the transcript, not its text.
 */

/** 1 MiB: about 32 s of 16 kHz 16-bit mono WAV. The browser stops recording at 30 s. */
export const MAX_AUDIO_BYTES = 1024 * 1024;
export const AUDIO_TYPES = ['audio/wav', 'audio/webm', 'audio/ogg', 'audio/mp4'] as const;
const ALIASES: Record<string, (typeof AUDIO_TYPES)[number]> = { 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav' };

const UNAVAILABLE_MESSAGE = 'Voice transcription is unavailable right now. You can type the order instead.';

function mediaType(header: string | undefined): (typeof AUDIO_TYPES)[number] | undefined {
  const base = (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const t = ALIASES[base] ?? base;
  return (AUDIO_TYPES as readonly string[]).includes(t) ? (t as (typeof AUDIO_TYPES)[number]) : undefined;
}

const fail = (res: express.Response, status: number, code: ApiError['code'], error: string): void => {
  const body: ApiError = { error, code };
  res.status(status).json(body);
};

/** Refuse before reading a byte of the body: wrong type, or a declared length over the cap. */
const precheck: RequestHandler = (req, res, next) => {
  if (!mediaType(req.headers['content-type'])) {
    return fail(res, 415, 'UNSUPPORTED_AUDIO', `Send audio as one of: ${AUDIO_TYPES.join(', ')}.`);
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
    return fail(res, 413, 'AUDIO_TOO_LARGE', 'That recording is too long. Keep voice orders under 30 seconds.');
  }
  next();
};

// In memory only; the parser enforces the cap again while reading (chunked uploads).
const readAudio = express.raw({ type: () => true, limit: MAX_AUDIO_BYTES });

const bodyErrors: ErrorRequestHandler = (err: { type?: string; status?: number }, _req, res, next) => {
  if (err.type === 'entity.too.large') return fail(res, 413, 'AUDIO_TOO_LARGE', 'That recording is too long. Keep voice orders under 30 seconds.');
  if (err.status && err.status >= 400 && err.status < 500) return fail(res, 400, 'INVALID_REQUEST', 'The audio upload could not be read.');
  next(err);
};

const router = Router();

const handle: RequestHandler = async (req, res, next): Promise<void> => {
  const userId = req.userId as string;
  const mime = mediaType(req.headers['content-type']) as (typeof AUDIO_TYPES)[number];
  const audio: unknown = req.body;
  if (!Buffer.isBuffer(audio) || audio.length === 0) return fail(res, 400, 'INVALID_REQUEST', 'No audio was received.');
  if (!looksLike(mime, audio)) return fail(res, 415, 'UNSUPPORTED_AUDIO', 'The upload is not the audio format it claims to be.');

  const meta: Record<string, unknown> = { bytes: audio.length, mimeType: mime };
  const audioMs = mime === 'audio/wav' ? wavDurationMs(audio) : undefined;
  if (audioMs !== undefined) meta['audioMs'] = audioMs;
  const audit = (data: Record<string, unknown>) =>
    getStore().transaction((tx) => tx.audit({ userId, event: 'TRANSCRIPTION', data: { ...meta, ...data } }));

  const started = Date.now();
  try {
    let cfg;
    try {
      cfg = whisperConfig();
    } catch (err) {
      if (!(err instanceof SttUnavailableError)) throw err;
      // eslint-disable-next-line no-console
      console.error(JSON.stringify({ event: 'stt_config_refused', reason: err.reason }));
      await audit({ ok: false, reason: 'not allowed' });
      return fail(res, 503, 'VOICE_UNAVAILABLE', UNAVAILABLE_MESSAGE);
    }
    if (!cfg) {
      await audit({ ok: false, reason: 'not configured' });
      return fail(res, 503, 'VOICE_UNAVAILABLE', UNAVAILABLE_MESSAGE);
    }

    let text: string;
    try {
      text = await transcribe(audio, mime, cfg);
    } catch (err) {
      if (!(err instanceof SttUnavailableError)) throw err;
      const latencyMs = Date.now() - started;
      // eslint-disable-next-line no-console
      console.error(JSON.stringify({ event: 'stt_failed', reason: err.reason, latencyMs }));
      await audit({ ok: false, reason: err.reason, latencyMs });
      return fail(res, 503, 'VOICE_UNAVAILABLE', UNAVAILABLE_MESSAGE);
    }

    const latencyMs = Date.now() - started;
    await audit({ ok: true, latencyMs, transcriptSha256: sha256(text), transcriptLength: text.length });
    const body: TranscribeResponse = { text, latencyMs, ...(audioMs !== undefined ? { audioMs } : {}) };
    res.json(body);
  } catch (err) {
    next(err);
  }
};

router.post('/', transcribeRateLimiter, precheck, readAudio, bodyErrors, handle);

export default router;
