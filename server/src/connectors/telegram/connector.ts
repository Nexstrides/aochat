import bigInt from 'big-integer';
import { Api, TelegramClient, utils } from 'telegram';
import type { Entity, EntityLike } from 'telegram/define.js';
import { DeletedMessage, type DeletedMessageEvent } from 'telegram/events/DeletedMessage.js';
import { EditedMessage, type EditedMessageEvent } from 'telegram/events/EditedMessage.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import { Raw } from 'telegram/events/Raw.js';
import { UpdateConnectionState } from 'telegram/network/index.js';
import { StringSession } from 'telegram/sessions/index.js';
import {
  AuthRequiredError,
  UserFacingError,
  type Connector,
  type ConnectorContext,
  type FetchMessagesOptions,
  type MediaFile,
  type NormalizedChat,
  type NormalizedContact,
  type NormalizedMessage,
  type Profile,
  type SendMessageInput,
} from '../types.js';
import { createClient, isAuthError, rpcError } from './client.js';
import { displayName, hasPhoto, isMessageLike, normalizeChat, normalizeMessage } from './normalize.js';

interface TelegramCredentials {
  apiId: number;
  apiHash: string;
  session: string;
}

function peerKey(peer: Api.TypePeer | EntityLike): string {
  return utils.getPeerId(peer as EntityLike);
}

function guessImageMime(buf: Buffer): string {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF') return 'image/webp';
  return 'image/jpeg';
}

/**
 * A live Telegram user account (MTProto via GramJS). Each connected
 * account owns its own client and session, so any number can run at once.
 */
export class TelegramConnector implements Connector {
  private client: TelegramClient | null = null;
  private readonly creds: TelegramCredentials;
  /** Chat id (marked peer id) to input peer, filled from dialogs, contacts and updates. */
  private readonly peers = new Map<string, Api.TypeInputPeer>();
  private readonly entities = new Map<string, Entity>();
  private readonly readOutbox = new Map<string, number>();
  private stopped = false;
  private lastState: number | null = null;

  constructor(private readonly ctx: ConnectorContext) {
    this.creds = ctx.credentials as unknown as TelegramCredentials;
  }

  private get tg(): TelegramClient {
    if (!this.client) throw new UserFacingError('Telegram is not connected', 409);
    return this.client;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const client = createClient(new StringSession(this.creds.session), this.creds.apiId, this.creds.apiHash);
    this.client = client;
    await client.connect();
    let authorized = false;
    try {
      authorized = await client.checkAuthorization();
    } catch (err) {
      if (!isAuthError(err)) throw err;
    }
    if (!authorized) {
      await client.destroy().catch(() => undefined);
      this.client = null;
      throw new AuthRequiredError('Telegram ended this session. Sign in again to reconnect.');
    }

    client.addEventHandler((e: NewMessageEvent) => void this.onNewMessage(e), new NewMessage({}));
    client.addEventHandler((e: EditedMessageEvent) => void this.onEdited(e), new EditedMessage({}));
    client.addEventHandler((e: DeletedMessageEvent) => this.onDeleted(e), new DeletedMessage({}));
    client.addEventHandler((u: unknown) => this.onRaw(u), new Raw({}));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const client = this.client;
    this.client = null;
    if (client) await client.destroy().catch(() => undefined);
  }

  async logout(): Promise<void> {
    if (!this.client) return;
    await this.client.invoke(new Api.auth.LogOut()).catch(() => undefined);
  }

  async getProfile(): Promise<Profile> {
    const me = await this.call(() => this.tg.getMe());
    return { externalId: me.id.toString(), name: displayName(me), username: me.username ?? null };
  }

  // -------------------------------------------------------------------------
  // Chats & messages
  // -------------------------------------------------------------------------

  async listChats(limit: number): Promise<NormalizedChat[]> {
    const dialogs = await this.call(() => this.tg.getDialogs({ limit }));
    const now = Math.floor(Date.now() / 1000);
    const out: NormalizedChat[] = [];
    for (const d of dialogs) {
      if (!d.id) continue;
      const id = d.id.toString();
      this.peers.set(id, d.inputEntity);
      if (d.entity) this.entities.set(id, d.entity);
      const readOutboxMaxId = d.dialog instanceof Api.Dialog ? d.dialog.readOutboxMaxId : undefined;
      if (readOutboxMaxId) this.readOutbox.set(id, readOutboxMaxId);
      const muteUntil = d.dialog instanceof Api.Dialog ? (d.dialog.notifySettings?.muteUntil ?? 0) : 0;
      out.push({
        ...normalizeChat(id, d.entity),
        unreadCount: d.unreadCount,
        pinned: d.pinned,
        archived: d.archived,
        muted: muteUntil > now,
        lastMessage:
          d.message && isMessageLike(d.message)
            ? normalizeMessage(d.message, { chatExternalId: id, readOutboxMaxId })
            : null,
      });
    }
    return out;
  }

  private async resolve(chatExternalId: string): Promise<Api.TypeInputPeer> {
    const cached = this.peers.get(chatExternalId);
    if (cached) return cached;
    const lookup = async () => {
      const peer = await this.tg.getInputEntity(bigInt(chatExternalId));
      this.peers.set(chatExternalId, peer);
      return peer;
    };
    try {
      return await lookup();
    } catch {
      // The entity cache is in memory only; warm it from dialogs and contacts, then retry.
      await this.listChats(200).catch(() => undefined);
      if (this.peers.has(chatExternalId)) return this.peers.get(chatExternalId)!;
      await this.listContacts().catch(() => undefined);
      if (this.peers.has(chatExternalId)) return this.peers.get(chatExternalId)!;
      try {
        return await lookup();
      } catch {
        throw new UserFacingError('Telegram could not find this chat. It may have been deleted.', 404);
      }
    }
  }

  async getMessages(chatExternalId: string, opts: FetchMessagesOptions): Promise<NormalizedMessage[]> {
    const peer = await this.resolve(chatExternalId);
    const offsetId = opts.beforeExternalId ? Number.parseInt(opts.beforeExternalId, 10) : 0;
    const messages = await this.call(() => this.tg.getMessages(peer, { limit: opts.limit, offsetId }));
    const readOutboxMaxId = this.readOutbox.get(chatExternalId);
    return messages
      .filter(isMessageLike)
      .map((m) => normalizeMessage(m, { chatExternalId, readOutboxMaxId }))
      .reverse();
  }

  async sendMessage(chatExternalId: string, input: SendMessageInput): Promise<NormalizedMessage> {
    const peer = await this.resolve(chatExternalId);
    const sent = await this.call(() =>
      this.tg.sendMessage(peer, {
        message: input.text,
        replyTo: input.replyToExternalId ? Number.parseInt(input.replyToExternalId, 10) : undefined,
      }),
    );
    return normalizeMessage(sent, { chatExternalId });
  }

  async markRead(chatExternalId: string): Promise<void> {
    const peer = await this.resolve(chatExternalId);
    await this.call(() => this.tg.markAsRead(peer));
  }

  async downloadMedia(chatExternalId: string, messageExternalId: string): Promise<MediaFile | null> {
    const peer = await this.resolve(chatExternalId);
    const [msg] = await this.call(() => this.tg.getMessages(peer, { ids: [Number.parseInt(messageExternalId, 10)] }));
    if (!(msg instanceof Api.Message) || !msg.media) return null;
    const data = await this.call(() => this.tg.downloadMedia(msg, {}));
    if (!data || typeof data === 'string') return null;
    const mime = msg.photo ? 'image/jpeg' : (msg.file?.mimeType ?? 'application/octet-stream');
    return { data, mime, name: (msg.file?.name as string | undefined) ?? undefined };
  }

  async getChatAvatar(chatExternalId: string): Promise<MediaFile | null> {
    const peer = await this.resolve(chatExternalId);
    const data = await this.call(() => this.tg.downloadProfilePhoto(peer, { isBig: false }));
    if (!data || typeof data === 'string' || data.length === 0) return null;
    return { data, mime: guessImageMime(data) };
  }

  async getContactAvatar(contactExternalId: string): Promise<MediaFile | null> {
    return this.getChatAvatar(contactExternalId);
  }

  async getOwnAvatar(): Promise<MediaFile | null> {
    const me = await this.call(() => this.tg.getMe());
    const data = await this.call(() => this.tg.downloadProfilePhoto(me, { isBig: false }));
    if (!data || typeof data === 'string' || data.length === 0) return null;
    return { data, mime: guessImageMime(data) };
  }

  // -------------------------------------------------------------------------
  // Contacts
  // -------------------------------------------------------------------------

  async listContacts(): Promise<NormalizedContact[]> {
    const result = await this.call(() => this.tg.invoke(new Api.contacts.GetContacts({ hash: bigInt(0) })));
    if (!(result instanceof Api.contacts.Contacts)) return [];
    const out: NormalizedContact[] = [];
    for (const user of result.users) {
      if (!(user instanceof Api.User) || user.self) continue;
      const id = user.id.toString();
      this.peers.set(id, utils.getInputPeer(user) as Api.TypeInputPeer);
      this.entities.set(id, user);
      out.push({
        externalId: id,
        name: displayName(user),
        username: user.username ?? null,
        phone: user.phone ? `+${user.phone}` : null,
        hasAvatar: hasPhoto(user),
      });
    }
    return out;
  }

  async openDirectChat(contactExternalId: string): Promise<NormalizedChat> {
    await this.resolve(contactExternalId);
    let entity = this.entities.get(contactExternalId);
    if (!entity) {
      entity = await this.call(() => this.tg.getEntity(this.peers.get(contactExternalId)!));
      this.entities.set(contactExternalId, entity);
    }
    return normalizeChat(contactExternalId, entity);
  }

  // -------------------------------------------------------------------------
  // Updates
  // -------------------------------------------------------------------------

  private async onNewMessage(event: NewMessageEvent): Promise<void> {
    try {
      const msg = event.message;
      const chatId = msg.chatId?.toString();
      if (!chatId) return;
      const [chat, inputChat] = await Promise.all([
        msg.getChat().catch(() => undefined),
        msg.getInputChat().catch(() => undefined),
        msg.out ? Promise.resolve(undefined) : msg.getSender().catch(() => undefined),
      ]);
      if (inputChat) this.peers.set(chatId, inputChat as Api.TypeInputPeer);
      if (chat) this.entities.set(chatId, chat);
      this.ctx.emit('message', normalizeMessage(msg, { chatExternalId: chatId }), normalizeChat(chatId, chat));
    } catch (err) {
      this.ctx.logger.warn('Failed to process new message', err);
    }
  }

  private async onEdited(event: EditedMessageEvent): Promise<void> {
    try {
      const msg = event.message;
      const chatId = msg.chatId?.toString();
      if (!chatId) return;
      if (!msg.out) await msg.getSender().catch(() => undefined);
      this.ctx.emit('messageEdited', normalizeMessage(msg, { chatExternalId: chatId }));
    } catch (err) {
      this.ctx.logger.warn('Failed to process edit', err);
    }
  }

  private onDeleted(event: DeletedMessageEvent): void {
    const chatId = event.peer ? peerKey(event.peer) : null;
    this.ctx.emit(
      'messagesDeleted',
      chatId,
      event.deletedIds.map((id) => String(id)),
    );
  }

  private onRaw(update: unknown): void {
    if (update instanceof UpdateConnectionState) {
      if (this.stopped || update.state === this.lastState) return;
      this.lastState = update.state;
      if (update.state === UpdateConnectionState.connected) this.ctx.emit('status', 'connected');
      else this.ctx.emit('status', 'connecting', 'Reconnecting to Telegram…');
      return;
    }
    if (update instanceof Api.UpdateReadHistoryInbox) {
      this.ctx.emit('readState', peerKey(update.peer), update.stillUnreadCount);
    } else if (update instanceof Api.UpdateReadChannelInbox) {
      const id = peerKey(new Api.PeerChannel({ channelId: update.channelId }));
      this.ctx.emit('readState', id, update.stillUnreadCount);
    } else if (update instanceof Api.UpdateReadHistoryOutbox) {
      const id = peerKey(update.peer);
      this.readOutbox.set(id, update.maxId);
      this.ctx.emit('outboxRead', id, String(update.maxId));
    } else if (update instanceof Api.UpdateReadChannelOutbox) {
      const id = peerKey(new Api.PeerChannel({ channelId: update.channelId }));
      this.readOutbox.set(id, update.maxId);
      this.ctx.emit('outboxRead', id, String(update.maxId));
    }
  }

  /** Run a Telegram call and translate session errors into an auth-required state. */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isAuthError(err)) {
        this.ctx.emit('status', 'auth_required', 'Telegram ended this session. Sign in again to reconnect.');
        throw new UserFacingError('Telegram ended this session. Sign in again to reconnect.', 401);
      }
      const code = rpcError(err);
      if (code?.startsWith('FLOOD_WAIT')) {
        const seconds = (err as { seconds?: number }).seconds ?? 0;
        throw new UserFacingError(`Telegram rate limit: try again in ${seconds} seconds.`, 429);
      }
      if (code === 'CHAT_WRITE_FORBIDDEN' || code === 'CHAT_SEND_PLAIN_FORBIDDEN') {
        throw new UserFacingError('You are not allowed to send messages in this chat.', 403);
      }
      throw err;
    }
  }
}
