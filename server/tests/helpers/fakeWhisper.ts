import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for whisper.cpp's `whisper-server` on 127.0.0.1, so tests never
 * need the real binary or a model. It implements `POST /inference` the way the
 * real server does: multipart form with the clip in `file`, JSON `{ text }` back.
 */

export interface ReceivedClip {
  fileName: string;
  mimeType: string;
  bytes: Buffer;
  fields: Record<string, string>;
}

export type WhisperBehaviour =
  | { kind: 'text'; text: string }
  | { kind: 'status'; status: number; body?: unknown }
  | { kind: 'hang' }
  | { kind: 'garbage' };

async function readAll(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export class FakeWhisper {
  private server!: Server;
  base = '';
  behaviour: WhisperBehaviour = { kind: 'text', text: ' Buy 100 shares of AAPL at 195.50.' };
  readonly received: ReceivedClip[] = [];
  requests = 0;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void (async () => {
        this.requests += 1;
        if (req.method !== 'POST' || req.url !== '/inference') {
          res.writeHead(404).end();
          return;
        }
        const raw = await readAll(req);
        // Parse the multipart body exactly as a real server would.
        const form = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] ?? '' } }).formData();
        const file = form.get('file');
        const fields: Record<string, string> = {};
        form.forEach((v, k) => {
          if (typeof v === 'string') fields[k] = v;
        });
        if (file && typeof file !== 'string') {
          this.received.push({ fileName: file.name, mimeType: file.type, bytes: Buffer.from(await file.arrayBuffer()), fields });
        }
        const b = this.behaviour;
        if (b.kind === 'hang') return; // never answers; the client must time out
        if (b.kind === 'garbage') {
          res.writeHead(200, { 'content-type': 'text/plain' }).end('not json');
          return;
        }
        if (b.kind === 'status') {
          res.writeHead(b.status, { 'content-type': 'application/json' }).end(JSON.stringify(b.body ?? { error: 'failed' }));
          return;
        }
        if (!file || typeof file === 'string') {
          res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'no file field' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: b.text }));
      })();
    });
    this.server.listen(0, '127.0.0.1');
    await new Promise((r) => this.server.once('listening', r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }
}

/** A short 16 kHz mono 16-bit PCM WAV tone, made in memory. */
export function toneWav(ms: number, hz = 440, rate = 16_000): Buffer {
  const samples = Math.round((rate * ms) / 1000);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000), 44 + i * 2);
  return buf;
}
