/**
 * The files of a sync package, one after another: for each, a 4-byte length, a JSON header with
 * its path and size, then its bytes; a length of 0 ends the list. Unpacking writes only paths
 * that belong in a package, and only inside the folder it was given.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ArchiveEntry {
  /** Where the file goes in the package, with forward slashes. */
  path: string;
  /** A file on disk, read when it is packed. */
  file?: string;
  /** Or the bytes themselves. */
  data?: Buffer;
}

export class ArchiveProblem extends Error {}

const MAX_HEADER = 4096;
const MAX_FILES = 200_000;

/** Folders and files a package may hold. Anything else is refused. */
const ALLOWED = [/^manifest\.json$/, /^workspace\/./, /^partitions\/web-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\/./, /^env\/\.env(\.local)?$/];

/** A path that is safe to write below a folder, or null. */
export function safePath(p: unknown): string | null {
  if (typeof p !== 'string' || p.length === 0 || p.length > 500) return null;
  if (/[\\:\0]/.test(p) || p.startsWith('/')) return null;
  const parts = p.split('/');
  // Windows also refuses names that end in a dot or a space, and keeps some names for devices.
  if (parts.some((s) => s === '' || s === '.' || s === '..' || s.length > 255 || /[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s))) return null;
  return ALLOWED.some((re) => re.test(p)) ? p : null;
}

function lengthOf(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

/** The package's bytes, before compression and encryption. */
export async function* pack(entries: Iterable<ArchiveEntry> | AsyncIterable<ArchiveEntry>): AsyncGenerator<Buffer> {
  for await (const entry of entries) {
    if (!safePath(entry.path)) throw new ArchiveProblem(`Not a path for a package: ${entry.path}`);
    if (entry.data) {
      const header = Buffer.from(JSON.stringify({ p: entry.path, s: entry.data.length }));
      yield lengthOf(header.length);
      yield header;
      yield entry.data;
      continue;
    }
    // Files that went away since they were listed are left out.
    let handle: fs.promises.FileHandle;
    try {
      handle = await fs.promises.open(entry.file!, 'r');
    } catch {
      continue;
    }
    try {
      const { size } = await handle.stat();
      const header = Buffer.from(JSON.stringify({ p: entry.path, s: size }));
      yield lengthOf(header.length);
      yield header;
      let left = size;
      const buf = Buffer.alloc(256 * 1024);
      while (left > 0) {
        const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, left));
        // A file that shrank while it was read is filled up, so the package stays readable.
        if (bytesRead === 0) {
          yield Buffer.alloc(left);
          break;
        }
        yield Buffer.from(buf.subarray(0, bytesRead));
        left -= bytesRead;
      }
    } finally {
      await handle.close();
    }
  }
  yield lengthOf(0);
}

/** Reads exactly the bytes asked for from a stream. */
class Reader {
  private buf: Buffer = Buffer.alloc(0);
  private readonly it: AsyncIterator<Buffer>;
  constructor(stream: AsyncIterable<Buffer>) {
    this.it = stream[Symbol.asyncIterator]();
  }
  private async more(): Promise<void> {
    const next = await this.it.next();
    if (next.done) throw new ArchiveProblem('The package ended too early.');
    this.buf = this.buf.length ? Buffer.concat([this.buf, next.value]) : next.value;
  }
  async take(n: number): Promise<Buffer> {
    while (this.buf.length < n) await this.more();
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
  async *pieces(n: number): AsyncGenerator<Buffer> {
    let left = n;
    while (left > 0) {
      if (!this.buf.length) await this.more();
      const piece = this.buf.subarray(0, Math.min(left, this.buf.length));
      this.buf = this.buf.subarray(piece.length);
      left -= piece.length;
      yield piece;
    }
  }
  /** True when nothing follows. */
  async ended(): Promise<boolean> {
    if (this.buf.length) return false;
    const next = await this.it.next();
    if (next.done) return true;
    this.buf = next.value;
    return this.buf.length === 0 ? this.ended() : false;
  }
}

/**
 * Writes a package's files into dest, which should be empty. Returns the paths written.
 * maxBytes caps what is written in all, against a package that unpacks into far more than it holds.
 */
export async function unpack(stream: AsyncIterable<Buffer>, dest: string, maxBytes: number, onProgress?: (bytes: number) => void): Promise<string[]> {
  const root = path.resolve(dest);
  const reader = new Reader(stream);
  const written: string[] = [];
  let total = 0;
  for (;;) {
    const length = (await reader.take(4)).readUInt32BE();
    if (length === 0) break;
    if (length > MAX_HEADER) throw new ArchiveProblem('The package is damaged.');
    let header: { p?: unknown; s?: unknown };
    try {
      header = JSON.parse((await reader.take(length)).toString('utf8')) as { p?: unknown; s?: unknown };
    } catch {
      throw new ArchiveProblem('The package is damaged.');
    }
    const rel = safePath(header.p);
    const size = header.s;
    if (!rel || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new ArchiveProblem('The package is damaged.');
    const target = path.resolve(root, ...rel.split('/'));
    if (!target.startsWith(root + path.sep)) throw new ArchiveProblem('The package is damaged.');
    total += size;
    if (total > maxBytes) throw new ArchiveProblem('The package is larger than this app restores.');
    if (written.length >= MAX_FILES) throw new ArchiveProblem('The package has more files than this app restores.');
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const out = await fs.promises.open(target, 'w', 0o600);
    try {
      for await (const piece of reader.pieces(size)) {
        await out.write(piece);
        onProgress?.(piece.length);
      }
    } finally {
      await out.close();
    }
    written.push(rel);
  }
  if (!(await reader.ended())) throw new ArchiveProblem('The package is damaged.');
  return written;
}
