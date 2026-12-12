import { describe, expect, it } from 'vitest';
import { SecretBox } from '../src/crypto.js';
import { openDatabase } from '../src/db/index.js';
import { Store } from '../src/db/store.js';

function setup() {
  const store = new Store(openDatabase(':memory:'), new SecretBox('k'));
  const account = store.insertAccount({
    userId: 'u1',
    platform: 'telegram',
    externalId: '42',
    profileName: 'Me',
    credentials: { session: 'secret-session' },
  });
  return { store, account };
}

describe('SecretBox', () => {
  it('round-trips and detects tampering', () => {
    const box = new SecretBox('pw');
    const enc = box.encrypt({ token: 'abc' });
    expect(enc).not.toContain('abc');
    expect(box.decrypt(enc)).toEqual({ token: 'abc' });
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => box.decrypt(parts.join('.'))).toThrow();
    expect(() => new SecretBox('other').decrypt(enc)).toThrow();
  });
});

describe('Store', () => {
  it('keeps credentials encrypted at rest', () => {
    const { store, account } = setup();
    expect(account.credentials).not.toContain('secret-session');
    expect(store.decryptCredentials(account)).toEqual({ session: 'secret-session' });
  });

  it('orders messages with equal timestamps by numeric platform id', () => {
    const { store, account } = setup();
    const chat = store.upsertChat(account.id, { externalId: '1', title: 'Chat', type: 'private' });
    const ts = 1_700_000_000_000;
    for (const id of ['9', '10', '11', '100']) {
      store.upsertMessage(chat.id, {
        externalId: id,
        chatExternalId: '1',
        senderId: 'x',
        senderName: 'X',
        text: `m${id}`,
        outgoing: false,
        timestamp: ts,
      });
    }
    const all = store.listMessages(chat.id, { limit: 10 });
    expect(all.map((m) => m.externalId)).toEqual(['9', '10', '11', '100']);
    const before = store.listMessages(chat.id, { limit: 10, before: all[2] });
    expect(before.map((m) => m.externalId)).toEqual(['9', '10']);
  });

  it('keeps workspace chat flags when the platform resyncs', () => {
    const { store, account } = setup();
    const chat = store.upsertChat(account.id, { externalId: '1', title: 'Old', type: 'group', muted: false });
    store.setChatFlags(chat.id, { muted: true, pinned: true });
    const resynced = store.upsertChat(account.id, { externalId: '1', title: 'New', type: 'group', muted: false, unreadCount: 3 });
    expect(resynced.title).toBe('New');
    expect(resynced.muted).toBe(true);
    expect(resynced.pinned).toBe(true);
    expect(resynced.unreadCount).toBe(3);
  });

  it('does not move the chat preview backwards for older messages', () => {
    const { store, account } = setup();
    const chat = store.upsertChat(account.id, { externalId: '1', title: 'C', type: 'private' });
    const newer = store.upsertMessage(chat.id, {
      externalId: '2', chatExternalId: '1', senderId: 'a', senderName: 'A', text: 'newer', outgoing: false, timestamp: 2000,
    });
    store.touchChatWithMessage(chat.id, newer);
    const older = store.upsertMessage(chat.id, {
      externalId: '1', chatExternalId: '1', senderId: 'a', senderName: 'A', text: 'older', outgoing: false, timestamp: 1000,
    });
    store.touchChatWithMessage(chat.id, older);
    expect(store.getChat(chat.id)!.lastMessagePreview).toBe('newer');
  });

  it('fills reply previews from cached messages', () => {
    const { store, account } = setup();
    const chat = store.upsertChat(account.id, { externalId: '1', title: 'C', type: 'private' });
    store.upsertMessage(chat.id, {
      externalId: '1', chatExternalId: '1', senderId: 'a', senderName: 'Ann', text: 'original', outgoing: false, timestamp: 1000,
    });
    const reply = store.upsertMessage(chat.id, {
      externalId: '2', chatExternalId: '1', senderId: 'me', senderName: null, text: 'reply', outgoing: true, timestamp: 2000,
      replyTo: { externalId: '1' },
    });
    expect(reply.replyTo).toEqual({ externalId: '1', senderName: 'Ann', text: 'original' });
  });

  it('escapes LIKE wildcards in search', () => {
    const { store, account } = setup();
    store.upsertChat(account.id, { externalId: '1', title: '100% legit', type: 'group' });
    store.upsertChat(account.id, { externalId: '2', title: 'Other', type: 'group' });
    expect(store.listChats('u1', { q: '%' }).map((c) => c.title)).toEqual(['100% legit']);
  });
});
