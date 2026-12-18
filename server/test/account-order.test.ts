import Database from 'better-sqlite3';
import request from 'supertest';
import type { AccountDTO } from '@aochat/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/index.js';
import { migrations } from '../src/db/migrations.js';
import { createTestServer } from './helpers.js';

let server: ReturnType<typeof createTestServer>;
afterEach(async () => server?.close());

const add = async (platform: string): Promise<AccountDTO> => (await request(server.app).post('/api/accounts/web').send({ platform }).expect(201)).body;
const order = async (): Promise<string[]> => ((await request(server.app).get('/api/accounts').expect(200)).body as AccountDTO[]).map((a) => a.displayName);

describe('order of the accounts in the sidebar', () => {
  it('keeps new accounts last and the order the user chose', async () => {
    server = createTestServer();
    const telegram = await add('telegram');
    const whatsapp = await add('whatsapp');
    const gmail = await add('gmail');
    expect(await order()).toEqual(['Telegram', 'WhatsApp', 'Gmail']);

    const moved = await request(server.app).put('/api/accounts/order').send({ ids: [gmail.id, telegram.id, whatsapp.id] }).expect(200);
    expect((moved.body as AccountDTO[]).map((a) => a.displayName)).toEqual(['Gmail', 'Telegram', 'WhatsApp']);
    expect(await order()).toEqual(['Gmail', 'Telegram', 'WhatsApp']);
    // Every window of the user hears of it.
    expect(server.events.filter((e) => e.event === 'accounts:reordered').at(-1)).toMatchObject({ userId: 'local', payload: { ids: [gmail.id, telegram.id, whatsapp.id] } });

    await add('slack');
    expect(await order()).toEqual(['Gmail', 'Telegram', 'WhatsApp', 'Slack']);
  });

  it('keeps accounts left out of the list, and ignores ids that are not the user’s', async () => {
    server = createTestServer();
    const a = await add('telegram');
    const b = await add('whatsapp');
    const c = await add('gmail');
    // A window that has not heard of the newest account yet moves the other two.
    await request(server.app).put('/api/accounts/order').send({ ids: [b.id, 'not-an-account', a.id, b.id] }).expect(200);
    expect(await order()).toEqual(['WhatsApp', 'Telegram', 'Gmail']);
    expect(server.events.filter((e) => e.event === 'accounts:reordered').at(-1)?.payload).toEqual({ ids: [b.id, a.id, c.id] });

    await request(server.app).put('/api/accounts/order').send({ ids: 'nope' }).expect(400);
    await request(server.app).put('/api/accounts/order').send({ ids: [42] }).expect(400);
  });

  it('never touches the order of another user’s accounts', async () => {
    server = createTestServer();
    const mine = await add('telegram');
    const theirs = server.store.insertAccount({ userId: 'someone-else', platform: 'telegram', kind: 'web', externalId: 'x', profileName: 'Theirs', credentials: {} });
    await request(server.app).put('/api/accounts/order').send({ ids: [theirs.id, mine.id] }).expect(200);
    expect(server.store.getAccountRow(theirs.id)?.position).toBe(0);
    expect(server.store.listAccounts('local').map((a) => a.id)).toEqual([mine.id]);
  });

  it('puts the accounts of an existing workspace in the order they were added', () => {
    const db = new Database(':memory:');
    // The schema as it was before the sidebar order existed.
    db.exec(migrations.slice(0, 7).join('\n'));
    db.pragma('user_version = 7');
    const insert = db.prepare(
      `INSERT INTO accounts (id, user_id, platform, kind, external_id, profile_name, credentials, created_at, updated_at) VALUES (?, ?, 'telegram', 'web', ?, ?, '', ?, 0)`,
    );
    insert.run('c', 'u1', 'c', 'Third', 300);
    insert.run('a', 'u1', 'a', 'First', 100);
    insert.run('b2', 'u1', 'b2', 'Second (same time, larger id)', 200);
    insert.run('b1', 'u1', 'b1', 'Second (same time)', 200);
    insert.run('z', 'u2', 'z', 'Other user', 50);
    migrate(db);
    const rows = db.prepare(`SELECT id, position FROM accounts ORDER BY user_id, position`).all();
    expect(rows).toEqual([
      { id: 'a', position: 0 },
      { id: 'b1', position: 1 },
      { id: 'b2', position: 2 },
      { id: 'c', position: 3 },
      { id: 'z', position: 0 },
    ]);
    db.close();
  });
});
