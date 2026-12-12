import type { AccountDTO, ChatDTO, ContactDTO, LoginSessionDTO, MessageDTO, NewMessageEvent } from '@aochat/shared';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoDriver } from '../src/connectors/demo/index.js';
import type { PlatformDriver } from '../src/connectors/types.js';
import { createTestServer, waitFor } from './helpers.js';

type Server = ReturnType<typeof createTestServer>;

async function addDemoAccount(s: Server, name = 'Tester'): Promise<AccountDTO> {
  const start = await request(s.app).post('/api/logins').send({ platform: 'demo' }).expect(201);
  const login = start.body as LoginSessionDTO;
  expect(login.step.kind).toBe('form');
  const done = await request(s.app).post(`/api/logins/${login.loginId}`).send({ values: { name } }).expect(200);
  const step = (done.body as LoginSessionDTO).step;
  if (step.kind !== 'done') throw new Error(`unexpected step ${step.kind}`);
  return waitFor(() => {
    const acc = s.store.getAccountDTO(step.accountId);
    return acc?.status === 'connected' && s.store.listChats('local', { accountId: acc.id }).length > 0 ? acc : null;
  });
}

describe('workspace API', () => {
  let s: Server;
  beforeEach(() => {
    s = createTestServer();
  });
  afterEach(async () => {
    await s.close();
  });

  it('lists platforms with availability', async () => {
    const res = await request(s.app).get('/api/platforms').expect(200);
    const ids = res.body.map((p: { id: string }) => p.id);
    expect(ids).toContain('telegram');
    expect(ids).toContain('demo');
  });

  it('connects several accounts of the same platform side by side', async () => {
    const a = await addDemoAccount(s, 'Work');
    const b = await addDemoAccount(s, 'Personal');
    expect(a.id).not.toBe(b.id);
    const accounts = (await request(s.app).get('/api/accounts').expect(200)).body as AccountDTO[];
    expect(accounts.map((x) => x.displayName).sort()).toEqual(['Personal', 'Work']);
    expect(accounts.every((x) => x.status === 'connected')).toBe(true);

    const all = (await request(s.app).get('/api/chats').expect(200)).body as ChatDTO[];
    const onlyA = (await request(s.app).get(`/api/chats?accountId=${a.id}`).expect(200)).body as ChatDTO[];
    expect(all.length).toBe(onlyA.length * 2);
    expect(onlyA.every((c) => c.accountId === a.id)).toBe(true);
  });

  it('pages through message history in order', async () => {
    const acc = await addDemoAccount(s);
    const chat = s.store.listChats('local', { accountId: acc.id }).find((c) => c.externalId === 'g-team')!;
    const first = (await request(s.app).get(`/api/chats/${chat.id}/messages?limit=20`).expect(200)).body;
    expect(first.source).toBe('live');
    const page1 = first.messages as MessageDTO[];
    expect(page1).toHaveLength(20);
    const older = (
      await request(s.app).get(`/api/chats/${chat.id}/messages?limit=20&before=${page1[0]!.id}`).expect(200)
    ).body.messages as MessageDTO[];
    expect(older).toHaveLength(20);
    expect(older.at(-1)!.timestamp).toBeLessThanOrEqual(page1[0]!.timestamp);
    const ids = new Set([...older, ...page1].map((m) => m.id));
    expect(ids.size).toBe(40);
  });

  it('sends a message, receives the reply and read receipt in realtime', async () => {
    const acc = await addDemoAccount(s);
    const chat = s.store.listChats('local', { accountId: acc.id }).find((c) => c.externalId === 'u-bob')!;
    const sent = (await request(s.app).post(`/api/chats/${chat.id}/messages`).send({ text: 'Hello Bob' }).expect(201))
      .body as MessageDTO;
    expect(sent.outgoing).toBe(true);
    expect(sent.text).toBe('Hello Bob');

    const reply = await waitFor(() =>
      s.events.find(
        (e) => e.event === 'message:new' && (e.payload as NewMessageEvent).message.chatId === chat.id && !(e.payload as NewMessageEvent).message.outgoing,
      ),
    );
    const payload = reply.payload as NewMessageEvent;
    expect(payload.notify).toBe(true);
    expect(payload.chat.unreadCount).toBe(1);
    expect(payload.chat.lastMessagePreview).toBe(payload.message.text);

    await waitFor(() => s.store.getMessage(sent.id)?.status === 'read');

    const read = (await request(s.app).post(`/api/chats/${chat.id}/read`).expect(200)).body as ChatDTO;
    expect(read.unreadCount).toBe(0);
  });

  it('does not notify for muted chats and keeps unread counts per account', async () => {
    const acc = await addDemoAccount(s);
    const chat = s.store.listChats('local', { accountId: acc.id }).find((c) => c.externalId === 'u-alice')!;
    await request(s.app).patch(`/api/chats/${chat.id}`).send({ muted: true }).expect(200);
    await request(s.app).post(`/api/chats/${chat.id}/messages`).send({ text: 'ping' }).expect(201);
    const reply = await waitFor(() =>
      s.events.find((e) => e.event === 'message:new' && !(e.payload as NewMessageEvent).message.outgoing),
    );
    expect((reply.payload as NewMessageEvent).notify).toBe(false);
  });

  it('rejects sending to read-only channels', async () => {
    const acc = await addDemoAccount(s);
    const channel = s.store.listChats('local', { accountId: acc.id }).find((c) => c.type === 'channel')!;
    expect(channel.canSend).toBe(false);
    await request(s.app).post(`/api/chats/${channel.id}/messages`).send({ text: 'nope' }).expect(403);
  });

  it('validates input', async () => {
    const acc = await addDemoAccount(s);
    const chat = s.store.listChats('local', { accountId: acc.id })[0]!;
    const res = await request(s.app).post(`/api/chats/${chat.id}/messages`).send({ text: '   ' }).expect(400);
    expect(res.body.error).toMatch(/empty/i);
    await request(s.app).post('/api/logins').send({ platform: 'myspace' }).expect(400);
  });

  it('syncs contacts, saves notes and tags, and opens a direct chat', async () => {
    await addDemoAccount(s);
    const sync = (await request(s.app).post('/api/contacts/sync').send({}).expect(200)).body;
    expect(sync.synced).toBeGreaterThan(0);
    const contacts = (await request(s.app).get('/api/contacts').expect(200)).body as ContactDTO[];
    const erin = contacts.find((c) => c.name.startsWith('Erin'))!;
    const updated = (
      await request(s.app)
        .patch(`/api/contacts/${erin.id}`)
        .send({ notes: 'Met at conf', tags: ['work', ' vip ', 'work'], favorite: true })
        .expect(200)
    ).body as ContactDTO;
    expect(updated.tags).toEqual(['work', 'vip']);
    expect(updated.favorite).toBe(true);

    const tagged = (await request(s.app).get('/api/contacts?tag=VIP').expect(200)).body as ContactDTO[];
    expect(tagged.map((c) => c.id)).toEqual([erin.id]);
    const searched = (await request(s.app).get('/api/contacts?q=conf').expect(200)).body as ContactDTO[];
    expect(searched.map((c) => c.id)).toEqual([erin.id]);
    expect((await request(s.app).get('/api/contacts/tags').expect(200)).body).toEqual(['vip', 'work']);

    const chat = (await request(s.app).post(`/api/contacts/${erin.id}/chat`).expect(200)).body as ChatDTO;
    expect(chat.title).toBe(erin.name);
    expect(chat.type).toBe('private');

    // A resync must not wipe workspace notes.
    await request(s.app).post('/api/contacts/sync').send({}).expect(200);
    const again = (await request(s.app).get('/api/contacts?favorite=true').expect(200)).body as ContactDTO[];
    expect(again[0]!.notes).toBe('Met at conf');
  });

  it('serves media with a sandboxing content security policy', async () => {
    const acc = await addDemoAccount(s);
    const chat = s.store.listChats('local', { accountId: acc.id }).find((c) => c.externalId === 'u-alice')!;
    const { messages } = (await request(s.app).get(`/api/chats/${chat.id}/messages?limit=50`).expect(200)).body as {
      messages: MessageDTO[];
    };
    const photo = messages.find((m) => m.media?.kind === 'photo')!;
    const res = await request(s.app).get(`/api/chats/${chat.id}/messages/${photo.id}/media`).expect(200);
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-type']).toContain('image/svg+xml');
  });

  it('stores settings', async () => {
    const current = (await request(s.app).get('/api/settings').expect(200)).body;
    expect(current.notifications.enabled).toBe(true);
    current.notifications.sound = false;
    current.theme = 'dark';
    const saved = (await request(s.app).put('/api/settings').send(current).expect(200)).body;
    expect(saved.notifications.sound).toBe(false);
    expect(saved.theme).toBe('dark');
  });

  it('disables, re-enables and removes an account', async () => {
    const acc = await addDemoAccount(s);
    const off = (await request(s.app).patch(`/api/accounts/${acc.id}`).send({ enabled: false }).expect(200)).body as AccountDTO;
    expect(off.enabled).toBe(false);
    expect(off.status).toBe('disconnected');
    expect((await request(s.app).get('/api/chats').expect(200)).body).toHaveLength(0);
    await request(s.app).patch(`/api/accounts/${acc.id}`).send({ enabled: true, displayName: 'Renamed' }).expect(200);
    await waitFor(() => s.store.getAccountDTO(acc.id)?.status === 'connected');
    expect(s.store.getAccountDTO(acc.id)!.displayName).toBe('Renamed');
    await request(s.app).delete(`/api/accounts/${acc.id}`).expect(204);
    expect((await request(s.app).get('/api/accounts').expect(200)).body).toHaveLength(0);
    expect(s.store.listChats('local')).toHaveLength(0);
  });

  it('signing in again to the same identity refreshes the account instead of duplicating it', async () => {
    // A driver whose every login resolves to the same platform identity.
    const base = demoDriver({ intervalMs: 0 });
    const sameIdentity: PlatformDriver = {
      ...base,
      info: { ...base.info, id: 'slack', name: 'Fixed identity' },
      createLoginFlow: () => ({
        start: async () => ({ step: { kind: 'form', title: 't', fields: [{ name: 'token', label: 'Token', type: 'text' }] } }),
        submit: async (v) => ({
          complete: { credentials: { name: 'Same', seed: 7, token: v.token }, profile: { externalId: 'demo-7', name: 'Same' } },
        }),
        cancel: async () => {},
      }),
    };
    const t = createTestServer({ extraDrivers: [sameIdentity] });
    try {
      const login = async (token: string) => {
        const start = await request(t.app).post('/api/logins').send({ platform: 'slack' }).expect(201);
        const done = await request(t.app).post(`/api/logins/${start.body.loginId}`).send({ values: { token } }).expect(200);
        return done.body.step.accountId as string;
      };
      const first = await login('old-token');
      await waitFor(() => t.store.getAccountDTO(first)?.status === 'connected');
      const second = await login('new-token');
      expect(second).toBe(first);
      expect(t.store.listAccounts('local')).toHaveLength(1);
      expect(t.store.decryptCredentials(t.store.getAccountRow(first)!)).toMatchObject({ token: 'new-token' });
    } finally {
      await t.close();
    }
  });
});

describe('isolation between workspace users', () => {
  it('hides other users accounts and chats', async () => {
    const a = createTestServer({ userId: 'alice' });
    try {
      const acc = await (async () => {
        const start = await request(a.app).post('/api/logins').send({ platform: 'demo' }).expect(201);
        const done = await request(a.app).post(`/api/logins/${start.body.loginId}`).send({ values: { name: 'A' } });
        return done.body.step.accountId as string;
      })();
      await waitFor(() => a.store.getAccountDTO(acc)?.status === 'connected');
      expect(a.store.listAccounts('bob')).toHaveLength(0);
      expect(a.store.listChats('bob')).toHaveLength(0);
      const chat = a.store.listChats('alice')[0]!;
      expect(a.store.getChatForUser('bob', chat.id)).toBeUndefined();
    } finally {
      await a.close();
    }
  });
});
