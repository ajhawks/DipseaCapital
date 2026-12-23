// Generates e2e/fixtures/order-clip.wav: a 2-second synthetic stand-in for a
// spoken order (a few speech-band tones with silences), 16 kHz mono 16-bit PCM.
// Chromium plays it as the fake microphone in e2e (--use-file-for-fake-audio-capture).
// No real voice and nothing downloaded. Re-run with: node e2e/fixtures/make-order-clip.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 16_000;
const segments = [
  [220, 300], [0, 80], [330, 250], [0, 80], [262, 350], [0, 120], [392, 300], [0, 80], [294, 440],
];
const samples = segments.reduce((n, [, ms]) => n + (RATE * ms) / 1000, 0);
const buf = Buffer.alloc(44 + samples * 2);
buf.write('RIFF', 0, 'ascii');
buf.writeUInt32LE(36 + samples * 2, 4);
buf.write('WAVE', 8, 'ascii');
buf.write('fmt ', 12, 'ascii');
buf.writeUInt32LE(16, 16);
buf.writeUInt16LE(1, 20);
buf.writeUInt16LE(1, 22);
buf.writeUInt32LE(RATE, 24);
buf.writeUInt32LE(RATE * 2, 28);
buf.writeUInt16LE(2, 32);
buf.writeUInt16LE(16, 34);
buf.write('data', 36, 'ascii');
buf.writeUInt32LE(samples * 2, 40);
let i = 0;
for (const [hz, ms] of segments) {
  const n = (RATE * ms) / 1000;
  for (let k = 0; k < n; k++, i++) {
    const env = Math.min(1, k / 160, (n - k) / 160); // soft edges, no clicks
    const v = hz ? Math.sin((2 * Math.PI * hz * k) / RATE) * 0.5 + Math.sin((4 * Math.PI * hz * k) / RATE) * 0.2 : 0;
    buf.writeInt16LE(Math.round(v * env * 12000), 44 + i * 2);
  }
}
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'order-clip.wav'), buf);
