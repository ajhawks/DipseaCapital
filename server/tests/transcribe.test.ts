import { jest } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createApp } from '../src/app.js';
import { MAX_AUDIO_BYTES } from '../src/routes/transcribe.js';
import { createSession } from '../src/services/auth/sessions.js';
import { cleanTranscript, DEFAULT_WHISPER_PROMPT, isPrivateAddress, wavDurationMs, whisperConfig } from '../src/services/stt/whisper.js';
import type { Store } from '../src/services/store/store.js';
import { FakeWhisper, toneWav } from './helpers/fakeWhisper.js';
import { closeStores, freshStore } from './helpers/store.js';

/** S3.6: POST /api/transcribe → local whisper.cpp, audio in memory only (INV-11). */

const ORIGIN = 'http://localhost:3000';
// Jest runs with the server package as its working directory.
const SERVER_DIR = process.cwd();
let server: Server;
let base: string;
let store: Store;
const whisper = new FakeWhisper();
let cookie = '';
let userId = '';

beforeAll(async () => {
  await whisper.start();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await whisper.stop();
  await closeStores();
});

beforeEach(async () => {
  store = await freshStore();
  // A fresh user each test, so the per-user rate limit never carries over.
  userId = `trader-${randomBytes(4).toString('hex')}`;
  const s = await createSession(userId, 'authenticated');
  cookie = `sid=${encodeURIComponent(s.id)}`;
  process.env['WHISPER_URL'] = whisper.base;
  delete process.env['WHISPER_ALLOWED_HOSTS'];
  delete process.env['WHISPER_TIMEOUT_MS'];
  whisper.behaviour = { kind: 'text', text: ' Buy 100 shares of AAPL at 195.50.' };
  whisper.received.length = 0;
  whisper.requests = 0;
});

afterEach(() => {
  delete process.env['WHISPER_URL'];
});

function post(body: Buffer | string, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/transcribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav', Origin: ORIGIN, Cookie: cookie, ...headers },
    body,
  });
}

const transcriptionRows = async () => (await store.auditRows()).filter((r) => r.event === 'TRANSCRIPTION');

describe('POST /api/transcribe', () => {
  it('forwards the clip to whisper.cpp and returns the transcript', async () => {
    const wav = toneWav(1500);
    const res = await post(wav);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { text: string; audioMs: number; latencyMs: number };
    expect(body.text).toBe('Buy 100 shares of AAPL at 195.50.');
    expect(body.audioMs).toBe(1500);
    expect(typeof body.latencyMs).toBe('number');

    // whisper-server got the exact bytes, as a multipart `file`, asking for JSON.
    expect(whisper.received).toHaveLength(1);
    const clip = whisper.received[0];
    expect(clip?.bytes.equals(wav)).toBe(true);
    expect(clip?.mimeType).toBe('audio/wav');
    expect(clip?.fields['response_format']).toBe('json');
    expect(clip?.fields['prompt']).toBe(DEFAULT_WHISPER_PROMPT);
  });

  it('requires a signed-in session', async () => {
    cookie = '';
    const res = await post(toneWav(200));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe('UNAUTHORIZED');
    expect(whisper.requests).toBe(0);
  });

  it('refuses a cross-site origin, like every other POST', async () => {
    const res = await post(toneWav(200), { Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('FORBIDDEN_ORIGIN');
    expect(whisper.requests).toBe(0);
  });

  it.each(['application/json', 'text/plain', 'video/webm', 'application/octet-stream', 'multipart/form-data; boundary=x'])(
    'refuses content type %s',
    async (type) => {
      // A well-formed body of the claimed type: refused for its type, not its content.
      const res = await post('{"audio":"x"}', { 'Content-Type': type });
      expect(res.status).toBe(415);
      expect(((await res.json()) as { code: string }).code).toBe('UNSUPPORTED_AUDIO');
      expect(whisper.requests).toBe(0);
    },
  );

  it('accepts each allowed audio type (checked against its magic bytes)', async () => {
    const samples: Record<string, Buffer> = {
      'audio/webm': Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), randomBytes(64)]),
      'audio/ogg': Buffer.concat([Buffer.from('OggS'), randomBytes(64)]),
      'audio/mp4': Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), randomBytes(64)]),
      'audio/wav; codecs=1': toneWav(100),
    };
    for (const [type, bytes] of Object.entries(samples)) {
      const res = await post(bytes, { 'Content-Type': type });
      expect(res.status).toBe(200);
    }
    expect(whisper.received.map((c) => c.mimeType)).toEqual(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav']);
  });

  it('refuses a body that is not the format it claims', async () => {
    const res = await post(Buffer.from('this is not a wav file at all'), { 'Content-Type': 'audio/wav' });
    expect(res.status).toBe(415);
    expect(whisper.requests).toBe(0);
  });

  it('refuses an empty body', async () => {
    const res = await post(Buffer.alloc(0));
    expect(res.status).toBe(400);
    expect(whisper.requests).toBe(0);
  });

  it('refuses audio over the size limit (declared length) without forwarding it', async () => {
    const res = await post(Buffer.alloc(MAX_AUDIO_BYTES + 1));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { code: string }).code).toBe('AUDIO_TOO_LARGE');
    expect(whisper.requests).toBe(0);
  });

  it('refuses audio over the size limit when streamed without a length', async () => {
    const big = Buffer.alloc(MAX_AUDIO_BYTES + 4096);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < big.length; i += 65536) c.enqueue(big.subarray(i, i + 65536));
        c.close();
      },
    });
    const res = await fetch(`${base}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', Origin: ORIGIN, Cookie: cookie },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(whisper.requests).toBe(0);
  });

  it('whisper not configured → VOICE_UNAVAILABLE, audited as a failure', async () => {
    delete process.env['WHISPER_URL'];
    const res = await post(toneWav(300));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe('VOICE_UNAVAILABLE');
    expect(body.error).toMatch(/type the order/);
    expect((await transcriptionRows())[0]?.data).toMatchObject({ ok: false, reason: 'not configured' });
  });

  it('whisper down (connection refused) → VOICE_UNAVAILABLE', async () => {
    process.env['WHISPER_URL'] = 'http://127.0.0.1:9'; // discard port: nothing listens
    const res = await post(toneWav(300));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe('VOICE_UNAVAILABLE');
    expect((await transcriptionRows())[0]?.data).toMatchObject({ ok: false, reason: 'unreachable' });
  });

  it('whisper error status or bad response → VOICE_UNAVAILABLE, one attempt only (no retry)', async () => {
    whisper.behaviour = { kind: 'status', status: 500 };
    expect((await post(toneWav(300))).status).toBe(503);
    expect(whisper.requests).toBe(1);
    whisper.behaviour = { kind: 'garbage' };
    expect((await post(toneWav(300))).status).toBe(503);
    whisper.behaviour = { kind: 'status', status: 200, body: { error: 'failed to read WAV file' } };
    expect((await post(toneWav(300))).status).toBe(503);
    expect(whisper.requests).toBe(3);
  });

  it('whisper hangs → times out → VOICE_UNAVAILABLE', async () => {
    process.env['WHISPER_TIMEOUT_MS'] = '300';
    whisper.behaviour = { kind: 'hang' };
    const res = await post(toneWav(300));
    expect(res.status).toBe(503);
    expect((await transcriptionRows())[0]?.data).toMatchObject({ ok: false, reason: 'timeout' });
    expect(whisper.requests).toBe(1);
  });

  it('refuses a public WHISPER_URL host, never contacting it', async () => {
    process.env['WHISPER_URL'] = 'http://whisper.example.com:8178';
    const res = await post(toneWav(300));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe('VOICE_UNAVAILABLE');
    expect((await transcriptionRows())[0]?.data).toMatchObject({ ok: false, reason: 'not allowed' });
  });

  it('rate limits clips per user', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await post(Buffer.from('x'), { 'Content-Type': 'text/plain' })).status);
    expect(statuses.slice(0, 20).every((s) => s === 415)).toBe(true);
    expect(statuses[20]).toBe(429);
  });

  it('audits the transcription without audio or transcript text', async () => {
    const wav = toneWav(1000);
    await post(wav);
    const rows = await transcriptionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(userId);
    expect(rows[0]?.data).toMatchObject({ ok: true, bytes: wav.length, audioMs: 1000, mimeType: 'audio/wav', transcriptLength: 33 });
    const json = JSON.stringify(await store.auditRows());
    expect(json).not.toContain('AAPL');
    expect(json).not.toContain(wav.subarray(44, 104).toString('base64'));
    expect(json.length).toBeLessThan(2000);
  });
});

// ── INV-11: no audio is ever written to disk ─────────────────────────────────

function snapshot(dir: string, skip = new Set(['node_modules', '.git'])): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(relative(dir, p), statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return out;
}

describe('INV-11: audio is processed in memory and never persisted', () => {
  it('a transcription writes no file anywhere: temp dir and project dirs are unchanged, no fs write is called', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'voe-inv11-'));
    const savedTmp = process.env['TMPDIR'];
    process.env['TMPDIR'] = tmp; // anything using os.tmpdir() now lands here
    const before = snapshot(SERVER_DIR);
    const writers = ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'open', 'openSync', 'mkdtemp', 'mkdtempSync'] as const;
    const spies = writers.map((name) => jest.spyOn(fs, name));
    const promiseSpies = (['writeFile', 'appendFile', 'open', 'mkdtemp'] as const).map((name) => jest.spyOn(fs.promises, name));
    try {
      const wav = toneWav(2000);
      const ok = await post(wav);
      expect(ok.status).toBe(200);
      whisper.behaviour = { kind: 'status', status: 500 };
      expect((await post(wav)).status).toBe(503);
      expect((await post(Buffer.alloc(MAX_AUDIO_BYTES + 10))).status).toBe(413);

      for (const s of [...spies, ...promiseSpies]) expect(s).not.toHaveBeenCalled();
      expect(readdirSync(tmp)).toEqual([]);
      expect(snapshot(SERVER_DIR)).toEqual(before);
    } finally {
      spies.forEach((s) => s.mockRestore());
      promiseSpies.forEach((s) => s.mockRestore());
      if (savedTmp === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = savedTmp;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('the transcription path has no file-system or disk-upload code', () => {
    for (const f of ['src/routes/transcribe.ts', 'src/services/stt/whisper.ts']) {
      const src = readFileSync(join(SERVER_DIR, f), 'utf8');
      expect(src).not.toMatch(/from ['"](node:)?fs(\/promises)?['"]/);
      expect(src).not.toMatch(/\b(multer|formidable|busboy|tmp-promise|createWriteStream|writeFile)\b/);
    }
  });
});

// ── config and helpers ────────────────────────────────────────────────────────

describe('whisperConfig host check', () => {
  const cfg = (url: string, extra: Record<string, string> = {}) => whisperConfig({ WHISPER_URL: url, ...extra });

  it('is undefined when WHISPER_URL is unset', () => {
    expect(whisperConfig({})).toBeUndefined();
  });

  it('uses the vocabulary-only prompt by default and WHISPER_PROMPT when set', () => {
    expect(cfg('http://127.0.0.1:8178')?.prompt).toBe(DEFAULT_WHISPER_PROMPT);
    expect(DEFAULT_WHISPER_PROMPT).not.toMatch(/\d/); // vocabulary only, no example orders
    expect(cfg('http://127.0.0.1:8178', { WHISPER_PROMPT: 'custom words' })?.prompt).toBe('custom words');
  });

  it.each([
    'http://127.0.0.1:8178',
    'http://localhost:8178',
    'http://[::1]:8178',
    'http://10.1.2.3:8178',
    'http://172.20.0.5:8178',
    'http://192.168.1.50:8178',
    'http://[fd12:3456::1]:8178',
  ])('allows loopback/private %s', (url) => {
    expect(cfg(url)?.inferenceUrl).toBe(`${new URL(url).origin}/inference`);
  });

  it.each(['http://8.8.8.8:8178', 'https://api.openai.com', 'http://whisper.example.com', 'http://172.32.0.1', 'http://localhost.evil.com'])(
    'refuses public %s',
    (url) => {
      expect(() => cfg(url)).toThrow();
    },
  );

  it('allows a named private host only when explicitly listed', () => {
    expect(() => cfg('http://whisper-svc:8178')).toThrow();
    expect(cfg('http://whisper-svc:8178', { WHISPER_ALLOWED_HOSTS: 'other, whisper-svc' })?.inferenceUrl).toBe('http://whisper-svc:8178/inference');
  });

  it('refuses credentials and non-http schemes', () => {
    expect(() => cfg('http://u:p@127.0.0.1:8178')).toThrow();
    expect(() => cfg('file:///etc/passwd')).toThrow();
    expect(() => cfg('not a url')).toThrow();
  });

  it('keeps an explicit /inference path and caps the timeout', () => {
    expect(cfg('http://127.0.0.1:8178/inference')?.inferenceUrl).toBe('http://127.0.0.1:8178/inference');
    expect(cfg('http://127.0.0.1:8178', { WHISPER_TIMEOUT_MS: '999999' })?.timeoutMs).toBe(60_000);
  });

  it('isPrivateAddress handles mapped IPv6', () => {
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false);
  });
});

describe('transcript helpers', () => {
  it('cleans whisper markers and whitespace', () => {
    expect(cleanTranscript(' [BLANK_AUDIO]\n Buy 100  AAPL. ')).toBe('Buy 100 AAPL.');
    expect(cleanTranscript('(music)')).toBe('');
  });

  it('reads WAV duration from the header', () => {
    expect(wavDurationMs(toneWav(750))).toBe(750);
    expect(wavDurationMs(Buffer.from('nope'))).toBeUndefined();
  });
});
