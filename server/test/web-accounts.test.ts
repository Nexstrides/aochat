import request from 'supertest';
import type { AccountDTO, ChatDTO, NewMessageEvent } from '@aochat/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { parseWebNotification } from '../src/services/webNotifications.js';
import { createTestServer } from './helpers.js';

let server: ReturnType<typeof createTestServer>;
afterEach(async () => server?.close());

async function addWeb(platform = 'whatsapp'): Promise<AccountDTO> {
  return (await request(server.app).post('/api/accounts/web').send({ platform }).expect(201)).body;
}

const chats = async (): Promise<ChatDTO[]> => (await request(server.app).get('/api/chats').expect(200)).body;

describe('browser-based accounts', () => {
  it('adds several accounts of one app, numbered, without any credentials', async () => {
    server = createTestServer();
    const first = await addWeb();
    const second = await addWeb();
    expect(first).toMatchObject({ platform: 'whatsapp', kind: 'web', displayName: 'WhatsApp', status: 'connected' });
    expect(second.displayName).toBe('WhatsApp 2');
    expect(second.id).not.toBe(first.id);
    await request(server.app).post('/api/accounts/web').send({ platform: 'demo' }).expect(400);
  });

  it('can add an account turned off, for setting something up before it connects', async () => {
    server = createTestServer();
    const account = (await request(server.app).post('/api/accounts/web').send({ platform: 'telegram', enabled: false }).expect(201)).body as AccountDTO;
    expect(account.enabled).toBe(false);
    // Nobody may hear of it as running, not even for a moment.
    const told = server.events.filter((e) => e.event === 'account:updated').map((e) => (e.payload as AccountDTO).enabled);
    expect(told).not.toContain(true);
    const on = await request(server.app).patch(`/api/accounts/${account.id}`).send({ enabled: true }).expect(200);
    expect(on.body.enabled).toBe(true);
  });

  it('adds mail, more chat apps and any secure website', async () => {
    server = createTestServer();
    const add = (body: object) => request(server.app).post('/api/accounts/web').send(body);
    const mail = (await add({ platform: 'gmail' }).expect(201)).body as AccountDTO;
    expect(mail).toMatchObject({ platform: 'gmail', kind: 'web', displayName: 'Gmail', webUrl: null });
    expect((await add({ platform: 'teams' }).expect(201)).body.displayName).toBe('Microsoft Teams');
    expect((await add({ platform: 'website', url: 'www.example.com/inbox' }).expect(201)).body).toMatchObject({
      displayName: 'example.com',
      webUrl: 'https://www.example.com/inbox',
    });
    expect((await add({ platform: 'website', url: 'https://chat.example.org', name: 'Team chat' }).expect(201)).body.displayName).toBe('Team chat');
    for (const url of ['', 'http://example.com', 'file:///C:/x', 'javascript:alert(1)', 'https://user:pw@example.com', 'localhost']) {
      await add({ platform: 'website', url }).expect(400);
    }
    // These apps have no connection through the server.
    await request(server.app).post('/api/logins').send({ platform: 'gmail' }).expect(400);

    await request(server.app).post(`/api/accounts/${mail.id}/notifications`).send({ title: 'Ada Lovelace', body: 'Re: lunch\nSee you at 12' }).expect(201);
    expect((await chats())[0]).toMatchObject({ title: 'Ada Lovelace', type: 'private', platform: 'gmail' });
  });

  it('turns notifications into chats, unread counts and contacts', async () => {
    server = createTestServer();
    const account = await addWeb();
    const url = `/api/accounts/${account.id}/notifications`;
    const first = (await request(server.app).post(url).send({ title: 'Ada', body: 'hello' }).expect(201)).body as ChatDTO;
    await request(server.app).post(url).send({ title: 'Ada', body: 'are you there?' }).expect(201);
    await request(server.app).post(url).send({ title: 'Family', body: 'Mum: dinner at 8' }).expect(201);

    const list = await chats();
    expect(list).toHaveLength(2);
    expect(list.find((c) => c.id === first.id)).toMatchObject({ title: 'Ada', type: 'private', unreadCount: 2, lastMessagePreview: 'are you there?', canSend: false });
    expect(list.find((c) => c.title === 'Family')).toMatchObject({ type: 'group', lastMessageSender: 'Mum', lastMessagePreview: 'dinner at 8' });
    const events = server.events.filter((e) => e.event === 'message:new').map((e) => e.payload as NewMessageEvent);
    expect(events.every((e) => e.notify)).toBe(true);
    const contacts = (await request(server.app).get('/api/contacts').expect(200)).body as Array<{ id: string; name: string }>;
    expect(contacts.map((c) => c.name)).toEqual(['Ada']);
    expect((await request(server.app).post(`/api/contacts/${contacts[0]!.id}/chat`).expect(200)).body.id).toBe(first.id);

    await request(server.app).post(`/api/accounts/${account.id}/read`).expect(204);
    expect((await chats()).every((c) => c.unreadCount === 0)).toBe(true);
  });

  it('ignores an immediate duplicate and does not alert for muted chats', async () => {
    server = createTestServer();
    const account = await addWeb('telegram');
    const url = `/api/accounts/${account.id}/notifications`;
    const chat = (await request(server.app).post(url).send({ title: 'Ada', body: 'ping' }).expect(201)).body as ChatDTO;
    await request(server.app).post(url).send({ title: 'Ada', body: 'ping' }).expect(201);
    expect((await chats())[0]!.unreadCount).toBe(1);

    await request(server.app).patch(`/api/chats/${chat.id}`).send({ muted: true }).expect(200);
    server.events.length = 0;
    await request(server.app).post(url).send({ title: 'Ada', body: 'again' }).expect(201);
    const event = server.events.find((e) => e.event === 'message:new')!.payload as NewMessageEvent;
    expect(event.notify).toBe(false);
  });

  it('cuts oversized text, and refuses other kinds of accounts and disabled ones', async () => {
    server = createTestServer();
    const account = await addWeb();
    const url = `/api/accounts/${account.id}/notifications`;
    const chat = (await request(server.app).post(url).send({ title: 'x'.repeat(5000), body: 'y'.repeat(50_000) }).expect(201)).body as ChatDTO;
    expect(chat.title).toHaveLength(200);

    await request(server.app).patch(`/api/accounts/${account.id}`).send({ enabled: false }).expect(200);
    await request(server.app).post(url).send({ title: 'Ada', body: 'hi' }).expect(409);
    const enabled = (await request(server.app).patch(`/api/accounts/${account.id}`).send({ enabled: true }).expect(200)).body;
    expect(enabled.enabled).toBe(true);

    const api = server.store.insertAccount({ userId: 'local', platform: 'telegram', externalId: '1', profileName: 'T', credentials: {} });
    await request(server.app).post(`/api/accounts/${api.id}/notifications`).send({ title: 'a', body: 'b' }).expect(400);
    await request(server.app).post(`/api/accounts/nope/notifications`).send({ title: 'a', body: 'b' }).expect(404);
    await request(server.app).delete(`/api/accounts/${account.id}`).expect(204);
    expect(await chats()).toHaveLength(0);
  });
});

describe('account icons', () => {
  it('defaults to the app logo and stores what the user picks', async () => {
    server = createTestServer();
    const account = await addWeb();
    expect(account.icon).toEqual({ type: 'app' });
    const set = (icon: unknown, status: number) => request(server.app).patch(`/api/accounts/${account.id}`).send({ icon }).expect(status);
    const image = { type: 'image', value: `data:image/png;base64,${Buffer.from('png').toString('base64')}` };
    for (const icon of [{ type: 'emoji', value: '💼' }, image, { type: 'initials' }, { type: 'app' }]) {
      expect((await set(icon, 200)).body.icon).toEqual(icon);
      expect(((await request(server.app).get('/api/accounts').expect(200)).body as AccountDTO[])[0]!.icon).toEqual(icon);
    }
    await set({ type: 'image', value: 'https://tracker.example/pixel.png' }, 400);
    await set({ type: 'image', value: 'data:image/svg+xml;base64,PHN2Zz4=' }, 400);
    await set({ type: 'image', value: `data:image/png;base64,${'A'.repeat(300_000)}` }, 400);
    await set({ type: 'emoji', value: 'x'.repeat(40) }, 400);
  });
});

describe('reading notifications from each web app', () => {
  it.each([
    ['discord', 'Ada (#general, Makers)', 'hi: there', { chatTitle: '#general · Makers', type: 'group', senderName: 'Ada', text: 'hi: there' }],
    ['discord', 'Ada', 'note: buy milk', { chatTitle: 'Ada', type: 'private', senderName: 'Ada', text: 'note: buy milk' }],
    ['discord', 'Ada (#general)', 'hi', { chatTitle: '#general', type: 'group', senderName: 'Ada', text: 'hi' }],
    ['discord', 'Ada (mod) (#general, Makers (EU))', 'hi', { chatTitle: '#general · Makers (EU)', type: 'group', senderName: 'Ada (mod)', text: 'hi' }],
    ['discord', 'Ada (#, Makers)', 'hi', { chatTitle: 'Ada (#, Makers)', type: 'private', senderName: 'Ada (#, Makers)', text: 'hi' }],
    ['slack', 'New message in #design', 'Ada: new mockups', { chatTitle: '#design', type: 'group', senderName: 'Ada', text: 'new mockups' }],
    ['slack', 'New message from Ada', 'lunch?', { chatTitle: 'Ada', type: 'private', senderName: 'Ada', text: 'lunch?' }],
    ['slack', '[Acme] in #ops', 'deploy done', { chatTitle: '#ops', type: 'group', senderName: '#ops', text: 'deploy done' }],
    ['whatsapp', '\u200eFamily', '~Mum: hi', { chatTitle: 'Family', type: 'group', senderName: 'Mum', text: 'hi' }],
    ['telegram', 'Ada', 'see https://example.com', { chatTitle: 'Ada', type: 'private', senderName: 'Ada', text: 'see https://example.com' }],
    ['telegram', '  ', '', { chatTitle: 'New message', type: 'private', senderName: 'New message', text: '' }],
  ] as const)('%s: %s', (platform, title, body, expected) => {
    expect(parseWebNotification(platform, title, body)).toEqual(expected);
  });

  it('reads a very long title at once', () => {
    const started = Date.now();
    for (const end of ['', ')', ', x)']) parseWebNotification('discord', `a (#${'( (#'.repeat(50_000)}${end}`, 'hi');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
