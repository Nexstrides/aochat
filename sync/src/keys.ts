import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { SYNC_KEY_BYTES, SYNC_SALT_BYTES } from '@aochat/shared';

const scrypt = promisify(crypto.scrypt) as (key: crypto.BinaryLike, salt: crypto.BinaryLike, length: number, options: crypto.ScryptOptions) => Promise<Buffer>;

/**
 * The server hashes the sign-in key again before keeping it, so a copy of the database does not
 * let anyone sign in. The key is already the result of a slow function on the user's computer,
 * so a moderate setting is enough here.
 */
const HASH = { N: 2 ** 14, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Strict base64 of exactly this many bytes, or null. */
export function decodeKey(value: string, bytes = SYNC_KEY_BYTES): Buffer | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  return buf.length === bytes && buf.toString('base64') === value ? buf : null;
}

export async function hashKey(key: Buffer): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(key, salt, 32, HASH);
  return `s1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyKey(key: Buffer, stored: string): Promise<boolean> {
  const [version, salt, hash] = stored.split('$');
  if (version !== 's1' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(key, Buffer.from(salt, 'base64'), expected.length, HASH);
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Admin passwords are typed by a person, so they get a slower hash than the sign-in keys.
 * Hashes made with it start with s2.
 */
const PASSWORD_HASH = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFC'), salt, 32, PASSWORD_HASH);
  return `s2$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [version, salt, hash] = (stored ?? '').split('$');
  if (version !== 's2' || !salt || !hash) {
    // Takes as long as a real check, so the answer does not tell whether the admin exists.
    await scrypt(password, crypto.randomBytes(16), 32, PASSWORD_HASH);
    return false;
  }
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password.normalize('NFC'), Buffer.from(salt, 'base64'), expected.length, PASSWORD_HASH);
  return crypto.timingSafeEqual(actual, expected);
}

/** A password for a new admin: 144 random bits in 24 characters. */
export function newPassword(): string {
  return crypto.randomBytes(18).toString('base64url');
}

/** Takes as long as a real check, for emails without an account. */
export async function verifyNothing(): Promise<false> {
  await scrypt(crypto.randomBytes(SYNC_KEY_BYTES), crypto.randomBytes(16), 32, HASH);
  return false;
}

/** A session token for the client, and the hash the server keeps instead of it. */
export function newToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: tokenHash(token) };
}

export function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** The same salt every time for an email without an account, so the answer does not tell whether one exists. */
export function madeUpSalt(secret: Buffer, email: string): string {
  return crypto.createHmac('sha256', secret).update(`prelogin|${email}`).digest().subarray(0, SYNC_SALT_BYTES).toString('base64');
}
