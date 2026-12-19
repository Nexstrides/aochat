/** The desktop app's sync client and keys, against this server on a real port. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverAddress, SyncClient, SyncError, UNAVAILABLE } from '../../desktop/src/sync/client';
import { claimProof, claimValid, newDataKey, newRecoveryCode, passwordKeys, readRecoveryCode, recoveryKeys, unwrapKey, wrapKey } from '../../desktop/src/sync/crypto';
import { createApp } from '../src/app.js';
import { PackageFiles } from '../src/packages.js';
import { openDatabase, Store } from '../src/store.js';

const KDF = { name: 'scrypt' as const, N: 2 ** 15, r: 8, p: 1 };
const OLD_PC = { id: 'old-pc-0001', name: 'Old PC', platform: 'win32' };
const NEW_PC = { id: 'new-pc-0002', name: 'New PC', platform: 'win32' };
const b64 = (b: Buffer) => b.toString('base64');

let dir: string;
let server: http.Server;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-sync-client-'));
  const app = createApp({
    store: new Store(openDatabase(':memory:')),
    files: new PackageFiles(dir),
    config: { host: '127.0.0.1', port: 0, dataDir: dir, secret: Buffer.alloc(32, 1), maxBytes: 1 << 20, maxTotalBytes: 1 << 24, maxUsers: 10, signup: true, sessionDays: 1, logDays: 90, release: 'test' },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the desktop sync client', () => {
  it('takes only server addresses that keep the connection private', () => {
    expect(serverAddress('https://sync.aochat.nexstrides.org/')).toBe('https://sync.aochat.nexstrides.org');
    expect(serverAddress('http://127.0.0.1:4730')).toBe('http://127.0.0.1:4730');
    expect(serverAddress('http://sync.example.com')).toBeNull();
    expect(serverAddress('https://user:pw@sync.example.com')).toBeNull();
    expect(serverAddress('https://sync.example.com/path')).toBeNull();
    expect(serverAddress('ftp://sync.example.com')).toBeNull();
    expect(serverAddress('not a url')).toBeNull();
  });

  it('says plainly when the server is not there, or answers like a proxy in front of a stopped service', async () => {
    const closed = await new Promise<number>((resolve) => {
      const s = http.createServer().listen(0, '127.0.0.1', () => {
        const port = (s.address() as AddressInfo).port;
        s.close(() => resolve(port));
      });
    });
    const err = await new SyncClient(`http://127.0.0.1:${closed}`).prelogin('a@example.com').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect(err).toMatchObject({ code: 'unavailable', message: UNAVAILABLE });
    const proxy = http.createServer((req, res) => {
      if (req.url?.includes('prelogin')) res.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad gateway</h1>');
      else res.writeHead(302, { location: 'http://elsewhere.test/' }).end();
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const at = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    await expect(new SyncClient(at).prelogin('a@example.com')).rejects.toMatchObject({ code: 'unavailable', message: UNAVAILABLE });
    // Redirects are not followed: a captive portal gets nothing.
    await expect(new SyncClient(at).status()).rejects.toMatchObject({ code: 'unavailable' });
    proxy.close();
  });

  it('signs up, moves a package to a new computer, and lets the old one verify the move', async () => {
    const email = 'ana@example.com';
    const password = 'A long sync passphrase 1';
    const salt = crypto.randomBytes(16);
    const pw = await passwordKeys(password, salt, KDF);
    const dataKey = newDataKey();
    const code = newRecoveryCode();
    const rk = recoveryKeys(readRecoveryCode(code)!, email);
    const oldPc = new SyncClient(base);
    const signup = await oldPc.signup({
      email,
      salt: b64(salt),
      kdf: KDF,
      authKey: b64(pw.authKey),
      wrappedKey: wrapKey(pw.kek, dataKey),
      recovery: { authKey: b64(rk.authKey), wrappedKey: wrapKey(rk.kek, dataKey) },
      device: OLD_PC,
    });
    oldPc.setToken(signup.token);

    const file = path.join(dir, 'outbox');
    const body = crypto.randomBytes(300_000);
    fs.writeFileSync(file, body);
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');
    const seen: number[] = [];
    const info = await oldPc.upload(file, body.length, sha256, (done) => seen.push(done));
    expect(info).toMatchObject({ size: body.length, sha256, device: { id: OLD_PC.id } });
    expect(seen.at(-1)).toBe(body.length);

    // The new computer: the password alone gets the key.
    const newPc = new SyncClient(base);
    const pre = await newPc.prelogin(email);
    expect(pre).toEqual({ salt: b64(salt), kdf: KDF });
    const again = await passwordKeys(password, Buffer.from(pre.salt, 'base64'), pre.kdf);
    const login = await newPc.login({ email, authKey: b64(again.authKey), device: NEW_PC });
    newPc.setToken(login.token);
    const key = unwrapKey(again.kek, login.wrappedKey)!;
    expect(key.equals(dataKey)).toBe(true);
    const inbox = path.join(dir, 'inbox');
    const status = await newPc.status();
    await newPc.download(inbox, status.package!);
    expect(fs.readFileSync(inbox).equals(body)).toBe(true);
    const at = Date.now();
    await newPc.claim({ at, sha256, proof: claimProof(key, NEW_PC.id, at, sha256) });

    // The old computer sees a move it can trust, and cannot upload over it.
    const seenOld = await oldPc.status();
    expect(seenOld.active).toMatchObject({ id: NEW_PC.id });
    expect(claimValid(dataKey, seenOld.claim!)).toBe(true);
    expect(seenOld.claim!.sha256).toBe(sha256);
    await expect(oldPc.upload(file, body.length, sha256)).rejects.toMatchObject({ code: 'moved' });

    // The recovery code also opens the key.
    const rec = await new SyncClient(base).recover({ email, authKey: b64(recoveryKeys(readRecoveryCode(code.toLowerCase())!, email).authKey), device: NEW_PC });
    expect(unwrapKey(rk.kek, rec.wrappedKey)!.equals(dataKey)).toBe(true);

    // A download that does not match what the server described is refused.
    await expect(newPc.download(inbox, { ...status.package!, sha256: 'f'.repeat(64) })).rejects.toMatchObject({ code: 'changed' });
    await expect(new SyncClient(base, 'not-a-token').status()).rejects.toMatchObject({ code: 'unauthorized' });
  });
});
