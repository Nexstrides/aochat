import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { Auth, AuthStore, PinStore, type SignupMode } from '../src/auth/index.js';
import { hashPassword, verifyPassword } from '../src/auth/passwords.js';
import { createDriverRegistry } from '../src/connectors/index.js';
import { SecretBox } from '../src/crypto.js';
import { openDatabase } from '../src/db/index.js';
import { Store } from '../src/db/store.js';
import { createApp } from '../src/http/app.js';
import { createLogger } from '../src/logger.js';
import { AccountManager } from '../src/services/accountManager.js';
import { waitFor } from './helpers.js';

const logger = createLogger('test', 'error');
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function setup(signup: SignupMode = 'open', desktop = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-auth-'));
  const db = openDatabase(':memory:');
  const store = new Store(db, new SecretBox('t'));
  const authStore = new AuthStore(db);
  const drivers = createDriverRegistry({ telegram: { apiId: null, apiHash: null }, platforms: [], demo: true, demoOptions: { intervalMs: 0, replyDelayMs: 50 } });
  const ended: string[] = [];
  const manager = new AccountManager(store, drivers, { toUser() {} }, logger, path.join(dir, 'cache'));
  const pins = { store: new PinStore(db, new SecretBox('t')), token: 'from the window' };
  const options = {
    store: authStore,
    manager,
    logger,
    signup,
    sessionTtlMs: 24 * 3600_000,
    secureCookies: 'auto' as const,
    onSessionsEnded: (ids: string[]) => ended.push(...ids),
  };
  const auth = new Auth(desktop ? { ...options, pins } : options);
  const app = createApp({ manager, store, logger, resolveUser: auth.resolveUserId, guards: [auth.originCheck], publicRouters: [auth.router()] });
  cleanups.push(async () => {
    auth.close();
    await manager.shutdown();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  /** What happens to sign-ins when the app is started again. */
  const restart = () => new Auth({ ...options, pins }).close();
  return { app, db, store, authStore, manager, ended, restart };
}

const alice = { name: 'Alice', email: 'Alice@Example.com', password: 'correct horse battery' };
const bob = { name: 'Bob', email: 'bob@example.com', password: 'another long password' };

async function addDemo(agent: ReturnType<typeof request.agent>) {
  const start = await agent.post('/api/logins').send({ platform: 'demo' }).expect(201);
  const done = await agent.post(`/api/logins/${start.body.loginId}`).send({ values: { name: 'D' } }).expect(200);
  return done.body.step.accountId as string;
}

describe('signing in with a PIN', () => {
  const shell = { 'X-AOChat-Shell': 'from the window' };
  const wrong = async (app: ReturnType<typeof setup>['app'], userId: string, pin = '000111') =>
    (await request(app).post('/api/auth/pin/login').set(shell).send({ userId, pin }).expect(401)).body.error as string;

  async function withPin() {
    const server = setup('open', true);
    const agent = request.agent(server.app);
    const { id } = (await agent.post('/api/auth/signup').send(alice).expect(201)).body.user;
    await agent.put('/api/auth/pin').set(shell).send({ password: alice.password, pin: '482913' }).expect(200);
    return { ...server, agent, id: id as string };
  }

  it('opens the workspace without email or password', async () => {
    const { app, db, id } = await withPin();
    expect((await request(app).get('/api/auth/pin').set(shell).expect(200)).body).toEqual([{ userId: id, name: 'Alice', blocked: false, atStart: false }]);
    const fresh = request.agent(app);
    expect((await fresh.post('/api/auth/pin/login').set(shell).send({ userId: id, pin: '482913' }).expect(200)).body.user.id).toBe(id);
    await fresh.get('/api/accounts').expect(200);
    expect(JSON.stringify(db.prepare('SELECT * FROM pins').all())).not.toMatch(/482913|scrypt/);
  });

  it('is there only for the window of the desktop app', async () => {
    const { app, agent, id } = await withPin();
    await request(app).get('/api/auth/pin').expect(404);
    await request(app).get('/api/auth/pin').set('X-AOChat-Shell', 'a guess').expect(404);
    await request(app).post('/api/auth/pin/login').send({ userId: id, pin: '482913' }).expect(404);
    await agent.delete('/api/auth/pin').expect(404);
    await request(setup().app).get('/api/auth/pin').set(shell).expect(404);
  });

  it('needs the password to be set, and refuses PINs that are easy to guess', async () => {
    const { agent, app } = await withPin();
    const set = (body: object) => agent.put('/api/auth/pin').set(shell).send(body);
    await set({ password: 'not the password', pin: '582914' }).expect(400);
    for (const pin of ['123', '1234', '987654', '7777', '12a4', '1'.repeat(13), '']) await set({ password: alice.password, pin }).expect(400);
    await request(app).put('/api/auth/pin').set(shell).send({ password: alice.password, pin: '582914' }).expect(401);
  });

  it('stops after five wrong PINs, even when they come at once, until the password is used', async () => {
    const { app, db, id, restart } = await withPin();
    expect(await wrong(app, id)).toBe('This PIN is not right. You have 4 tries left.');
    const answers = await Promise.all(Array.from({ length: 12 }, () => wrong(app, id)));
    expect(answers.filter((a) => a.startsWith('This PIN'))).toHaveLength(3);
    expect(db.prepare('SELECT failures FROM pins').get()).toEqual({ failures: 5 });
    // The right PIN is too late now, and starting the app again does not help.
    restart();
    expect(await wrong(app, id, '482913')).toBe('Too many wrong PINs. Please sign in with your password.');
    expect((await request(app).get('/api/auth/pin').set(shell)).body[0].blocked).toBe(true);
    await request(app).post('/api/auth/login').send({ email: alice.email, password: alice.password }).expect(200);
    await request(app).post('/api/auth/pin/login').set(shell).send({ userId: id, pin: '482913' }).expect(200);
  });

  it('can be asked for at every start, changed and removed', async () => {
    const { app, agent, id, restart } = await withPin();
    restart();
    await agent.get('/api/auth/me').expect(200);
    expect((await agent.patch('/api/auth/pin').set(shell).send({ atStart: true }).expect(200)).body[0].atStart).toBe(true);
    restart();
    await agent.get('/api/auth/me').expect(401);
    await agent.post('/api/auth/pin/login').set(shell).send({ userId: id, pin: '482913' }).expect(200);
    await agent.put('/api/auth/pin').set(shell).send({ password: alice.password, pin: '730164' }).expect(200);
    await wrong(app, id, '482913');
    expect((await agent.delete('/api/auth/pin').set(shell).expect(200)).body).toEqual([]);
    await wrong(app, id, '730164');
    restart();
    await agent.get('/api/auth/me').expect(200);
  });

  it('keeps people on one computer apart, and goes when the user does', async () => {
    const { app, agent, id, db } = await withPin();
    const other = request.agent(app);
    const bobId = (await other.post('/api/auth/signup').send(bob).expect(201)).body.user.id;
    await other.put('/api/auth/pin').set(shell).send({ password: bob.password, pin: '905172' }).expect(200);
    await wrong(app, bobId, '482913');
    expect((await request(app).post('/api/auth/pin/login').set(shell).send({ userId: bobId, pin: '905172' }).expect(200)).body.user.name).toBe('Bob');
    await agent.delete('/api/auth/me').send({ password: alice.password }).expect(204);
    expect(db.prepare('SELECT user_id FROM pins').all()).toEqual([{ user_id: bobId }]);
    expect(id).not.toBe(bobId);
  });
});

describe('passwords', () => {
  it('hashes with a random salt and verifies', async () => {
    const a = await hashPassword('hunter2hunter2');
    const b = await hashPassword('hunter2hunter2');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('hunter2hunter2', a)).toBe(true);
    expect(await verifyPassword('wrong', a)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('sign up and sign in', () => {
  it('requires sign-in for the workspace API', async () => {
    const { app } = setup();
    await request(app).get('/api/accounts').expect(401);
    await request(app).get('/api/auth/me').expect(401);
    expect((await request(app).get('/api/auth/session').expect(200)).body).toEqual({ user: null });
    await request(app).get('/api/health').expect(200);
  });

  it('signs up, sets a hardened session cookie, and signs in again', async () => {
    const { app } = setup();
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/signup').send(alice).expect(201);
    expect(res.body.user).toMatchObject({ name: 'Alice', email: 'alice@example.com' });
    expect(res.body.user.password_hash).toBeUndefined();
    const cookie = res.headers['set-cookie']![0]!;
    expect(cookie).toMatch(/aochat_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Secure/); // plain HTTP in tests

    expect((await agent.get('/api/auth/me').expect(200)).body.user.email).toBe('alice@example.com');
    expect((await agent.get('/api/auth/session').expect(200)).body.user.email).toBe('alice@example.com');
    await agent.get('/api/accounts').expect(200);

    await agent.post('/api/auth/logout').expect(204);
    await agent.get('/api/auth/me').expect(401);

    await agent.post('/api/auth/login').send({ email: 'ALICE@example.com', password: alice.password }).expect(200);
    await agent.get('/api/auth/me').expect(200);
  });

  it('marks cookies Secure behind an HTTPS proxy', async () => {
    const { app } = setup();
    const res = await request(app).post('/api/auth/signup').set('X-Forwarded-Proto', 'https').send(alice).expect(201);
    expect(res.headers['set-cookie']![0]).toMatch(/Secure/);
  });

  it('rejects bad input, duplicate emails and wrong passwords', async () => {
    const { app } = setup();
    expect((await request(app).post('/api/auth/signup').send({ ...alice, password: 'short' }).expect(400)).body.error).toMatch(/8 characters/);
    expect((await request(app).post('/api/auth/signup').send({ ...alice, email: 'nope' }).expect(400)).body.error).toMatch(/valid email/);
    await request(app).post('/api/auth/signup').send(alice).expect(201);
    expect((await request(app).post('/api/auth/signup').send(alice).expect(409)).body.error).toMatch(/already exists/);
    const wrong = await request(app).post('/api/auth/login').send({ email: alice.email, password: 'wrong password' }).expect(401);
    const unknown = await request(app).post('/api/auth/login').send({ email: 'ghost@example.com', password: 'whatever123' }).expect(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it('slows down one address that sends too many requests', async () => {
    const { app } = setup();
    for (let i = 0; i < 120; i++) await request(app).get('/api/auth/config').expect(200);
    const res = await request(app).get('/api/auth/session').expect(429);
    expect(res.body.error).toMatch(/Too many requests/);
    expect(res.headers['ratelimit-policy']).toBeDefined();
  });

  it('slows down a user who starts too many account sign-ins', async () => {
    const { app } = setup();
    const agent = request.agent(app);
    await agent.post('/api/auth/signup').send(alice).expect(201);
    const other = request.agent(app);
    await other.post('/api/auth/signup').send(bob).expect(201);
    for (let i = 0; i < 30; i++) await agent.delete('/api/logins/none');
    expect((await agent.post('/api/logins').send({ platform: 'demo' }).expect(429)).body.error).toMatch(/Too many tries/);
    // Another user on the same server, from the same address, is not affected.
    await other.post('/api/logins').send({ platform: 'demo' }).expect(201);
  });

  it('rate limits repeated failed sign-ins', async () => {
    const { app } = setup();
    await request(app).post('/api/auth/signup').send(alice).expect(201);
    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/auth/login').send({ email: alice.email, password: `bad-${i}-password` }).expect(401);
    }
    const blocked = await request(app).post('/api/auth/login').send({ email: alice.email, password: alice.password }).expect(429);
    expect(blocked.body.error).toMatch(/Too many attempts/);
  });

  it('honours sign-up modes', async () => {
    const first = setup('first-user');
    expect((await request(first.app).get('/api/auth/config').expect(200)).body).toMatchObject({ signupAllowed: true, hasUsers: false });
    await request(first.app).post('/api/auth/signup').send(alice).expect(201);
    await request(first.app).post('/api/auth/signup').send(bob).expect(403);
    expect((await request(first.app).get('/api/auth/config').expect(200)).body.signupAllowed).toBe(false);

    const closed = setup('closed');
    await request(closed.app).post('/api/auth/signup').send(alice).expect(403);
  });

  it('blocks cross-site state-changing requests', async () => {
    const { app } = setup();
    const agent = request.agent(app);
    await agent.post('/api/auth/signup').send(alice).expect(201);
    const blocked = await agent.post('/api/logins').set('Origin', 'https://evil.example').send({ platform: 'demo' }).expect(403);
    expect(blocked.body.error).toMatch(/Cross-site/);
    await agent.post('/api/logins').set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send({ platform: 'demo' }).expect(201);
    // Reads are not blocked by the origin check.
    await agent.get('/api/accounts').set('Origin', 'https://evil.example').expect(200);
  });
});

describe('workspaces are private to each user', () => {
  it('keeps accounts, chats and contacts separate', async () => {
    const { app, store } = setup();
    const a = request.agent(app);
    const b = request.agent(app);
    await a.post('/api/auth/signup').send(alice).expect(201);
    await b.post('/api/auth/signup').send(bob).expect(201);
    const accountId = await addDemo(a);
    await waitFor(() => store.getAccountDTO(accountId)?.status === 'connected' && store.listChats(store.getAccountRow(accountId)!.user_id).length > 0);

    expect((await a.get('/api/accounts').expect(200)).body).toHaveLength(1);
    expect((await b.get('/api/accounts').expect(200)).body).toHaveLength(0);
    const chats = (await a.get('/api/chats').expect(200)).body as Array<{ id: string }>;
    expect(chats.length).toBeGreaterThan(0);
    expect((await b.get('/api/chats').expect(200)).body).toHaveLength(0);

    const chatId = chats[0]!.id;
    await b.get(`/api/chats/${chatId}/messages`).expect(404);
    await b.post(`/api/chats/${chatId}/messages`).send({ text: 'sneaky' }).expect(404);
    await b.patch(`/api/accounts/${accountId}`).send({ enabled: false }).expect(404);
    await b.delete(`/api/accounts/${accountId}`).expect(404);
    expect(store.getAccountDTO(accountId)).toBeDefined();
  });
});

describe('sessions and account management', () => {
  it('lists sessions, revokes others, and changing the password signs out other devices', async () => {
    const { app, ended } = setup();
    const laptop = request.agent(app);
    const phone = request.agent(app);
    await laptop.post('/api/auth/signup').send(alice).expect(201);
    await phone.post('/api/auth/login').send({ email: alice.email, password: alice.password }).expect(200);

    const sessions = (await laptop.get('/api/auth/sessions').expect(200)).body as Array<{ id: string; current: boolean }>;
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);

    await laptop.post('/api/auth/password').send({ currentPassword: 'nope', newPassword: 'brand new password' }).expect(400);
    await laptop.post('/api/auth/password').send({ currentPassword: alice.password, newPassword: 'brand new password' }).expect(200);
    await phone.get('/api/auth/me').expect(401);
    await laptop.get('/api/auth/me').expect(200);
    expect(ended).toHaveLength(1);

    await phone.post('/api/auth/login').send({ email: alice.email, password: 'brand new password' }).expect(200);
    const revoked = (await laptop.post('/api/auth/sessions/revoke-others').expect(200)).body;
    expect(revoked.revoked).toBe(1);
    await phone.get('/api/auth/me').expect(401);
  });

  it('updates the profile name and deletes the account with its data', async () => {
    const { app, store, authStore } = setup();
    const agent = request.agent(app);
    await agent.post('/api/auth/signup').send(alice).expect(201);
    expect((await agent.patch('/api/auth/me').send({ name: 'Alice Cooper' }).expect(200)).body.user.name).toBe('Alice Cooper');
    const accountId = await addDemo(agent);
    await waitFor(() => store.getAccountDTO(accountId)?.status === 'connected');

    await agent.delete('/api/auth/me').send({ password: 'wrong' }).expect(400);
    await agent.delete('/api/auth/me').send({ password: alice.password }).expect(204);
    await agent.get('/api/auth/me').expect(401);
    expect(authStore.countUsers()).toBe(0);
    expect(store.getAccountDTO(accountId)).toBeUndefined();
  });

  it('gives workspace data from before sign-in existed to the first user', async () => {
    const { app, store } = setup();
    // Data created by milestone 1, which ran as a single local user.
    const legacy = store.insertAccount({ userId: 'local', platform: 'demo', externalId: 'old', profileName: 'Old', credentials: { name: 'Old', seed: 5 } });
    store.saveSettings('local', { ...store.getSettings('local'), theme: 'dark' });

    const a = request.agent(app);
    await a.post('/api/auth/signup').send(alice).expect(201);
    const accounts = (await a.get('/api/accounts').expect(200)).body as Array<{ id: string }>;
    expect(accounts.map((x) => x.id)).toEqual([legacy.id]);
    expect((await a.get('/api/settings').expect(200)).body.theme).toBe('dark');

    const b = request.agent(app);
    await b.post('/api/auth/signup').send(bob).expect(201);
    expect((await b.get('/api/accounts').expect(200)).body).toHaveLength(0);
  });
});
