import bigInt from 'big-integer';
import { Api } from 'telegram';
import { describe, expect, it } from 'vitest';
import { TelegramLoginFlow } from '../src/connectors/telegram/login.js';
import { canSendTo, chatTypeOf, normalizeMessage, serviceText } from '../src/connectors/telegram/normalize.js';
import { createLogger } from '../src/logger.js';

const logger = createLogger('test', 'error');

describe('Telegram normalisation', () => {
  it('maps text messages, replies and read state', () => {
    const msg = new Api.Message({
      id: 7,
      peerId: new Api.PeerUser({ userId: bigInt(100) }),
      date: 1_700_000_000,
      message: 'hello',
      out: true,
      replyTo: new Api.MessageReplyHeader({ replyToMsgId: 3 }),
    });
    const n = normalizeMessage(msg, { chatExternalId: '100', readOutboxMaxId: 7 });
    expect(n).toMatchObject({
      externalId: '7',
      chatExternalId: '100',
      text: 'hello',
      outgoing: true,
      timestamp: 1_700_000_000_000,
      replyTo: { externalId: '3' },
      status: 'read',
      kind: 'text',
      media: null,
    });
    expect(normalizeMessage(msg, { chatExternalId: '100', readOutboxMaxId: 6 }).status).toBe('sent');
  });

  it('labels photos and polls', () => {
    const photo = new Api.Message({
      id: 1,
      peerId: new Api.PeerUser({ userId: bigInt(1) }),
      date: 1,
      message: '',
      media: new Api.MessageMediaPhoto({
        photo: new Api.Photo({
          id: bigInt(1),
          accessHash: bigInt(1),
          fileReference: Buffer.alloc(0),
          date: 1,
          sizes: [],
          dcId: 1,
        }),
      }),
    });
    expect(normalizeMessage(photo, { chatExternalId: '1' }).media).toMatchObject({ kind: 'photo', downloadable: true });
  });

  it('describes service messages', () => {
    const svc = new Api.MessageService({
      id: 2,
      peerId: new Api.PeerChat({ chatId: bigInt(5) }),
      date: 1,
      action: new Api.MessageActionChatEditTitle({ title: 'New name' }),
    });
    expect(serviceText(svc, 'Ann')).toBe('Ann renamed the group to "New name"');
    const pin = new Api.MessageService({
      id: 3,
      peerId: new Api.PeerChat({ chatId: bigInt(5) }),
      date: 1,
      action: new Api.MessageActionPinMessage(),
    });
    expect(serviceText(pin, 'Ann')).toBe('Ann pinned a message');
  });

  it('classifies chats and send permissions', () => {
    const broadcast = new Api.Channel({
      id: bigInt(1),
      title: 'News',
      photo: new Api.ChatPhotoEmpty(),
      date: 1,
      broadcast: true,
    });
    expect(chatTypeOf(broadcast)).toBe('channel');
    expect(canSendTo(broadcast)).toBe(false);
    const supergroup = new Api.Channel({ id: bigInt(2), title: 'G', photo: new Api.ChatPhotoEmpty(), date: 1, megagroup: true });
    expect(chatTypeOf(supergroup)).toBe('group');
    expect(canSendTo(supergroup)).toBe(true);
    const bot = new Api.User({ id: bigInt(3), bot: true, firstName: 'Bot' });
    expect(chatTypeOf(bot)).toBe('bot');
  });
});

describe('Telegram login flow', () => {
  it('asks for API credentials when the server has none, and validates them offline', async () => {
    const flow = new TelegramLoginFlow({ apiId: null, apiHash: null }, { logger, update: () => {} });
    const first = await flow.start();
    if (!('step' in first) || first.step.kind !== 'form') throw new Error('expected form');
    expect(first.step.fields.map((f) => f.name)).toEqual(['apiId', 'apiHash', 'phone']);
    const bad = await flow.submit({ apiId: 'abc', apiHash: 'short', phone: '+15550000' });
    if (!('step' in bad) || bad.step.kind !== 'form') throw new Error('expected form');
    expect(bad.step.error).toMatch(/API ID/);
  });

  it('only asks for the phone when API credentials are configured', async () => {
    const flow = new TelegramLoginFlow({ apiId: 1, apiHash: 'a'.repeat(32) }, { logger, update: () => {} });
    const first = await flow.start();
    if (!('step' in first) || first.step.kind !== 'form') throw new Error('expected form');
    expect(first.step.fields.map((f) => f.name)).toEqual(['phone']);
    const bad = await flow.submit({ phone: '12' });
    if (!('step' in bad) || bad.step.kind !== 'form') throw new Error('expected form');
    expect(bad.step.error).toMatch(/full phone number/);
    await flow.cancel();
  });
});
