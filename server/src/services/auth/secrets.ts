import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { base32Encode } from './totp.js';

/**
 * scrypt hashing (memory-hard, built into Node) for backup codes. Stored as
 * `scrypt$N$r$p$salt$hash`, so parameters can be raised later without breaking
 * existing hashes.
 */

const PARAMS = { N: 2 ** 15, r: 8, p: 1, keylen: 64 };
const MAXMEM = 128 * PARAMS.N * PARAMS.r * 2;

function derive(secret: string, salt: Buffer, opts: ScryptOptions & { keylen: number }): Promise<Buffer> {
  const { keylen, ...rest } = opts;
  return new Promise((resolve, reject) =>
    scrypt(secret.normalize('NFKC'), salt, keylen, { ...rest, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(secret, salt, PARAMS);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await derive(secret, Buffer.from(salt, 'base64'), { N: Number(n), r: Number(r), p: Number(p), keylen: expected.length });
  return timingSafeEqual(key, expected);
}

export const BACKUP_CODE_COUNT = 10;

/** 60 random bits as `xxxx-xxxx-xxxx` (base32, lowercase): easy to read, write down and type. */
export function newBackupCode(): string {
  const raw = base32Encode(randomBytes(8)).slice(0, 12).toLowerCase();
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** Normalise what a person typed: case, spaces and dashes don't matter. */
export const normalizeBackupCode = (input: string): string => {
  const c = input.toLowerCase().replace(/[\s-]/g, '');
  return c.length === 12 ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}` : c;
};

export const looksLikeBackupCode = (input: string): boolean => /^[a-z2-7]{12}$/.test(input.toLowerCase().replace(/[\s-]/g, ''));
