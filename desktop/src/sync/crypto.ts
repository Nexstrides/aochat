/**
 * The encryption of account sync. Everything here runs on the user's computer; the sync server
 * gets only the sign-in key, wrapped keys and encrypted packages.
 *
 * - The sync password goes through scrypt with a random salt. HKDF splits the result into the
 *   sign-in key, which is sent, and the key-encryption key, which never leaves the computer.
 * - A random data key encrypts the packages. It is kept on the server only wrapped (AES-256-GCM)
 *   by the password's key and by the recovery code's key.
 * - A package is encrypted in chunks with AES-256-GCM, so every chunk is checked before it is used
 *   and a package that was cut short or added to does not decrypt.
 */
import crypto from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';
import { promisify } from 'node:util';
import { SYNC_KDF_LIMITS, SYNC_KEY_BYTES, syncClaimMessage, type SyncClaim, type SyncKdf } from '@aochat/shared';

const scrypt = promisify(crypto.scrypt) as (password: crypto.BinaryLike, salt: crypto.BinaryLike, length: number, options: crypto.ScryptOptions) => Promise<Buffer>;

export interface DerivedKeys {
  /** Sent to the server to sign in. */
  authKey: Buffer;
  /** Wraps the data key; stays on this computer. */
  kek: Buffer;
}

/** Settings a server may ask for: never weaker than the limits, so a server cannot make a password easier to guess. */
export function kdfAllowed(kdf: SyncKdf): boolean {
  return (
    kdf?.name === 'scrypt' &&
    Number.isInteger(kdf.N) &&
    kdf.N >= SYNC_KDF_LIMITS.minN &&
    kdf.N <= SYNC_KDF_LIMITS.maxN &&
    (kdf.N & (kdf.N - 1)) === 0 &&
    kdf.r === SYNC_KDF_LIMITS.r &&
    Number.isInteger(kdf.p) &&
    kdf.p >= 1 &&
    kdf.p <= SYNC_KDF_LIMITS.maxP
  );
}

function split(master: Buffer, salt: Buffer): DerivedKeys {
  return {
    authKey: Buffer.from(crypto.hkdfSync('sha256', master, salt, 'aochat-sync/auth/v1', SYNC_KEY_BYTES)),
    kek: Buffer.from(crypto.hkdfSync('sha256', master, salt, 'aochat-sync/kek/v1', SYNC_KEY_BYTES)),
  };
}

export async function passwordKeys(password: string, salt: Buffer, kdf: SyncKdf): Promise<DerivedKeys> {
  if (!kdfAllowed(kdf)) throw new Error('The sync server asked for key settings this app does not use.');
  const master = await scrypt(password.normalize('NFC'), salt, SYNC_KEY_BYTES, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * kdf.N * kdf.r * kdf.p + 32 * 1024 * 1024 });
  return split(master, salt);
}

// ---- Recovery codes -------------------------------------------------------------

/** Crockford's base32: no I, L, O or U, so the code is easy to read and type. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_BYTES = 20;

/** A new recovery code: 160 random bits, as eight groups of four characters. */
export function newRecoveryCode(): string {
  const bytes = crypto.randomBytes(RECOVERY_BYTES);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out.match(/.{4}/g)!.join('-');
}

/** The code's bytes, however it was typed; null when it is not a recovery code. */
export function readRecoveryCode(input: string): Buffer | null {
  const clean = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{32}$/.test(clean)) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

/** The recovery code is random enough by itself, so it needs no slow function. */
export function recoveryKeys(code: Buffer, email: string): DerivedKeys {
  const salt = crypto.createHash('sha256').update(`aochat-sync/recovery/v1|${email.trim().toLowerCase()}`).digest();
  return split(code, salt);
}

// ---- Keys --------------------------------------------------------------------------

const WRAP_AAD = Buffer.from('aochat-sync/wrap/v1');

export function newDataKey(): Buffer {
  return crypto.randomBytes(SYNC_KEY_BYTES);
}

/** The data key encrypted with a key-encryption key: nonce, ciphertext and tag, in base64 (80 characters). */
export function wrapKey(kek: Buffer, dataKey: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
  cipher.setAAD(WRAP_AAD);
  const ct = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64');
}

/** The data key, or null when this is not the key that wrapped it. */
export function unwrapKey(kek: Buffer, wrapped: string): Buffer | null {
  const raw = Buffer.from(wrapped, 'base64');
  if (raw.length !== 12 + SYNC_KEY_BYTES + 16) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', kek, raw.subarray(0, 12));
    decipher.setAAD(WRAP_AAD);
    decipher.setAuthTag(raw.subarray(12 + SYNC_KEY_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(12, 12 + SYNC_KEY_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

// ---- Moves ------------------------------------------------------------------------

function claimKey(dataKey: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', dataKey, Buffer.alloc(0), 'aochat-sync/claim/v1', 32));
}

/** Proves that the computer that took the accounts has the data key. The server cannot make one. */
export function claimProof(dataKey: Buffer, deviceId: string, at: number, sha256: string): string {
  return crypto.createHmac('sha256', claimKey(dataKey)).update(syncClaimMessage(deviceId, at, sha256)).digest('base64');
}

export function claimValid(dataKey: Buffer, claim: SyncClaim): boolean {
  const expected = Buffer.from(claimProof(dataKey, claim.device.id, claim.at, claim.sha256), 'base64');
  const given = Buffer.from(claim.proof, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// ---- Packages ---------------------------------------------------------------------

const MAGIC = Buffer.from('AOCSPKG1');
const HEADER = MAGIC.length + 16;
/** Plain bytes in each encrypted chunk. */
export const CHUNK = 256 * 1024;
const TAG = 16;

function chunkNonce(counter: number): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(counter), 4);
  return nonce;
}

function packageKey(dataKey: Buffer, salt: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', dataKey, salt, 'aochat-sync/package/v1', 32));
}

/** Encrypts a package as it streams through. */
export function encryptStream(dataKey: Buffer): Transform {
  const salt = crypto.randomBytes(16);
  const header = Buffer.concat([MAGIC, salt]);
  const key = packageKey(dataKey, salt);
  let counter = 0;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  const seal = (plain: Buffer, final: boolean): Buffer => {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, chunkNonce(counter++));
    cipher.setAAD(Buffer.concat([header, Buffer.from([final ? 1 : 0])]));
    return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  };
  let started = false;
  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      if (!started) {
        this.push(header);
        started = true;
      }
      pending.push(chunk);
      pendingBytes += chunk.length;
      // A full chunk is sealed only once more follows it, so the last one can be marked as the last.
      if (pendingBytes > CHUNK) {
        let all = Buffer.concat(pending);
        while (all.length > CHUNK) {
          this.push(seal(all.subarray(0, CHUNK), false));
          all = all.subarray(CHUNK);
        }
        pending = [all];
        pendingBytes = all.length;
      }
      done();
    },
    flush(done: TransformCallback) {
      if (!started) this.push(header);
      this.push(seal(Buffer.concat(pending), true));
      done();
    },
  });
}

export class PackageUnreadable extends Error {
  constructor() {
    super('The synced package could not be decrypted. It may be damaged, or from another sync account.');
  }
}

/** Decrypts a package as it streams through. Only checked chunks come out. */
export function decryptStream(dataKey: Buffer): Transform {
  let header: Buffer | null = null;
  let key: Buffer;
  let counter = 0;
  let pending: Buffer = Buffer.alloc(0);
  const open = (sealed: Buffer, final: boolean): Buffer => {
    if (sealed.length < TAG) throw new PackageUnreadable();
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, chunkNonce(counter++));
      decipher.setAAD(Buffer.concat([header!, Buffer.from([final ? 1 : 0])]));
      decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
      return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG)), decipher.final()]);
    } catch {
      throw new PackageUnreadable();
    }
  };
  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      try {
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        if (!header) {
          if (pending.length < HEADER) return done();
          header = Buffer.from(pending.subarray(0, HEADER));
          if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new PackageUnreadable();
          key = packageKey(dataKey, header.subarray(MAGIC.length));
          pending = pending.subarray(HEADER);
        }
        while (pending.length > CHUNK + TAG) {
          this.push(open(pending.subarray(0, CHUNK + TAG), false));
          pending = pending.subarray(CHUNK + TAG);
        }
        done();
      } catch (err) {
        done(err as Error);
      }
    },
    flush(done: TransformCallback) {
      try {
        if (!header) throw new PackageUnreadable();
        this.push(open(pending, true));
        done();
      } catch (err) {
        done(err as Error);
      }
    },
  });
}
