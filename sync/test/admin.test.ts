import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYNC_API } from '@aochat/shared';
import { setAdmin } from '../src/admin.js';
import { createApp } from '../src/app.js';
import type { SyncConfig } from '../src/config.js';
import { PackageFiles } from '../src/packages.js';
import { ADMIN_MAX_FAILURES, LOCK_MS, openDatabase, Store } from '../src/store.js';

const HOST = 'sync.test';
const ORIGIN = `http://${HOST}`;
const b64 = (n: number) => crypto.randomBytes(n).toString('base64');
const KDF = { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 };

let dir: string;
let clock: number;
let store: Store;
let files: PackageFiles;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-sync-admin-'));
  clock = 1_800_000_000_000;
  const config: SyncConfig = {
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    secret: Buffer.alloc(32, 7),
    maxBytes: 4096,
    maxTotalBytes: 1 << 20,
    maxUsers: 50,
    signup: true,
    sessionDays: 180,
    logDays: 90,
    release: 'test',
  };
  store = new Store(openDatabase(':memory:'));
  files = new PackageFiles(dir);
  app = createApp({ store, files, config, now: () => clock });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function user(device = { id: 'old-pc-0001', name: 'Old PC', platform: 'win32' }) {
  const acc = { email: `person${crypto.randomInt(1e9)}@example.com`, salt: b64(16), kdf: KDF, authKey: b64(32), wrappedKey: b64(60), recovery: { authKey: b64(32), wrappedKey: b64(60) }, device };
  const res = await request(app).post(`${SYNC_API}/signup`).send(acc).expect(201);
  const id = store.userByEmail(acc.email)!.id;
  return { acc, id, token: res.body.token as string };
}

function upload(token: string, body: Buffer) {
  return request(app)
    .put(`${SYNC_API}/package`)
    .set('Authorization', `Bearer ${token}`)
    .set('X-AOChat-SHA256', crypto.createHash('sha256').update(body).digest('hex'))
    .set('Content-Type', 'application/octet-stream')
    .send(body);
}

/** An admin's browser: keeps the cookie, and sends what a browser sends with a form. */
async function admin(email = 'boss@example.com') {
  const { password } = await setAdmin(store, email, clock);
  const agent = request.agent(app);
  await agent.post('/admin/login').set('Host', HOST).set('Origin', ORIGIN).type('form').send({ email, password }).expect(303);
  const csrfOf = async (url: string) => /name="csrf" value="([^"]+)"/.exec((await agent.get(url).set('Host', HOST).expect(200)).text)![1]!;
  const post = (url: string, form: Record<string, string>, origin = ORIGIN) => agent.post(url).set('Host', HOST).set('Origin', origin).type('form').send(form);
  const get = (url: string) => agent.get(url).set('Host', HOST);
  return { agent, password, csrfOf, post, get };
}

const events = (type?: string) => store.events(type ? { type } : {}, 1000).rows;

describe('the admin dashboard', () => {
  it('keeps everyone else out', async () => {
    expect((await request(app).get('/admin/').expect(303)).headers.location).toBe('/admin/login');
    await request(app).get('/admin/activity.csv').expect(303);
    await request(app).get('/admin/users/00000000-0000-0000-0000-000000000000').expect(303);
    await request(app).post('/admin/users/00000000-0000-0000-0000-000000000000/disable').set('Host', HOST).set('Origin', ORIGIN).type('form').send({ csrf: 'x' }).expect(403);
    const login = await request(app).get('/admin/login').expect(200);
    expect(login.headers['content-security-policy']).toContain("default-src 'none'");
    expect(login.headers['x-frame-options']).toBe('DENY');
  });

  it('signs in admins made by the server command, and logs wrong passwords', async () => {
    const { password } = await setAdmin(store, 'boss@example.com', clock);
    expect(password).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const form = (pw: string) => request(app).post('/admin/login').set('Host', HOST).set('Origin', ORIGIN).type('form').send({ email: 'Boss@Example.com', password: pw });
    expect((await form('wrong password').expect(401)).text).toContain('Wrong email or password.');
    // A form posted from another site.
    await request(app).post('/admin/login').set('Host', HOST).set('Origin', 'https://evil.test').type('form').send({ email: 'boss@example.com', password }).expect(403);
    const ok = await form(password).expect(303);
    const cookie = String(ok.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(events('admin-login-failed')[0]).toMatchObject({ actor: 'boss@example.com', detail: 'Wrong password' });
    expect(events('admin-login')).toHaveLength(1);
    // Someone who is not an admin.
    await request(app).post('/admin/login').set('Host', HOST).set('Origin', ORIGIN).type('form').send({ email: 'nobody@example.com', password }).expect(401);
    expect(events('admin-login-failed')[0]).toMatchObject({ actor: null, detail: 'Not an admin' });
  });

  it('locks an admin after too many wrong passwords', async () => {
    const { password } = await setAdmin(store, 'boss@example.com', clock);
    const form = (pw: string) => request(app).post('/admin/login').set('Host', HOST).set('Origin', ORIGIN).set('X-Forwarded-For', `10.0.0.${crypto.randomInt(250)}`).type('form').send({ email: 'boss@example.com', password: pw });
    for (let i = 0; i < ADMIN_MAX_FAILURES; i++) await form('wrong password').expect(401);
    await form(password).expect(429);
    clock += LOCK_MS + 1;
    await form(password).expect(303);
  });

  it('lists accounts with their devices, storage and state, and escapes what devices send', async () => {
    const one = await user({ id: 'evil-pc-0001', name: '<script>alert(1)</script>', platform: 'win32' });
    await upload(one.token, crypto.randomBytes(2048)).expect(200);
    const { get } = await admin();
    const list = await get('/admin/').expect(200);
    expect(list.text).toContain(one.acc.email);
    expect(list.text).toContain('2.0 KB');
    expect(list.text).toContain('On · 1 signed in');
    expect(list.text).toContain('cannot show');
    const page = await get(`/admin/users/${one.id}`).expect(200);
    expect(page.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page.text).not.toContain('<script>');
    expect(page.text).toContain('win32');
    // Nothing secret about the account shows: not its keys, salts or hashes.
    const row = store.user(one.id)!;
    for (const secret of [row.salt, row.wrapped_key, row.recovery_key, row.auth_hash, row.recovery_hash, row.package_sha256!]) expect(page.text).not.toContain(secret);
    expect((await get('/admin/?q=nobody').expect(200)).text).toContain('No account matches.');
  });

  it('turns an account off after a confirm, only with the form token from its own page, and logs it', async () => {
    const one = await user();
    const { csrfOf, post, get } = await admin();
    expect((await get(`/admin/users/${one.id}/confirm/disable`).expect(200)).text).toContain('Turn this account off?');
    const csrf = await csrfOf(`/admin/users/${one.id}/confirm/disable`);
    await post(`/admin/users/${one.id}/disable`, {}).expect(403);
    await post(`/admin/users/${one.id}/disable`, { csrf: 'x'.repeat(csrf.length) }).expect(403);
    await post(`/admin/users/${one.id}/disable`, { csrf }, 'https://evil.test').expect(403);
    expect(store.user(one.id)!.disabled_at).toBeNull();
    expect((await post(`/admin/users/${one.id}/disable`, { csrf }).expect(303)).headers.location).toBe(`/admin/users/${one.id}?done=disable`);
    expect(events('admin-disable')[0]).toMatchObject({ actor: 'boss@example.com', user_id: one.id, email: one.acc.email });
    // Its devices are signed out, and it cannot sign in, but a wrong password does not learn that.
    await request(app).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${one.token}`).expect(401);
    const device = { id: 'new-pc-0002', name: 'New PC' };
    expect((await request(app).post(`${SYNC_API}/login`).send({ email: one.acc.email, authKey: one.acc.authKey, device }).expect(403)).body.code).toBe('disabled');
    await request(app).post(`${SYNC_API}/login`).send({ email: one.acc.email, authKey: b64(32), device }).expect(401);
    await post(`/admin/users/${one.id}/enable`, { csrf }).expect(303);
    await request(app).post(`${SYNC_API}/login`).send({ email: one.acc.email, authKey: one.acc.authKey, device }).expect(200);
  });

  it('deletes synced data and signs out devices', async () => {
    const one = await user();
    await upload(one.token, Buffer.from('ciphertext')).expect(200);
    const { csrfOf, post } = await admin();
    const csrf = await csrfOf(`/admin/users/${one.id}/confirm/delete-data`);
    await post(`/admin/users/${one.id}/delete-data`, { csrf }).expect(303);
    expect(fs.readdirSync(files.dir)).toEqual([]);
    await request(app).get(`${SYNC_API}/package`).set('Authorization', `Bearer ${one.token}`).expect(404);
    expect(events('admin-delete-data')[0]).toMatchObject({ user_id: one.id, detail: '10 bytes' });
    await post(`/admin/users/${one.id}/signout`, { csrf }).expect(303);
    await request(app).get(`${SYNC_API}/status`).set('Authorization', `Bearer ${one.token}`).expect(401);
    expect(events('admin-signout')[0]!.detail).toBe('1 sessions');
  });

  it('shows the activity log with filters and pages, and exports it as CSV safe to open', async () => {
    const one = await user({ id: 'formula-pc-01', name: '=HYPERLINK("http://evil.test")', platform: 'win32' });
    for (let i = 0; i < 3; i++) await request(app).post(`${SYNC_API}/login`).send({ email: one.acc.email, authKey: b64(32), device: { id: 'x-device-01', name: 'X' } }).expect(401);
    await upload(one.token, Buffer.from('package')).expect(200);
    const { get } = await admin();
    const failed = await get('/admin/activity?type=login-failed').expect(200);
    expect(failed.text).toContain('Sign-in failed');
    expect(failed.text).toContain('3 entries');
    expect(failed.text).toMatch(/deleted automatically\s+after 90 days/);
    expect((await get(`/admin/activity?user=${one.acc.email.slice(0, 10)}&type=upload`).expect(200)).text).toContain('1 entries');
    const day = new Date(clock).toISOString().slice(0, 10);
    expect((await get(`/admin/activity?from=${day}&to=${day}&type=signup`).expect(200)).text).toContain('1 entries');
    expect((await get('/admin/activity?from=2000-01-01&to=2000-01-02').expect(200)).text).toContain('Nothing recorded.');
    const csv = await get('/admin/activity.csv?type=signup').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment');
    expect(csv.text.split('\r\n')[0]).toBe('time,type,event,email,account_id,device,device_id,ip,by,details');
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil.test"")"`);
    expect(events('admin-export')[0]!.detail).toContain('1 entries');
  });

  it('pages through long lists', async () => {
    for (let i = 0; i < 120; i++) store.log({ type: 'login', user: { id: 'u', email: 'a@example.com' }, ip: '10.0.0.1' }, clock - i);
    const { get } = await admin();
    const first = await get('/admin/activity?type=login').expect(200);
    expect(first.text).toContain('Page 1 of 3');
    expect(first.text).toContain('Older →');
    expect((await get('/admin/activity?type=login&page=3').expect(200)).text).toContain('Page 3 of 3');
  });

  it('deletes activity older than the retention', async () => {
    store.log({ type: 'login', ip: '10.0.0.1' }, clock - 91 * 24 * 3600_000);
    store.log({ type: 'login', ip: '10.0.0.2' }, clock - 89 * 24 * 3600_000);
    expect(store.housekeeping(clock, 90).events).toBe(1);
    expect(events('login').map((e) => e.ip)).toEqual(['10.0.0.2']);
  });

  it('logs what accounts do, without the email of accounts that do not exist', async () => {
    const one = await user();
    await request(app).post(`${SYNC_API}/login`).send({ email: 'nobody@example.com', authKey: b64(32), device: { id: 'x-device-01', name: 'X' } }).expect(401);
    expect(events('login-failed')[0]).toMatchObject({ email: null, user_id: null, detail: 'No account with that email' });
    await upload(one.token, Buffer.from('package')).expect(200);
    const second = await request(app).post(`${SYNC_API}/login`).send({ email: one.acc.email, authKey: one.acc.authKey, device: { id: 'new-pc-0002', name: 'New PC', platform: 'darwin' } }).expect(200);
    await request(app).get(`${SYNC_API}/package`).set('Authorization', `Bearer ${second.body.token}`).expect(200);
    const sha256 = crypto.createHash('sha256').update('package').digest('hex');
    await request(app).post(`${SYNC_API}/claim`).set('Authorization', `Bearer ${second.body.token}`).send({ at: clock, sha256, proof: b64(32) }).expect(200);
    await upload(one.token, Buffer.from('stale')).expect(409);
    expect(events().map((e) => e.type).reverse()).toEqual(['signup', 'login-failed', 'upload', 'login', 'download', 'move', 'upload-refused']);
    expect(events('move')[0]).toMatchObject({ device_name: 'New PC', detail: 'From Old PC' });
    expect(store.devices(one.id, clock).map((d) => [d.name, d.platform]).sort()).toEqual([
      ['New PC', 'darwin'],
      ['Old PC', 'win32'],
    ]);
  });

  it('lets admins change their own password, which signs out their other sessions', async () => {
    const first = await admin();
    const other = request.agent(app);
    await other.post('/admin/login').set('Host', HOST).set('Origin', ORIGIN).type('form').send({ email: 'boss@example.com', password: first.password }).expect(303);
    const csrf = await first.csrfOf('/admin/password');
    expect((await first.post('/admin/password', { csrf, current: first.password, next: 'Short1!', again: 'Short1!' }).expect(400)).text).toContain('12');
    await first.post('/admin/password', { csrf, current: first.password, next: 'A new Passw0rd here', again: 'A different one 1' }).expect(400);
    await first.post('/admin/password', { csrf, current: 'not it at all', next: 'A new Passw0rd here', again: 'A new Passw0rd here' }).expect(401);
    await first.post('/admin/password', { csrf, current: first.password, next: 'A new Passw0rd here', again: 'A new Passw0rd here' }).expect(303);
    await first.get('/admin/').expect(200);
    await other.get('/admin/').set('Host', HOST).expect(303);
    expect(events('admin-password')).toHaveLength(1);
  });

  it('limits how often one address may load dashboard pages', async () => {
    for (let i = 0; i < 120; i++) await request(app).get('/admin/login').expect(200);
    expect((await request(app).get('/admin/login').expect(429)).text).toContain('Too many requests');
  });

  it('signs out of the dashboard', async () => {
    const { csrfOf, post, get } = await admin();
    const csrf = await csrfOf('/admin/');
    await post('/admin/logout', { csrf }).expect(303);
    await get('/admin/').expect(303);
    expect(events('admin-logout')).toHaveLength(1);
  });
});
