import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYNC_API, type SyncStatus } from '@aochat/shared';
import { createApp } from '../src/app.js';
import type { SyncConfig } from '../src/config.js';
import { PackageFiles } from '../src/packages.js';
import { LOCK_MS, MAX_FAILURES, openDatabase, Store } from '../src/store.js';

const b64 = (bytes: number) => crypto.randomBytes(bytes).toString('base64');
const KDF = { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 };
const OLD_PC = { id: 'old-pc-0001', name: 'Old PC' };
const NEW_PC = { id: 'new-pc-0002', name: 'New PC' };

let dir: string;
let clock: number;
let config: SyncConfig;
let files: PackageFiles;

function app(overrides: Partial<SyncConfig> = {}) {
  config = {
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    secret: Buffer.alloc(32, 7),
    maxBytes: 1024,
    maxTotalBytes: 4096,
    maxUsers: 10,
    signup: true,
    sessionDays: 180,
    logDays: 90,
    release: 'test',
    ...overrides,
  };
  files = new PackageFiles(dir);
  return createApp({ store: new Store(openDatabase(':memory:')), files, config, now: () => clock });
}

function account() {
  return {
    email: `Someone${crypto.randomInt(1e9)}@Example.com`,
    salt: b64(16),
    kdf: KDF,
    authKey: b64(32),
    wrappedKey: b64(60),
    recovery: { authKey: b64(32), wrappedKey: b64(60) },
    device: OLD_PC,
  };
}

async function signUp(server: ReturnType<typeof app>, acc = account()) {
  const res = await request(server).post(`${SYNC_API}/signup`).send(acc).expect(201);
  return { acc, token: res.body.token as string };
}

function upload(server: ReturnType<typeof app>, token: string, body: Buffer, sha = crypto.createHash('sha256').update(body).digest('hex')) {
  return request(server).put(`${SYNC_API}/package`).set('Authorization', `Bearer ${token}`).set('X-AOChat-SHA256', sha).set('Content-Type', 'application/octet-stream').send(body);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-sync-'));
  clock = 1_800_000_000_000;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('accounts', () => {
  it('signs up, signs in with the same key and refuses a wrong one', async () => {
    const server = app();
    const { acc } = await signUp(server);
    const ok = await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: NEW_PC }).expect(200);
    expect(ok.body.wrappedKey).toBe(acc.wrappedKey);
    expect(ok.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const bad = await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: b64(32), device: NEW_PC }).expect(401);
    expect(bad.body).toEqual({ error: 'Wrong email or password.', code: 'wrong-password' });
    // Unknown emails get the same answer.
    const unknown = await request(server).post(`${SYNC_API}/login`).send({ email: 'nobody@example.com', authKey: acc.authKey, device: NEW_PC }).expect(401);
    expect(unknown.body).toEqual(bad.body);
  });

  it('keeps emails in lower case and refuses a second account for the same one', async () => {
    const server = app();
    const { acc } = await signUp(server);
    await request(server).post(`${SYNC_API}/signup`).send({ ...account(), email: acc.email.toUpperCase() }).expect(409);
    await request(server).post(`${SYNC_API}/login`).send({ email: acc.email.toLowerCase(), authKey: acc.authKey, device: NEW_PC }).expect(200);
  });

  it('gives a stable made-up salt for unknown emails, and the real one otherwise', async () => {
    const server = app();
    const { acc } = await signUp(server);
    const known = await request(server).post(`${SYNC_API}/prelogin`).send({ email: acc.email }).expect(200);
    expect(known.body).toEqual({ salt: acc.salt, kdf: KDF });
    const a = await request(server).post(`${SYNC_API}/prelogin`).send({ email: 'nobody@example.com' }).expect(200);
    const b = await request(server).post(`${SYNC_API}/prelogin`).send({ email: 'Nobody@Example.com' }).expect(200);
    expect(a.body).toEqual(b.body);
    expect(Buffer.from(a.body.salt, 'base64')).toHaveLength(16);
    expect(a.body.kdf).toEqual(KDF);
  });

  it('refuses weak key settings and malformed keys', async () => {
    const server = app();
    await request(server).post(`${SYNC_API}/signup`).send({ ...account(), kdf: { ...KDF, N: 1024 } }).expect(400);
    await request(server).post(`${SYNC_API}/signup`).send({ ...account(), authKey: 'short' }).expect(400);
    await request(server).post(`${SYNC_API}/signup`).send({ ...account(), wrappedKey: 'x'.repeat(80) + '=' }).expect(400);
    await request(server).post(`${SYNC_API}/signup`).send('{not json').set('Content-Type', 'application/json').expect(400);
  });

  it('locks an account after too many wrong passwords, also for the right one, until the wait is over', async () => {
    const server = app();
    const { acc } = await signUp(server);
    for (let i = 0; i < MAX_FAILURES; i++) {
      await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: b64(32), device: NEW_PC }).expect(401);
    }
    const locked = await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: NEW_PC }).expect(429);
    expect(locked.body.code).toBe('rate-limited');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    clock += LOCK_MS + 1;
    await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: NEW_PC }).expect(200);
  });

  it('limits sign-ups from one address', async () => {
    const server = app({ maxUsers: 100 });
    for (let i = 0; i < 5; i++) await signUp(server);
    const res = await request(server).post(`${SYNC_API}/signup`).send(account()).expect(429);
    expect(res.body.code).toBe('rate-limited');
  });

  it('closes sign-up when told to, or when the server is full', async () => {
    await request(app({ signup: false })).post(`${SYNC_API}/signup`).send(account()).expect(403);
    const server = app({ maxUsers: 1 });
    await signUp(server);
    const res = await request(server).post(`${SYNC_API}/signup`).send(account()).expect(403);
    expect(res.body.code).toBe('signup-closed');
  });

  it('recovers with the recovery code, then sets a new password and signs out the other computers', async () => {
    const server = app();
    const { acc, token: oldToken } = await signUp(server);
    await request(server).post(`${SYNC_API}/recover`).send({ email: acc.email, authKey: b64(32), device: NEW_PC }).expect(401);
    const rec = await request(server).post(`${SYNC_API}/recover`).send({ email: acc.email, authKey: acc.recovery.authKey, device: NEW_PC }).expect(200);
    expect(rec.body.wrappedKey).toBe(acc.recovery.wrappedKey);
    const next = { salt: b64(16), kdf: KDF, authKey: b64(32), wrappedKey: b64(60) };
    await request(server).post(`${SYNC_API}/password`).set('Authorization', `Bearer ${rec.body.token}`).send(next).expect(204);
    await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: NEW_PC }).expect(401);
    const login = await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: next.authKey, device: NEW_PC }).expect(200);
    expect(login.body.wrappedKey).toBe(next.wrappedKey);
    await request(server).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${oldToken}`).expect(401);
    // Without the recovery code a moment ago, a new password needs the current one.
    await request(server).post(`${SYNC_API}/password`).set('Authorization', `Bearer ${login.body.token}`).send({ ...next, authKey: b64(32) }).expect(401);
  });

  it('only lets the recovery session set a password without the old one for a short while', async () => {
    const server = app();
    const { acc } = await signUp(server);
    const rec = await request(server).post(`${SYNC_API}/recover`).send({ email: acc.email, authKey: acc.recovery.authKey, device: NEW_PC }).expect(200);
    clock += 16 * 60_000;
    await request(server).post(`${SYNC_API}/password`).set('Authorization', `Bearer ${rec.body.token}`).send({ salt: b64(16), kdf: KDF, authKey: b64(32), wrappedKey: b64(60) }).expect(401);
  });

  it('needs a valid token, ends sessions on sign-out and after the set time', async () => {
    const server = app({ sessionDays: 1 });
    const { token } = await signUp(server);
    await request(server).get(`${SYNC_API}/status`).expect(401);
    await request(server).get(`${SYNC_API}/status`).set('Authorization', 'Bearer nonsense').expect(401);
    await request(server).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${token}`).expect(200);
    clock += 2 * 24 * 3600_000;
    await request(server).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${token}`).expect(401);
    const { acc } = await signUp(server);
    const login = await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: OLD_PC }).expect(200);
    await request(server).post(`${SYNC_API}/logout`).set('Authorization', `Bearer ${login.body.token}`).expect(204);
    await request(server).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${login.body.token}`).expect(401);
  });

  it('deletes the account and its package with the password', async () => {
    const server = app();
    const { acc, token } = await signUp(server);
    await upload(server, token, Buffer.from('ciphertext')).expect(200);
    await request(server).delete(`${SYNC_API}/account`).set('Authorization', `Bearer ${token}`).send({ authKey: b64(32) }).expect(401);
    await request(server).delete(`${SYNC_API}/account`).set('Authorization', `Bearer ${token}`).send({ authKey: acc.authKey }).expect(204);
    expect(fs.readdirSync(files.dir)).toEqual([]);
    await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: OLD_PC }).expect(401);
  });
});

describe('packages', () => {
  it('stores a package as it came and gives it back', async () => {
    const server = app();
    const { token } = await signUp(server);
    const body = crypto.randomBytes(900);
    const sha = crypto.createHash('sha256').update(body).digest('hex');
    const up = await upload(server, token, body).expect(200);
    expect(up.body).toEqual({ size: 900, sha256: sha, uploadedAt: clock, device: OLD_PC });
    const down = await request(server).get(`${SYNC_API}/package`).set('Authorization', `Bearer ${token}`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(down.status).toBe(200);
    expect(down.headers['x-aochat-sha256']).toBe(sha);
    expect(Buffer.compare(down.body as Buffer, body)).toBe(0);
    const status = await request(server).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(status.body).toMatchObject({ package: { size: 900, sha256: sha }, active: OLD_PC, claim: null, maxBytes: 1024 });
  });

  it('refuses packages that are too large, damaged or without their checksum, and keeps the one it has', async () => {
    const server = app();
    const { token } = await signUp(server);
    const good = Buffer.from('the good package');
    await upload(server, token, good).expect(200);
    expect((await upload(server, token, crypto.randomBytes(1025)).expect(413)).body.code).toBe('too-large');
    await upload(server, token, Buffer.from('damaged'), 'a'.repeat(64)).expect(400);
    await request(server).put(`${SYNC_API}/package`).set('Authorization', `Bearer ${token}`).send(Buffer.from('x')).expect(400);
    const down = await request(server).get(`${SYNC_API}/package`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(down.text ?? (down.body as Buffer).toString()).toBe('the good package');
    expect(fs.readdirSync(files.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('stops uploads when all packages together would pass the total limit', async () => {
    const server = app({ maxTotalBytes: 1500 });
    const one = await signUp(server);
    const two = await signUp(server);
    await upload(server, one.token, crypto.randomBytes(1000)).expect(200);
    expect((await upload(server, two.token, crypto.randomBytes(600)).expect(507)).body.code).toBe('full');
    // Replacing a package counts only the difference.
    await upload(server, one.token, crypto.randomBytes(1000)).expect(200);
  });

  it('moves the accounts to the computer that claims them, and then refuses uploads from the old one', async () => {
    const server = app();
    const { acc, token: oldToken } = await signUp(server);
    await upload(server, oldToken, Buffer.from('first')).expect(200);
    const sha256 = (await upload(server, oldToken, Buffer.from('package')).expect(200)).body.sha256 as string;
    const login = await request(server).post(`${SYNC_API}/login`).send({ email: acc.email, authKey: acc.authKey, device: NEW_PC }).expect(200);
    const newToken = login.body.token as string;
    // Before the new computer has restored, it cannot upload over the package.
    expect((await upload(server, newToken, Buffer.from('empty')).expect(409)).body).toMatchObject({ code: 'moved', active: OLD_PC });
    const proof = b64(32);
    // A move of a package that is no longer the newest is refused.
    const older = crypto.createHash('sha256').update('first').digest('hex');
    expect((await request(server).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${newToken}`).send({ at: clock, sha256: older, proof }).expect(409)).body.code).toBe('changed');
    const claimed = await request(server).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${newToken}`).send({ at: clock, sha256, proof }).expect(200);
    expect((claimed.body as SyncStatus).claim).toEqual({ device: NEW_PC, at: clock, sha256, proof });
    expect((claimed.body as SyncStatus).active).toEqual(NEW_PC);
    expect((await upload(server, oldToken, Buffer.from('stale')).expect(409)).body).toMatchObject({ code: 'moved', active: NEW_PC });
    await upload(server, newToken, Buffer.from('newer')).expect(200);
    // The old computer learns about the move from the status.
    const status = await request(server).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${oldToken}`).expect(200);
    expect(status.body).toMatchObject({ active: NEW_PC, claim: { device: NEW_PC, at: clock, sha256, proof } });
  });

  it('refuses claims without a package or with a clock far off', async () => {
    const server = app();
    const { token } = await signUp(server);
    const sha256 = crypto.createHash('sha256').update('package').digest('hex');
    await request(server).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${token}`).send({ at: clock, sha256, proof: b64(32) }).expect(404);
    await upload(server, token, Buffer.from('package')).expect(200);
    await request(server).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${token}`).send({ at: clock + 3 * 24 * 3600_000, sha256, proof: b64(32) }).expect(400);
    await request(server).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${token}`).send({ at: clock, sha256, proof: 'short' }).expect(400);
    await request(server).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${token}`).send({ at: clock, proof: b64(32) }).expect(400);
  });

  it('says plainly when nothing was uploaded, and answers unknown routes with JSON', async () => {
    const server = app();
    const { token } = await signUp(server);
    expect((await request(server).get(`${SYNC_API}/package`).set('Authorization', `Bearer ${token}`).expect(404)).body.code).toBe('not-found');
    expect((await request(server).get('/somewhere').expect(404)).body.code).toBe('not-found');
    expect((await request(server).get(`${SYNC_API}/health`).expect(200)).body).toEqual({ ok: true, release: 'test' });
  });
});
