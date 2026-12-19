import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, expect, it } from 'vitest';
import {
  CHUNK,
  claimProof,
  claimValid,
  decryptStream,
  encryptStream,
  kdfAllowed,
  newDataKey,
  newRecoveryCode,
  passwordKeys,
  readRecoveryCode,
  recoveryKeys,
  unwrapKey,
  wrapKey,
} from '../src/sync/crypto';

const FAST = { name: 'scrypt' as const, N: 2 ** 15, r: 8, p: 1 };

async function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
const encrypt = (key: Buffer, plain: Buffer) => collect(Readable.from([plain.subarray(0, 1000), plain.subarray(1000)]).pipe(encryptStream(key)));
const decrypt = async (key: Buffer, sealed: Buffer) => {
  const out: Buffer[] = [];
  await pipeline(Readable.from([sealed]), decryptStream(key), async function (source: AsyncIterable<Buffer>) {
    for await (const c of source) out.push(c);
  });
  return Buffer.concat(out);
};

describe('sync keys', () => {
  it('makes the same keys from the same password and salt, and different ones otherwise', async () => {
    const salt = crypto.randomBytes(16);
    const a = await passwordKeys('correct horse battery staple', salt, FAST);
    const b = await passwordKeys('correct horse battery staple', salt, FAST);
    expect(a.authKey.equals(b.authKey)).toBe(true);
    expect(a.authKey.equals(a.kek)).toBe(false);
    expect((await passwordKeys('correct horse battery stable', salt, FAST)).authKey.equals(a.authKey)).toBe(false);
    expect((await passwordKeys('correct horse battery staple', crypto.randomBytes(16), FAST)).kek.equals(a.kek)).toBe(false);
  });

  it('refuses key settings a server might use to weaken the password', async () => {
    expect(kdfAllowed({ name: 'scrypt', N: 2 ** 17, r: 8, p: 1 })).toBe(true);
    for (const kdf of [
      { name: 'scrypt', N: 2 ** 10, r: 8, p: 1 },
      { name: 'scrypt', N: 2 ** 17 + 1, r: 8, p: 1 },
      { name: 'scrypt', N: 2 ** 17, r: 1, p: 1 },
      { name: 'pbkdf2', N: 2 ** 17, r: 8, p: 1 },
    ]) {
      expect(kdfAllowed(kdf as never)).toBe(false);
      await expect(passwordKeys('x', crypto.randomBytes(16), kdf as never)).rejects.toThrow();
    }
  });

  it('wraps the data key so only the right key opens it', () => {
    const kek = crypto.randomBytes(32);
    const dataKey = newDataKey();
    const wrapped = wrapKey(kek, dataKey);
    expect(wrapped).toMatch(/^[A-Za-z0-9+/]{80}$/);
    expect(unwrapKey(kek, wrapped)!.equals(dataKey)).toBe(true);
    expect(unwrapKey(crypto.randomBytes(32), wrapped)).toBeNull();
    const tampered = Buffer.from(wrapped, 'base64');
    tampered[20]! ^= 1;
    expect(unwrapKey(kek, tampered.toString('base64'))).toBeNull();
  });

  it('reads recovery codes however they are typed', () => {
    const code = newRecoveryCode();
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    const bytes = readRecoveryCode(code)!;
    expect(bytes).toHaveLength(20);
    expect(readRecoveryCode(code.toLowerCase().replace(/-/g, ' '))!.equals(bytes)).toBe(true);
    expect(readRecoveryCode(code.replace(/0/g, 'O').replace(/1/g, 'I'))!.equals(bytes)).toBe(true);
    expect(readRecoveryCode(code.slice(0, -1))).toBeNull();
    expect(readRecoveryCode('not a code')).toBeNull();
    // The keys depend on the email too, written any way.
    expect(recoveryKeys(bytes, 'Ana@Example.com ').authKey.equals(recoveryKeys(bytes, 'ana@example.com').authKey)).toBe(true);
    expect(recoveryKeys(bytes, 'ben@example.com').authKey.equals(recoveryKeys(bytes, 'ana@example.com').authKey)).toBe(false);
  });

  it('proves a move only with the data key, for one device, time and package', () => {
    const dataKey = newDataKey();
    const sha256 = 'a'.repeat(64);
    const claim = { device: { id: 'new-pc-0002', name: 'New PC' }, at: 1_800_000_000_000, sha256, proof: claimProof(dataKey, 'new-pc-0002', 1_800_000_000_000, sha256) };
    expect(claimValid(dataKey, claim)).toBe(true);
    expect(claimValid(newDataKey(), claim)).toBe(false);
    expect(claimValid(dataKey, { ...claim, sha256: 'b'.repeat(64) })).toBe(false);
    expect(claimValid(dataKey, { ...claim, at: claim.at + 1 })).toBe(false);
    expect(claimValid(dataKey, { ...claim, device: { id: 'other-pc-01', name: 'New PC' } })).toBe(false);
    expect(claimValid(dataKey, { ...claim, proof: crypto.randomBytes(32).toString('base64') })).toBe(false);
  });
});

describe('sync packages', () => {
  it('decrypt what they encrypt, whatever the size', async () => {
    const key = newDataKey();
    for (const size of [0, 1, 1000, CHUNK, CHUNK + 1, 3 * CHUNK + 5]) {
      const plain = crypto.randomBytes(size);
      const sealed = await encrypt(key, plain);
      expect(sealed.subarray(0, 8).toString()).toBe('AOCSPKG1');
      expect((await decrypt(key, sealed)).equals(plain)).toBe(true);
    }
  });

  it('refuse a wrong key, a changed byte, a package cut short or one with more added', async () => {
    const key = newDataKey();
    const plain = crypto.randomBytes(2 * CHUNK + 100);
    const sealed = await encrypt(key, plain);
    await expect(decrypt(newDataKey(), sealed)).rejects.toThrow(/could not be decrypted/);
    const changed = Buffer.from(sealed);
    changed[CHUNK + 50]! ^= 1;
    await expect(decrypt(key, changed)).rejects.toThrow(/could not be decrypted/);
    // Cut after whole chunks: what is left would look complete without the mark on the last chunk.
    await expect(decrypt(key, sealed.subarray(0, 24 + 2 * (CHUNK + 16)))).rejects.toThrow(/could not be decrypted/);
    await expect(decrypt(key, sealed.subarray(0, sealed.length - 1))).rejects.toThrow(/could not be decrypted/);
    await expect(decrypt(key, Buffer.concat([sealed, crypto.randomBytes(40)]))).rejects.toThrow(/could not be decrypted/);
    await expect(decrypt(key, Buffer.from('not a package at all'))).rejects.toThrow(/could not be decrypted/);
    // Two packages of the same content differ.
    expect((await encrypt(key, plain)).equals(sealed)).toBe(false);
  });
});
