import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Encryption tied to the user's account on this computer (DPAPI on Windows). */
export interface Protector {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

/**
 * The key that encrypts the server's stored tokens and sessions. Versions up to
 * 0.2 kept it as plain text in secret.key, next to the database it protects.
 * Undefined leaves the choice of key to the server.
 */
export function workspaceSecret(dir: string, protector: Protector): string | undefined {
  if (!protector.isEncryptionAvailable()) return undefined;
  const plain = path.join(dir, 'secret.key');
  const sealed = path.join(dir, 'secret.protected');
  if (fs.existsSync(sealed)) {
    try {
      const secret = protector.decryptString(fs.readFileSync(sealed));
      // It can be read after a restart, so the plain copy is not needed any more.
      fs.rmSync(plain, { force: true });
      return secret;
    } catch {
      // Made by another Windows account, or damaged. Accounts that depend on it ask to sign in again.
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(plain)) fs.writeFileSync(plain, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const secret = fs.readFileSync(plain, 'utf8').trim();
  fs.writeFileSync(`${sealed}.tmp`, protector.encryptString(secret));
  fs.renameSync(`${sealed}.tmp`, sealed);
  return secret;
}
