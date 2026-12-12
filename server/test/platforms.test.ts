import type { ChatDTO, LoginSessionDTO, NewMessageEvent } from '@aochat/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { demoDriver } from '../src/connectors/demo/index.js';
import { inviteUrl } from '../src/connectors/discord/index.js';
import { createDriverRegistry } from '../src/connectors/index.js';
import { mentionedUsers, mpimTitle, slackToText, tsToMs } from '../src/connectors/slack/format.js';
import type { ConnectorContext, PlatformDriver } from '../src/connectors/types.js';
import { deserialize, KeyBackend, serialize } from '../src/connectors/whatsapp/session.js';
import { createTestServer, waitFor } from './helpers.js';

describe('platform registry', () => {
  it('registers every platform by default and can be limited', () => {
    const all = createDriverRegistry({ telegram: { apiId: null, apiHash: null }, demo: false });
    expect([...all.keys()].sort()).toEqual(['discord', 'slack', 'telegram', 'whatsapp']);
    const some = createDriverRegistry({ telegram: { apiId: null, apiHash: null }, platforms: ['telegram', 'slack'], demo: false });
    expect([...some.keys()].sort()).toEqual(['slack', 'telegram']);
  });
});

describe('Slack formatting', () => {
  const lookup = {
    user: (id: string) => ({ U1: 'alice', U2: 'bob' })[id],
    channel: (id: string) => ({ C1: 'general' })[id],
  };

  it('turns markup into readable text', () => {
    expect(
      slackToText('Hi <@U1>, see <#C1> and <#C2|random>. <!here> <https://x.dev|docs> <https://y.dev> 1 &lt; 2 &amp;&amp; 3 &gt; 2', lookup),
    ).toBe('Hi @alice, see #general and #random. @here docs (https://x.dev) https://y.dev 1 < 2 && 3 > 2');
    expect(slackToText('<@U9|carol> <mailto:a@b.c|mail me>', lookup)).toBe('@carol mail me');
  });

  it('extracts mentions, names group DMs and parses timestamps', () => {
    expect(mentionedUsers('<@U1> and <@U2|bob>')).toEqual(['U1', 'U2']);
    expect(mpimTitle('mpdm-alice--bob--carol-1')).toBe('alice, bob, carol');
    expect(tsToMs('1700000000.123456')).toBe(1_700_000_000_123);
  });
});

describe('Discord', () => {
  it('builds a bot invite link with the needed permissions', () => {
    const url = new URL(inviteUrl('123'));
    expect(url.searchParams.get('client_id')).toBe('123');
    expect(url.searchParams.get('scope')).toBe('bot');
    expect(Number(url.searchParams.get('permissions'))).toBeGreaterThan(0);
  });
});

describe('WhatsApp key storage', () => {
  it('round-trips binary keys through JSON', () => {
    const value = { private: Buffer.from([1, 2, 3]), nested: { pub: new Uint8Array([9, 8]) } };
    const back = deserialize<typeof value>(serialize(value));
    expect(Buffer.from(back.private)).toEqual(Buffer.from([1, 2, 3]));
    expect([...Buffer.from(back.nested.pub)]).toEqual([9, 8]);
  });

  it('keeps keys in memory during sign-in, then moves them into account storage', () => {
    const backend = new KeyBackend();
    backend.set({ a: '1', b: '2' });
    backend.set({ b: null });
    expect(backend.get(['a', 'b'])).toEqual({ a: '1' });

    const store = new Map<string, string>();
    backend.attach({
      get: (keys) => Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)!])),
      set: (entries) => {
        for (const [k, v] of Object.entries(entries)) v === null ? store.delete(k) : store.set(k, v);
      },
      keys: (prefix) => [...store.keys()].filter((k) => k.startsWith(prefix)),
      clear: () => store.clear(),
    });
    expect(store.get('a')).toBe('1');
    backend.set({ c: '3' });
    expect(store.get('c')).toBe('3');
    expect(backend.snapshot()).toEqual({});
  });
});

/** A demo-based driver that exercises storage, history import and handoff like WhatsApp does. */
function historyDriver(seen: { ctx?: ConnectorContext }): PlatformDriver {
  const base = demoDriver({ intervalMs: 0 });
  return {
    ...base,
    info: { ...base.info, id: 'whatsapp', name: 'History test' },
    createLoginFlow: () => ({
      start: async () => ({ step: { kind: 'form', title: 'go', fields: [] } }),
      submit: async () => ({
        complete: {
          credentials: { name: 'H', seed: 99 },
          profile: { externalId: 'demo-99', name: 'H' },
          handoff: { token: 'live-session' },
        },
      }),
      cancel: async () => {},
    }),
    createConnector: (ctx) => {
      seen.ctx = ctx;
      return base.createConnector(ctx);
    },
  };
}

describe('connector storage, history import and handoff', () => {
  it('hands the login session to the connector and stores encrypted key/values', async () => {
    const seen: { ctx?: ConnectorContext } = {};
    const s = createTestServer({ extraDrivers: [historyDriver(seen)] });
    try {
      const start = (await request(s.app).post('/api/logins').send({ platform: 'whatsapp' }).expect(201)).body as LoginSessionDTO;
      const done = (await request(s.app).post(`/api/logins/${start.loginId}`).send({ values: {} }).expect(200)).body as LoginSessionDTO;
      if (done.step.kind !== 'done') throw new Error('expected done');
      const accountId = done.step.accountId;
      await waitFor(() => seen.ctx);
      expect(seen.ctx!.handoff).toEqual({ token: 'live-session' });

      seen.ctx!.storage.set({ 'sig:session:1': 'secret-key-material', 'name:x': 'X' });
      expect(seen.ctx!.storage.get(['sig:session:1'])).toEqual({ 'sig:session:1': 'secret-key-material' });
      expect(seen.ctx!.storage.keys('sig:')).toEqual(['sig:session:1']);
      const raw = s.store.db.prepare(`SELECT value FROM account_kv WHERE account_id = ?`).all(accountId) as { value: string }[];
      expect(raw.every((r) => !r.value.includes('secret-key-material'))).toBe(true);

      // History import: stored silently, without notifications or unread increments.
      await waitFor(() => s.store.getAccountDTO(accountId)?.status === 'connected');
      const before = s.events.length;
      seen.ctx!.emit(
        'historySync',
        [{ externalId: 'h-1', title: 'Imported chat', type: 'private', unreadCount: 4 }],
        [
          { externalId: 'm1', chatExternalId: 'h-1', senderId: 'p', senderName: 'P', text: 'old one', outgoing: false, timestamp: 1000 },
          { externalId: 'm2', chatExternalId: 'h-1', senderId: 'p', senderName: 'P', text: 'old two', outgoing: false, timestamp: 2000 },
          { externalId: 'zz', chatExternalId: 'unknown-chat', senderId: 'p', senderName: 'P', text: 'ignored', outgoing: false, timestamp: 3000 },
        ],
      );
      const chat = s.store.getChatByExternal(accountId, 'h-1')!;
      expect(chat.unreadCount).toBe(4);
      expect(chat.lastMessagePreview).toBe('old two');
      expect(s.store.listMessages(chat.id, { limit: 10 }).map((m) => m.text)).toEqual(['old one', 'old two']);
      expect(s.store.getChatByExternal(accountId, 'unknown-chat')).toBeUndefined();
      const newEvents = s.events.slice(before);
      expect(newEvents.some((e) => e.event === 'message:new')).toBe(false);
      expect(newEvents.some((e) => e.event === 'chats:synced')).toBe(true);

      // Removing the account removes its stored keys too.
      await request(s.app).delete(`/api/accounts/${accountId}`).expect(204);
      expect(s.store.db.prepare(`SELECT COUNT(*) AS n FROM account_kv`).get()).toEqual({ n: 0 });
    } finally {
      await s.close();
    }
  });

  it('notifies for live messages but not for imported history', async () => {
    const seen: { ctx?: ConnectorContext } = {};
    const s = createTestServer({ extraDrivers: [historyDriver(seen)] });
    try {
      const start = (await request(s.app).post('/api/logins').send({ platform: 'whatsapp' }).expect(201)).body as LoginSessionDTO;
      await request(s.app).post(`/api/logins/${start.loginId}`).send({ values: {} }).expect(200);
      await waitFor(() => seen.ctx && s.store.listChats('local').length > 0);
      seen.ctx!.emit(
        'message',
        { externalId: 'live-1', chatExternalId: 'live-chat', senderId: 'q', senderName: 'Q', text: 'hello live', outgoing: false, timestamp: Date.now() },
        { externalId: 'live-chat', title: 'Q', type: 'private' },
      );
      const evt = s.events.find((e) => e.event === 'message:new')!.payload as NewMessageEvent;
      expect(evt.notify).toBe(true);
      expect((evt.chat as ChatDTO).unreadCount).toBe(1);
    } finally {
      await s.close();
    }
  });
});
