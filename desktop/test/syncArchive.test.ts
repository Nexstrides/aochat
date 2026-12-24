import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pack, safePath, unpack } from '../src/sync/archive';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-archive-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function bytes(gen: AsyncIterable<Buffer>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const b of gen) out.push(b);
  return Buffer.concat(out);
}

/** A package written by hand, for paths pack() would refuse. */
function raw(entries: Array<{ p: unknown; s: number; data?: Buffer }>, end = true): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const header = Buffer.from(JSON.stringify({ p: e.p, s: e.s }));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.length);
    parts.push(len, header, e.data ?? Buffer.alloc(Math.max(e.s, 0)));
  }
  if (end) parts.push(Buffer.alloc(4));
  return Buffer.concat(parts);
}

describe('sync archives', () => {
  it('pack files and bytes and unpack them as they were', async () => {
    const src = path.join(dir, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'db'), 'database');
    fs.writeFileSync(path.join(src, 'big'), Buffer.alloc(700_000, 7));
    const packed = await bytes(
      pack([
        { path: 'workspace/aochat.db', file: path.join(src, 'db') },
        { path: `partitions/web-${ID}/IndexedDB/x.leveldb/000003.log`, file: path.join(src, 'big') },
        { path: 'workspace/gone', file: path.join(src, 'missing') },
        { path: 'manifest.json', data: Buffer.from('{"format":1}') },
      ]),
    );
    const out = path.join(dir, 'out');
    const written = await unpack(Readable.from([packed]), out, 10_000_000);
    expect(written).toEqual(['workspace/aochat.db', `partitions/web-${ID}/IndexedDB/x.leveldb/000003.log`, 'manifest.json']);
    expect(fs.readFileSync(path.join(out, 'workspace', 'aochat.db'), 'utf8')).toBe('database');
    expect(fs.readFileSync(path.join(out, 'partitions', `web-${ID}`, 'IndexedDB', 'x.leveldb', '000003.log')).equals(Buffer.alloc(700_000, 7))).toBe(true);
    // Read in pieces that split headers and lengths too.
    const pieces = Array.from({ length: Math.ceil(packed.length / 997) }, (_, i) => packed.subarray(i * 997, i * 997 + 997));
    expect(await unpack(Readable.from(pieces), path.join(dir, 'out2'), 10_000_000)).toHaveLength(3);
  });

  it('accept only paths that belong in a package', () => {
    expect(safePath('workspace/aochat.db')).toBe('workspace/aochat.db');
    expect(safePath(`partitions/web-${ID}/Local Storage/leveldb/CURRENT`)).not.toBeNull();
    expect(safePath('env/.env')).toBe('env/.env');
    for (const bad of [
      '../outside',
      '/etc/passwd',
      'workspace/../../outside',
      'workspace/./x',
      'workspace\\..\\x',
      'C:/Windows/x',
      'workspace/a:b',
      'workspace/',
      'workspace//x',
      'other/x',
      'partitions/web-nope/x',
      'workspace/con',
      'workspace/NUL.txt',
      'workspace/trailing.',
      'env/other',
      'x'.repeat(600),
      42,
    ]) {
      expect(safePath(bad), String(bad)).toBeNull();
    }
  });

  it('refuse damaged packages, and stop at the size limit', async () => {
    const out = path.join(dir, 'out');
    await expect(unpack(Readable.from([raw([{ p: '../evil', s: 1 }])]), out, 1000)).rejects.toThrow(/damaged/);
    await expect(unpack(Readable.from([raw([{ p: 'workspace/a', s: -1 }])]), out, 1000)).rejects.toThrow(/damaged/);
    await expect(unpack(Readable.from([raw([{ p: 'workspace/a', s: 5000 }])]), out, 1000)).rejects.toThrow(/larger/);
    await expect(unpack(Readable.from([raw([{ p: 'workspace/a', s: 10 }], false)]), out, 1000)).rejects.toThrow(/ended too early/);
    await expect(unpack(Readable.from([Buffer.concat([raw([{ p: 'workspace/a', s: 1 }]), Buffer.from('more')])]), out, 1000)).rejects.toThrow(/damaged/);
    expect(fs.existsSync(path.join(dir, 'evil'))).toBe(false);
  });
});
