import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import type { AccountDTO } from '@aochat/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { Connector, MediaFile } from '../src/connectors/types.js';
import { checkedPicture, fetchPicture, MAX_PICTURE_BYTES, pictureType } from '../src/services/pictures.js';
import { createTestServer, waitFor } from './helpers.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(30)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let server: ReturnType<typeof createTestServer>;
afterEach(async () => server?.close());

const accounts = async (): Promise<AccountDTO[]> => (await request(server.app).get('/api/accounts').expect(200)).body;

/** A demo account that is connected, with a connector whose own picture the test decides. */
async function liveAccount(picture: () => Promise<MediaFile | null>) {
  const start = await request(server.app).post('/api/logins').send({ platform: 'demo' }).expect(201);
  const done = await request(server.app).post(`/api/logins/${start.body.loginId}`).send({ values: { name: 'D' } }).expect(200);
  const id = done.body.step.accountId as string;
  const live = (server.manager as unknown as { live: Map<string, { ready: boolean; connector: Connector }> }).live;
  await waitFor(() => live.get(id)?.ready);
  let calls = 0;
  live.get(id)!.connector.getOwnAvatar = () => {
    calls++;
    return picture();
  };
  // Demo accounts have no picture of their own; the test pretends this one is a Telegram account.
  server.store.db.prepare(`UPDATE accounts SET platform = 'telegram' WHERE id = ?`).run(id);
  return { id, calls: () => calls };
}

describe('profile pictures from the chat apps', () => {
  it('are recognised by their content, not by what the app calls them', () => {
    expect(pictureType(PNG)).toBe('image/png');
    expect(pictureType(JPEG)).toBe('image/jpeg');
    expect(pictureType(WEBP)).toBe('image/webp');
    expect(pictureType(GIF)).toBe('image/gif');
    expect(pictureType(SVG)).toBeNull();
    expect(pictureType(Buffer.from('<html>'))).toBeNull();
    expect(pictureType(Buffer.alloc(0))).toBeNull();
    expect(checkedPicture({ data: PNG, mime: 'text/html' })).toEqual({ data: PNG, mime: 'image/png', name: 'picture.png' });
    expect(checkedPicture({ data: SVG, mime: 'image/png' })).toBeNull();
    expect(checkedPicture({ data: Buffer.concat([PNG, Buffer.alloc(MAX_PICTURE_BYTES)]), mime: 'image/png' })).toBeNull();
    expect(checkedPicture(null)).toBeNull();
  });

  it('are only downloaded over HTTPS', async () => {
    expect(await fetchPicture('http://example.com/a.png')).toBeNull();
    expect(await fetchPicture('file:///etc/passwd')).toBeNull();
    expect(await fetchPicture(null)).toBeNull();
  });
});

describe('account icons', () => {
  it('default to the profile picture for accounts connected through an API, and to the logo for apps signed in on their page', async () => {
    server = createTestServer();
    const api = server.store.insertAccount({ userId: 'local', platform: 'telegram', externalId: '1', profileName: 'Ana', credentials: {} });
    const web = (await request(server.app).post('/api/accounts/web').send({ platform: 'whatsapp' }).expect(201)).body as AccountDTO;
    const demo = server.store.insertAccount({ userId: 'local', platform: 'demo', externalId: '2', profileName: 'Demo', credentials: {} });
    const byId = new Map((await accounts()).map((a) => [a.id, a]));
    expect(byId.get(api.id)!.icon).toEqual({ type: 'avatar' });
    expect(byId.get(web.id)!.icon).toEqual({ type: 'app' });
    expect(byId.get(demo.id)!.icon).toEqual({ type: 'app' });
  });

  it('keep the choice of the logo, the picture and the others', async () => {
    server = createTestServer();
    const api = server.store.insertAccount({ userId: 'local', platform: 'whatsapp', externalId: '1', profileName: 'Ana', credentials: {} });
    for (const icon of [{ type: 'app' }, { type: 'initials' }, { type: 'emoji', value: '🐙' }, { type: 'avatar' }]) {
      expect((await request(server.app).patch(`/api/accounts/${api.id}`).send({ icon }).expect(200)).body.icon).toEqual(icon);
      expect((await accounts()).find((a) => a.id === api.id)!.icon).toEqual(icon);
    }
    // An address sent along is dropped: the picture only ever comes from the chat app.
    const sent = await request(server.app).patch(`/api/accounts/${api.id}`).send({ icon: { type: 'avatar', value: 'https://example.com/x.png' } }).expect(200);
    expect(sent.body.icon).toEqual({ type: 'avatar' });
    await request(server.app).patch(`/api/accounts/${api.id}`).send({ icon: { type: 'picture' } }).expect(400);
  });

  it('serve the account’s own picture, checked, kept on disk and sandboxed', async () => {
    server = createTestServer();
    const { id, calls } = await liveAccount(async () => ({ data: PNG, mime: 'text/html' }));
    expect((await accounts()).find((a) => a.id === id)!.icon).toEqual({ type: 'avatar' });
    const res = await request(server.app).get(`/api/accounts/${id}/avatar`).expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.from(res.body).equals(PNG)).toBe(true);
    await request(server.app).get(`/api/accounts/${id}/avatar`).expect(200);
    expect(calls()).toBe(1);
    await request(server.app).get('/api/accounts/nope/avatar').expect(404);
  });

  it('show no picture for files that are not one, and none for apps signed in on their page', async () => {
    server = createTestServer();
    const { id } = await liveAccount(async () => ({ data: SVG, mime: 'image/svg+xml' }));
    await request(server.app).get(`/api/accounts/${id}/avatar`).expect(404);
    const web = (await request(server.app).post('/api/accounts/web').send({ platform: 'telegram' }).expect(201)).body as AccountDTO;
    await request(server.app).get(`/api/accounts/${web.id}/avatar`).expect(404);
  });

  it('keep showing the last picture while the chat app does not answer', async () => {
    server = createTestServer();
    let answer: () => Promise<MediaFile | null> = async () => ({ data: JPEG, mime: 'image/jpeg' });
    const { id, calls } = await liveAccount(() => answer());
    await request(server.app).get(`/api/accounts/${id}/avatar`).expect(200);
    // A day later, the app fails: the old picture stays, and the failure is not remembered.
    const cache = (server.manager as unknown as { cacheDir: string }).cacheDir;
    for (const file of fs.readdirSync(path.join(cache, id)).filter((f) => f.endsWith('.json'))) {
      const meta = JSON.parse(fs.readFileSync(path.join(cache, id, file), 'utf8'));
      fs.writeFileSync(path.join(cache, id, file), JSON.stringify({ ...meta, at: 0 }));
    }
    answer = async () => {
      throw new Error('network down');
    };
    const res = await request(server.app).get(`/api/accounts/${id}/avatar`).expect(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    answer = async () => ({ data: GIF, mime: 'image/gif' });
    expect((await request(server.app).get(`/api/accounts/${id}/avatar`).expect(200)).headers['content-type']).toBe('image/gif');
    expect(calls()).toBe(3);
  });
});
