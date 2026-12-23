import { isIP } from 'node:net';

/**
 * Speech-to-text through a self-hosted whisper.cpp server (D2, S3.6).
 *
 * The audio arrives as a Buffer and is forwarded to whisper.cpp's `whisper-server`
 * (`POST /inference`, multipart field `file`) straight from memory. Nothing here
 * touches the file system, and the audio is never logged or audited (INV-11):
 * once the request finishes, the Buffer is garbage.
 *
 * whisper.cpp must run on this machine or a private network. Any other host is
 * refused unless it is named in WHISPER_ALLOWED_HOSTS (e.g. a private service's
 * internal host name), because audio of orders must not leave the firm's network
 * (INV-10).
 */

export const DEFAULT_WHISPER_TIMEOUT_MS = 15_000;

export class SttUnavailableError extends Error {
  /** Short, audio-free reason for logs and the audit row. */
  readonly reason: string;
  constructor(reason: string, message = 'Voice transcription is unavailable right now.') {
    super(message);
    this.name = 'SttUnavailableError';
    this.reason = reason;
  }
}

export interface WhisperConfig {
  inferenceUrl: string;
  timeoutMs: number;
  /** Initial prompt (vocabulary hint) sent with every clip. */
  prompt: string;
}

/**
 * Vocabulary hint. Without it whisper base.en hears "buy" as "by" and "sell" as
 * "Cell" (measured 2026-12-22 on macOS `say` clips: 0/5 sides right without, 6/6
 * with). Deliberately vocabulary only, never example orders: a prompt with full
 * orders could leak into the transcript on unclear audio. Silence and noise were
 * checked with this prompt and produced no order text. The parser still never
 * guesses the side; this only helps whisper hear the word that was said.
 */
export const DEFAULT_WHISPER_PROMPT = 'Trading desk vocabulary: buy, sell, shares, limit, market, day.';

const LOOPBACK_NAMES = new Set(['localhost', 'localhost.localdomain']);

/** Loopback or private-network IP literal (RFC 1918, RFC 4193, link-local). */
export function isPrivateAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (LOOPBACK_NAMES.has(h)) return true;
  const kind = isIP(h);
  if (kind === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (kind === 6) {
    if (h === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateAddress(mapped[1] as string);
    return /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
  }
  return false;
}

/**
 * Reads WHISPER_URL (base URL of whisper-server, e.g. http://127.0.0.1:8178).
 * Returns undefined when voice is not configured; throws SttUnavailableError
 * when it is configured but not allowed.
 */
export function whisperConfig(env: NodeJS.ProcessEnv = process.env): WhisperConfig | undefined {
  const raw = env['WHISPER_URL']?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SttUnavailableError('WHISPER_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SttUnavailableError('WHISPER_URL must be http or https');
  if (url.username || url.password) throw new SttUnavailableError('WHISPER_URL must not contain credentials');
  const allowed = new Set(
    (env['WHISPER_ALLOWED_HOSTS'] ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  const host = url.hostname.toLowerCase();
  if (!isPrivateAddress(host) && !allowed.has(host)) {
    throw new SttUnavailableError('WHISPER_URL host is not loopback/private and not in WHISPER_ALLOWED_HOSTS');
  }
  const base = url.pathname.replace(/\/+$/, '');
  const inferenceUrl = `${url.origin}${base.endsWith('/inference') ? base : `${base}/inference`}`;
  const t = Number(env['WHISPER_TIMEOUT_MS']);
  const prompt = env['WHISPER_PROMPT']?.trim() || DEFAULT_WHISPER_PROMPT;
  return { inferenceUrl, timeoutMs: Number.isFinite(t) && t > 0 ? Math.min(t, 60_000) : DEFAULT_WHISPER_TIMEOUT_MS, prompt };
}

const EXTENSION: Record<string, string> = { 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

/**
 * Send one clip to whisper-server and return the transcript. One attempt only:
 * a failure is reported to the trader, who can simply speak again or type.
 */
export async function transcribe(audio: Buffer, mimeType: string, cfg: WhisperConfig): Promise<string> {
  const form = new FormData();
  // A Blob over the in-memory bytes; FormData streams it into the request body.
  form.append('file', new Blob([audio], { type: mimeType }), `clip.${EXTENSION[mimeType] ?? 'wav'}`);
  form.append('response_format', 'json');
  form.append('temperature', '0.0');
  form.append('prompt', cfg.prompt);

  let res: Response;
  try {
    res = await fetch(cfg.inferenceUrl, { method: 'POST', body: form, signal: AbortSignal.timeout(cfg.timeoutMs), redirect: 'error' });
  } catch (err) {
    // Checked by name, not instanceof: a DOMException may come from another realm.
    const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
    throw new SttUnavailableError(name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new SttUnavailableError(`status ${res.status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new SttUnavailableError('response was not JSON');
  }
  if (typeof body !== 'object' || body === null) throw new SttUnavailableError('unexpected response');
  const b = body as { text?: unknown; error?: unknown };
  if (typeof b.text !== 'string') throw new SttUnavailableError(typeof b.error === 'string' ? 'whisper reported an error' : 'unexpected response');
  return cleanTranscript(b.text);
}

/** whisper output → one line: no leading space, no [BLANK_AUDIO]-style markers, collapsed whitespace. */
export function cleanTranscript(text: string): string {
  return text
    .replace(/\[[A-Z_ ]+\]|\((?:music|silence|inaudible|blank audio)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000);
}

/** Duration of a PCM WAV clip from its header, or undefined if it isn't one we can read. */
export function wavDurationMs(buf: Buffer): number | undefined {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return undefined;
  let off = 12;
  let byteRate: number | undefined;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 16 <= buf.length) byteRate = buf.readUInt32LE(off + 16);
    if (id === 'data') {
      if (!byteRate) return undefined;
      const bytes = Math.min(size, buf.length - off - 8);
      return Math.round((bytes / byteRate) * 1000);
    }
    off += 8 + size + (size % 2);
  }
  return undefined;
}

/** True if the bytes start like the container the Content-Type claims. */
export function looksLike(mimeType: string, buf: Buffer): boolean {
  if (buf.length < 12) return false;
  switch (mimeType) {
    case 'audio/wav':
      return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
    case 'audio/webm':
      return buf.readUInt32BE(0) === 0x1a45dfa3;
    case 'audio/ogg':
      return buf.toString('ascii', 0, 4) === 'OggS';
    case 'audio/mp4':
      return buf.toString('ascii', 4, 8) === 'ftyp';
    default:
      return false;
  }
}
