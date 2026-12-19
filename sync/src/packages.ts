import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class PackageTooLarge extends Error {}
export class PackageIncomplete extends Error {}
export class PackageDamaged extends Error {}

/**
 * The encrypted packages, one file per account. The server cannot read them: they are stored and
 * sent back exactly as they came.
 */
export class PackageFiles {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'packages');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private file(userId: string): string {
    if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error('Bad account id');
    return path.join(this.dir, `${userId}.pkg`);
  }

  /**
   * Saves exactly `size` bytes from the stream, replacing the account's package only once all of
   * them arrived, match the SHA-256 the client sent, and are on disk.
   */
  async save(userId: string, body: Readable, size: number, sha256: string): Promise<void> {
    const target = this.file(userId);
    const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const hash = crypto.createHash('sha256');
    let received = 0;
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > size) return done(new PackageTooLarge('More bytes than announced'));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(body, count, fs.createWriteStream(temp, { mode: 0o600, flush: true }));
      if (received !== size) throw new PackageIncomplete(`Received ${received} of ${size} bytes`);
      if (hash.digest('hex') !== sha256) throw new PackageDamaged('The SHA-256 does not match');
      fs.renameSync(temp, target);
    } catch (err) {
      fs.rmSync(temp, { force: true });
      throw err;
    }
  }

  open(userId: string): fs.ReadStream | null {
    const file = this.file(userId);
    return fs.existsSync(file) ? fs.createReadStream(file) : null;
  }

  remove(userId: string): void {
    fs.rmSync(this.file(userId), { force: true });
  }

  /** Left behind by uploads that stopped when the server did. */
  removeLeftovers(): void {
    for (const name of fs.readdirSync(this.dir)) if (name.endsWith('.tmp')) fs.rmSync(path.join(this.dir, name), { force: true });
  }
}
