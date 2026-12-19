import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountDTO,
  AccountIcon,
  AccountStatus,
  ChatDTO,
  LoginSessionDTO,
  LoginStep,
  MessageDTO,
  Platform,
  PlatformInfo,
  ServerToClientEvents,
} from '@aochat/shared';
import { webAppOf, websiteUrl, type ApiPlatform } from '@aochat/shared';
import {
  AuthRequiredError,
  UserFacingError,
  type Connector,
  type ConnectorEvents,
  type DriverRegistry,
  type LoginFlow,
  type LoginResult,
  type MediaFile,
  type NormalizedChat,
  type NormalizedMessage,
  type Profile,
} from '../connectors/types.js';
import { newId } from '../crypto.js';
import { ALL_PLATFORMS } from '../connectors/index.js';
import type { Store } from '../db/store.js';
import type { Logger } from '../logger.js';
import { checkedPicture } from './pictures.js';
import { parseWebNotification } from './webNotifications.js';

/** Delivers realtime events to every open client of a workspace user. */
export interface Broadcaster {
  toUser<E extends keyof ServerToClientEvents>(
    userId: string,
    event: E,
    ...args: Parameters<ServerToClientEvents[E]>
  ): void;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface LiveAccount {
  id: string;
  userId: string;
  platform: Platform;
  connector: Connector;
  ready: boolean;
}

interface LoginSession {
  id: string;
  userId: string;
  platform: Platform;
  flow: LoginFlow;
  step: LoginStep;
  createdAt: number;
  busy: boolean;
  finished: boolean;
}

const LOGIN_TTL_MS = 15 * 60 * 1000;
const AVATAR_TTL_MS = 24 * 60 * 60 * 1000;
const CHAT_SYNC_LIMIT = 200;
/** Web apps sometimes show the same notification twice in quick succession. */
const WEB_DUPLICATE_MS = 1500;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export class AccountManager {
  private readonly live = new Map<string, LiveAccount>();
  private readonly logins = new Map<string, LoginSession>();
  /** Live sessions from finished logins, waiting for their account's connector to adopt them. */
  private readonly handoffs = new Map<string, unknown>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    private readonly store: Store,
    private readonly drivers: DriverRegistry,
    private readonly broadcast: Broadcaster,
    private readonly log: Logger,
    private readonly cacheDir: string,
  ) {
    this.sweeper = setInterval(() => this.sweepLogins(), 60_000);
    this.sweeper.unref();
  }

  // -------------------------------------------------------------------------
  // Platforms
  // -------------------------------------------------------------------------

  platforms(): PlatformInfo[] {
    return [...this.drivers.values()].map((d) => {
      const availability = d.availability();
      return {
        ...d.info,
        available: availability.available,
        unavailableReason: availability.available ? undefined : availability.reason,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Account lifecycle
  // -------------------------------------------------------------------------

  /** Start every enabled account. Failures are recorded on the account, never thrown. */
  async restoreAll(): Promise<void> {
    const rows = this.store.listEnabledAccountRows();
    this.log.info(`Restoring ${rows.length} account(s)`);
    await Promise.allSettled(rows.map((r) => this.startAccount(r.id)));
  }

  async shutdown(): Promise<void> {
    clearInterval(this.sweeper);
    for (const session of this.logins.values()) await session.flow.cancel().catch(() => undefined);
    this.logins.clear();
    await Promise.allSettled([...this.live.values()].map((l) => l.connector.stop()));
    this.live.clear();
  }

  async startAccount(accountId: string): Promise<void> {
    const row = this.store.getAccountRow(accountId);
    if (!row) return;
    await this.stopLive(accountId);

    // Browser-based accounts run in the desktop app; the server has nothing to connect.
    if (row.kind === 'web') {
      this.setStatus(accountId, 'connected');
      return;
    }

    const driver = this.drivers.get(row.platform);
    if (!driver) {
      this.setStatus(accountId, 'error', `The ${row.platform} integration is not enabled on this server.`);
      return;
    }

    let credentials: Record<string, unknown>;
    try {
      credentials = this.store.decryptCredentials(row);
    } catch {
      this.setStatus(accountId, 'auth_required', 'Stored credentials could not be read. Please sign in again.');
      return;
    }

    const log = this.log.child(`${row.platform}:${accountId.slice(0, 8)}`);
    const handoff = this.handoffs.get(accountId);
    this.handoffs.delete(accountId);
    const store = this.store;
    const live: LiveAccount = {
      id: accountId,
      userId: row.user_id,
      platform: row.platform,
      ready: false,
      connector: driver.createConnector({
        accountId,
        credentials,
        logger: log,
        handoff,
        storage: {
          get: (keys) => store.kvGet(accountId, keys),
          set: (entries) => store.kvSet(accountId, entries),
          keys: (prefix) => store.kvKeys(accountId, prefix),
          clear: () => store.kvClear(accountId),
        },
        emit: (event, ...args) => {
          // Ignore late events from a connector that has been replaced.
          if (this.live.get(accountId) !== live) return;
          try {
            this.handleEvent(live, event, args as never);
          } catch (err) {
            log.error(`Failed to handle ${event} event`, err);
          }
        },
      }),
    };
    this.live.set(accountId, live);
    this.setStatus(accountId, 'connecting');

    try {
      await live.connector.start();
      if (this.live.get(accountId) !== live) return;
      live.ready = true;
      const profile = await live.connector.getProfile().catch(() => null);
      if (profile) this.store.updateAccountProfile(accountId, profile);
      this.setStatus(accountId, 'connected');
      await this.syncChats(accountId);
    } catch (err) {
      if (this.live.get(accountId) !== live) return;
      live.ready = false;
      if (err instanceof AuthRequiredError) {
        this.setStatus(accountId, 'auth_required', err.message);
        await this.stopLive(accountId);
      } else {
        log.error('Failed to start', err);
        this.setStatus(accountId, 'error', errorMessage(err));
      }
    }
  }

  private async stopLive(accountId: string): Promise<void> {
    const live = this.live.get(accountId);
    if (!live) return;
    this.live.delete(accountId);
    await live.connector.stop().catch((err) => this.log.warn(`Stop failed for ${accountId}`, err));
  }

  async stopAccount(accountId: string): Promise<void> {
    await this.stopLive(accountId);
    this.setStatus(accountId, 'disconnected');
  }

  async removeAccount(userId: string, accountId: string): Promise<void> {
    const row = this.requireAccount(userId, accountId);
    const live = this.live.get(accountId);
    if (live?.ready) {
      // Revoke the platform session, but never let a slow network block removal.
      await Promise.race([
        live.connector.logout().catch((err) => this.log.warn('Logout failed', err)),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    await this.stopLive(accountId);
    this.store.deleteAccount(row.id);
    fs.rmSync(path.join(this.cacheDir, row.id), { recursive: true, force: true });
    this.broadcast.toUser(userId, 'account:removed', { id: row.id });
  }

  async updateAccount(
    userId: string,
    accountId: string,
    prefs: { displayName?: string | null; color?: string | null; icon?: AccountIcon; enabled?: boolean },
  ): Promise<AccountDTO> {
    const row = this.requireAccount(userId, accountId);
    this.store.updateAccountPrefs(accountId, prefs);
    if (prefs.enabled === false && row.enabled === 1) await this.stopAccount(accountId);
    if (prefs.enabled === true && row.enabled === 0) void this.startAccount(accountId);
    this.emitAccount(accountId);
    return this.store.getAccountDTO(accountId)!;
  }

  /** Put the user's accounts in a new order, in every window they have open. */
  reorderAccounts(userId: string, ids: readonly string[]): AccountDTO[] {
    const order = this.store.reorderAccounts(userId, ids);
    this.broadcast.toUser(userId, 'accounts:reordered', { ids: order });
    return this.store.listAccounts(userId);
  }

  async reconnect(userId: string, accountId: string): Promise<void> {
    this.requireAccount(userId, accountId);
    await this.startAccount(accountId);
  }

  /** Remove every account a user owns, for example when they delete their workspace account. */
  async removeAllAccounts(userId: string): Promise<void> {
    for (const account of this.store.listAccounts(userId)) await this.removeAccount(userId, account.id);
  }

  /** Point live connectors at a new owner after their rows were reassigned in the database. */
  reassignUser(fromUserId: string, toUserId: string): void {
    for (const live of this.live.values()) if (live.userId === fromUserId) live.userId = toUserId;
  }

  listAccounts(userId: string): AccountDTO[] {
    return this.store.listAccounts(userId);
  }

  private requireAccount(userId: string, accountId: string) {
    const row = this.store.getAccountRowForUser(userId, accountId);
    if (!row) throw new HttpError(404, 'Account not found');
    return row;
  }

  private requireLive(accountId: string): LiveAccount {
    const live = this.live.get(accountId);
    if (!live?.ready) throw new HttpError(409, 'This account is not connected right now.');
    return live;
  }

  private setStatus(accountId: string, status: AccountStatus, message: string | null = null): void {
    this.store.updateAccountStatus(accountId, status, message);
    this.emitAccount(accountId);
  }

  private emitAccount(accountId: string): void {
    const row = this.store.getAccountRow(accountId);
    const dto = this.store.getAccountDTO(accountId);
    if (row && dto) this.broadcast.toUser(row.user_id, 'account:updated', dto);
  }

  async syncChats(accountId: string): Promise<void> {
    const live = this.requireLive(accountId);
    const chats = await live.connector.listChats(CHAT_SYNC_LIMIT);
    this.store.db.transaction(() => {
      for (const chat of chats) this.store.upsertChat(accountId, chat);
    })();
    this.broadcast.toUser(live.userId, 'chats:synced', { accountId });
    this.emitAccount(accountId);
  }

  // -------------------------------------------------------------------------
  // Browser-based accounts (signed in through the platform's web app)
  // -------------------------------------------------------------------------

  addWebAccount(userId: string, input: { platform: Platform; url?: string; name?: string; enabled?: boolean }): AccountDTO {
    const { platform } = input;
    let webUrl: string | null = null;
    if (platform === 'website') {
      webUrl = websiteUrl(input.url ?? '');
      if (!webUrl) throw new HttpError(400, 'Enter the address of a secure website, such as https://mail.example.com.');
    }
    const app = webAppOf({ platform, webUrl });
    // The server's list of allowed platforms covers the apps it can connect to itself.
    const blocked = (ALL_PLATFORMS as Platform[]).includes(platform) && !this.drivers.has(platform as ApiPlatform);
    if (!app || blocked) throw new HttpError(400, 'This app does not support browser sign-in.');
    const base = input.name?.trim() || app.name;
    const taken = new Set(this.store.listAccounts(userId).map((a) => a.displayName));
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
    const row = this.store.insertAccount({
      userId,
      platform,
      kind: 'web',
      webUrl,
      externalId: `web:${newId()}`,
      profileName: name,
      credentials: {},
    });
    // Added turned off when something has to be set up before it may connect.
    if (input.enabled === false) this.store.updateAccountPrefs(row.id, { enabled: false });
    this.setStatus(row.id, 'connected');
    return this.store.getAccountDTO(row.id)!;
  }

  private requireWebAccount(userId: string, accountId: string) {
    const row = this.requireAccount(userId, accountId);
    if (row.kind !== 'web') throw new HttpError(400, 'This is not a browser-based account.');
    return row;
  }

  /** Put a web app's notification into the unified inbox. Returns the chat it belongs to. */
  ingestWebNotification(userId: string, accountId: string, input: { title: string; body: string }): ChatDTO {
    const row = this.requireWebAccount(userId, accountId);
    if (row.enabled !== 1) throw new HttpError(409, 'This account is turned off.');
    const parsed = parseWebNotification(row.platform, input.title, input.body);
    const externalId = `web:${parsed.chatTitle.toLowerCase()}`;
    const text = parsed.text || 'New message';
    const now = Date.now();

    let chat = this.store.getChatByExternal(accountId, externalId);
    if (chat) {
      const [last] = this.store.listMessages(chat.id, { limit: 1 });
      if (last && last.text === text && last.senderName === parsed.senderName && now - last.timestamp < WEB_DUPLICATE_MS) {
        return chat;
      }
    } else {
      chat = this.store.upsertChat(accountId, {
        externalId,
        title: parsed.chatTitle,
        type: parsed.type,
        unreadCount: 0,
        canSend: false,
      });
      // People who write to you become contacts, so they can have notes and tags.
      if (parsed.type === 'private') this.store.upsertContacts(accountId, [{ externalId, name: parsed.chatTitle }]);
    }

    const dto = this.store.upsertMessage(chat.id, {
      externalId: newId(),
      chatExternalId: externalId,
      senderId: null,
      senderName: parsed.senderName,
      text,
      outgoing: false,
      timestamp: now,
    });
    this.store.touchChatWithMessage(chat.id, dto);
    this.store.incrementChatUnread(chat.id);
    const updated = this.store.getChat(chat.id)!;
    this.broadcast.toUser(userId, 'message:new', {
      message: dto,
      chat: updated,
      notify: !updated.muted && !updated.archived,
    });
    this.emitAccount(accountId);
    return updated;
  }

  /** The user caught up inside the web app, so nothing from it is unread any more. */
  markWebAccountRead(userId: string, accountId: string): void {
    this.requireWebAccount(userId, accountId);
    const changed = this.store.clearAccountUnread(accountId);
    for (const id of changed) this.broadcast.toUser(userId, 'chat:updated', this.store.getChat(id)!);
    if (changed.length) this.emitAccount(accountId);
  }

  // -------------------------------------------------------------------------
  // Connector events
  // -------------------------------------------------------------------------

  private handleEvent<K extends keyof ConnectorEvents>(
    live: LiveAccount,
    event: K,
    args: Parameters<ConnectorEvents[K]>,
  ): void {
    const { id: accountId, userId } = live;
    switch (event) {
      case 'message': {
        const [message, chat] = args as Parameters<ConnectorEvents['message']>;
        this.ingestMessage(live, message, chat);
        break;
      }
      case 'messageEdited': {
        const [message] = args as Parameters<ConnectorEvents['messageEdited']>;
        const chat = this.store.getChatByExternal(accountId, message.chatExternalId);
        if (!chat) return;
        const dto = this.store.upsertMessage(chat.id, message);
        this.store.refreshChatPreview(chat.id);
        this.broadcast.toUser(userId, 'message:updated', dto);
        this.broadcast.toUser(userId, 'chat:updated', this.store.getChat(chat.id)!);
        break;
      }
      case 'messagesDeleted': {
        const [chatExternalId, ids] = args as Parameters<ConnectorEvents['messagesDeleted']>;
        const targets = new Map<string, string[]>();
        if (chatExternalId) {
          const chat = this.store.getChatByExternal(accountId, chatExternalId);
          if (chat) targets.set(chat.id, ids);
        } else {
          for (const [chatId, list] of this.store.findChatsWithMessages(accountId, ids)) targets.set(chatId, list);
        }
        for (const [chatId, list] of targets) {
          const removed = this.store.deleteMessagesByExternal(chatId, list);
          if (!removed.length) continue;
          this.store.refreshChatPreview(chatId);
          this.broadcast.toUser(userId, 'message:deleted', { chatId, ids: removed });
          this.broadcast.toUser(userId, 'chat:updated', this.store.getChat(chatId)!);
        }
        break;
      }
      case 'readState': {
        const [chatExternalId, unread] = args as Parameters<ConnectorEvents['readState']>;
        const chat = this.store.getChatByExternal(accountId, chatExternalId);
        if (!chat || chat.unreadCount === unread) return;
        this.store.setChatUnread(chat.id, unread);
        this.broadcast.toUser(userId, 'chat:updated', this.store.getChat(chat.id)!);
        this.emitAccount(accountId);
        break;
      }
      case 'outboxRead': {
        const [chatExternalId, upTo] = args as Parameters<ConnectorEvents['outboxRead']>;
        const chat = this.store.getChatByExternal(accountId, chatExternalId);
        if (!chat) return;
        for (const m of this.store.markOutgoingRead(chat.id, upTo)) {
          this.broadcast.toUser(userId, 'message:updated', m);
        }
        break;
      }
      case 'chatUpdated': {
        const [chat] = args as Parameters<ConnectorEvents['chatUpdated']>;
        const dto = this.store.upsertChat(accountId, chat);
        this.broadcast.toUser(userId, 'chat:updated', dto);
        this.emitAccount(accountId);
        break;
      }
      case 'historySync': {
        const [chats, messages] = args as Parameters<ConnectorEvents['historySync']>;
        this.importHistory(live, chats, messages);
        break;
      }
      case 'status': {
        const [status, message] = args as Parameters<ConnectorEvents['status']>;
        live.ready = status === 'connected';
        this.setStatus(accountId, status, message ?? null);
        break;
      }
      case 'credentials': {
        const [credentials] = args as Parameters<ConnectorEvents['credentials']>;
        this.store.updateAccountCredentials(accountId, credentials);
        break;
      }
    }
  }

  private importHistory(live: LiveAccount, chats: NormalizedChat[], messages: NormalizedMessage[]): void {
    const { id: accountId, userId } = live;
    this.store.db.transaction(() => {
      for (const chat of chats) this.store.upsertChat(accountId, chat);
      for (const message of messages) {
        const chat = this.store.getChatByExternal(accountId, message.chatExternalId);
        if (!chat) continue;
        const dto = this.store.upsertMessage(chat.id, message);
        this.store.touchChatWithMessage(chat.id, dto);
      }
    })();
    if (chats.length || messages.length) {
      this.broadcast.toUser(userId, 'chats:synced', { accountId });
      this.emitAccount(accountId);
    }
  }

  private ingestMessage(live: LiveAccount, message: NormalizedMessage, chatInfo: NormalizedChat): void {
    const { id: accountId, userId } = live;
    let chat = this.store.getChatByExternal(accountId, message.chatExternalId);
    if (!chat) {
      chat = this.store.upsertChat(accountId, { ...chatInfo, lastMessage: null, unreadCount: 0 });
    }
    const existed = this.store.getMessageByExternal(chat.id, message.externalId);
    const dto = this.store.upsertMessage(chat.id, message);
    this.store.touchChatWithMessage(chat.id, dto);
    const isNewIncoming = !existed && !message.outgoing;
    if (isNewIncoming) this.store.incrementChatUnread(chat.id);
    const updated = this.store.getChat(chat.id)!;
    const notify = isNewIncoming && !updated.muted && !updated.archived && dto.kind !== 'service';
    this.broadcast.toUser(userId, 'message:new', { message: dto, chat: updated, notify });
    if (isNewIncoming) this.emitAccount(accountId);
  }

  // -------------------------------------------------------------------------
  // Chats & messages
  // -------------------------------------------------------------------------

  private requireChat(userId: string, chatId: string): ChatDTO {
    const chat = this.store.getChatForUser(userId, chatId);
    if (!chat) throw new HttpError(404, 'Chat not found');
    return chat;
  }

  async fetchMessages(
    userId: string,
    chatId: string,
    opts: { beforeId?: string; limit: number },
  ): Promise<{ messages: MessageDTO[]; source: 'live' | 'cache' }> {
    const chat = this.requireChat(userId, chatId);
    const before = opts.beforeId ? this.store.getMessage(opts.beforeId) : undefined;
    if (opts.beforeId && (!before || before.chatId !== chat.id)) throw new HttpError(400, 'Unknown message cursor');

    let source: 'live' | 'cache' = 'cache';
    const live = this.live.get(chat.accountId);
    if (live?.ready) {
      try {
        const fetched = await live.connector.getMessages(chat.externalId, {
          limit: opts.limit,
          beforeExternalId: before?.externalId,
        });
        this.store.db.transaction(() => {
          for (const m of fetched) this.store.upsertMessage(chat.id, m);
        })();
        source = 'live';
      } catch (err) {
        this.log.warn(`Falling back to cached messages for chat ${chat.id}`, errorMessage(err));
      }
    }
    return { messages: this.store.listMessages(chat.id, { before, limit: opts.limit }), source };
  }

  async sendMessage(userId: string, chatId: string, input: { text: string; replyToId?: string }): Promise<MessageDTO> {
    const chat = this.requireChat(userId, chatId);
    if (!chat.canSend) throw new HttpError(403, 'You cannot send messages in this chat.');
    const live = this.requireLive(chat.accountId);
    const replyTo = input.replyToId ? this.store.getMessage(input.replyToId) : undefined;
    const sent = await live.connector.sendMessage(chat.externalId, {
      text: input.text,
      replyToExternalId: replyTo?.chatId === chat.id ? replyTo.externalId : undefined,
    });
    const dto = this.store.upsertMessage(chat.id, sent);
    this.store.touchChatWithMessage(chat.id, dto);
    this.broadcast.toUser(userId, 'message:new', { message: dto, chat: this.store.getChat(chat.id)!, notify: false });
    return dto;
  }

  async markRead(userId: string, chatId: string): Promise<ChatDTO> {
    const chat = this.requireChat(userId, chatId);
    this.store.setChatUnread(chat.id, 0);
    const updated = this.store.getChat(chat.id)!;
    this.broadcast.toUser(userId, 'chat:updated', updated);
    this.emitAccount(chat.accountId);
    const live = this.live.get(chat.accountId);
    if (live?.ready) {
      live.connector.markRead(chat.externalId).catch((err) => this.log.warn('markRead failed', errorMessage(err)));
    }
    return updated;
  }

  setChatFlags(userId: string, chatId: string, flags: { pinned?: boolean; muted?: boolean; archived?: boolean }): ChatDTO {
    const chat = this.requireChat(userId, chatId);
    this.store.setChatFlags(chat.id, flags);
    const updated = this.store.getChat(chat.id)!;
    this.broadcast.toUser(userId, 'chat:updated', updated);
    this.emitAccount(chat.accountId);
    return updated;
  }

  async downloadMedia(userId: string, chatId: string, messageId: string): Promise<MediaFile> {
    const chat = this.requireChat(userId, chatId);
    const message = this.store.getMessage(messageId);
    if (!message || message.chatId !== chat.id || !message.media?.downloadable) {
      throw new HttpError(404, 'No downloadable media on this message');
    }
    const live = this.requireLive(chat.accountId);
    if (!live.connector.downloadMedia) throw new HttpError(404, 'Media download is not supported for this platform');
    return this.cached(chat.accountId, `media-${message.id}`, Number.POSITIVE_INFINITY, () =>
      live.connector.downloadMedia!(chat.externalId, message.externalId),
    );
  }

  async chatAvatar(userId: string, chatId: string): Promise<MediaFile> {
    const chat = this.requireChat(userId, chatId);
    const live = this.live.get(chat.accountId);
    return this.cached(chat.accountId, `chat-${chat.externalId}`, AVATAR_TTL_MS, async () => {
      // Offline accounts must not cache a miss; the photo may exist.
      if (!live?.ready || !live.connector.getChatAvatar) throw new HttpError(404, 'Not available');
      return live.connector.getChatAvatar(chat.externalId);
    });
  }

  async contactAvatar(userId: string, contactId: string): Promise<MediaFile> {
    const contact = this.store.getContactForUser(userId, contactId);
    if (!contact) throw new HttpError(404, 'Contact not found');
    const live = this.live.get(contact.accountId);
    return this.cached(contact.accountId, `contact-${contact.externalId}`, AVATAR_TTL_MS, async () => {
      if (!live?.ready || !live.connector.getContactAvatar) throw new HttpError(404, 'Not available');
      return live.connector.getContactAvatar(contact.externalId);
    });
  }

  /**
   * The account's own profile picture from its chat app, checked and kept on disk for a day.
   * While the account is offline or the app does not answer, the last one keeps showing.
   */
  async accountAvatar(userId: string, accountId: string): Promise<MediaFile> {
    const row = this.requireAccount(userId, accountId);
    if (row.kind !== 'api') throw new HttpError(404, 'Not available');
    const live = this.live.get(row.id);
    return this.cached(
      row.id,
      'own-avatar',
      AVATAR_TTL_MS,
      async () => {
        if (!live?.ready || !live.connector.getOwnAvatar) throw new HttpError(404, 'Not available');
        let file: MediaFile | null;
        try {
          file = await live.connector.getOwnAvatar();
        } catch (err) {
          // A failed request says nothing about the picture, so it is not remembered as missing.
          this.log.warn(`Profile picture not available for ${row.id}`, errorMessage(err));
          throw new HttpError(404, 'Not available');
        }
        return checkedPicture(file);
      },
      { keepStale: true },
    );
  }

  /** Disk cache for avatars and media so the platform is not asked twice. */
  private async cached(
    accountId: string,
    key: string,
    ttlMs: number,
    load: () => Promise<MediaFile | null>,
    opts: { keepStale?: boolean } = {},
  ): Promise<MediaFile> {
    const dir = path.join(this.cacheDir, accountId);
    const base = path.join(dir, crypto.createHash('sha1').update(key).digest('hex'));
    const metaFile = `${base}.json`;
    let stale: MediaFile | null = null;
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { mime: string; name?: string; at: number; empty?: boolean };
      if (Date.now() - meta.at < ttlMs) {
        if (meta.empty) throw new HttpError(404, 'Not available');
        return { data: fs.readFileSync(`${base}.bin`), mime: meta.mime, name: meta.name };
      }
      if (opts.keepStale && !meta.empty) stale = { data: fs.readFileSync(`${base}.bin`), mime: meta.mime, name: meta.name };
    } catch (err) {
      if (err instanceof HttpError) throw err;
    }
    let file: MediaFile | null;
    try {
      file = await load();
    } catch (err) {
      if (stale) return stale;
      throw err;
    }
    fs.mkdirSync(dir, { recursive: true });
    if (!file || file.data.length === 0) {
      // Remember misses briefly so lists of chats without photos stay cheap.
      fs.writeFileSync(metaFile, JSON.stringify({ mime: '', at: Date.now(), empty: true }));
      throw new HttpError(404, 'Not available');
    }
    fs.writeFileSync(`${base}.bin`, file.data);
    fs.writeFileSync(metaFile, JSON.stringify({ mime: file.mime, name: file.name, at: Date.now() }));
    return file;
  }

  // -------------------------------------------------------------------------
  // Contacts
  // -------------------------------------------------------------------------

  async syncContacts(userId: string, accountId?: string): Promise<{ synced: number; failed: string[] }> {
    const targets = accountId
      ? [this.requireAccount(userId, accountId)]
      : this.store.listAccounts(userId).filter((a) => a.enabled && a.kind === 'api').map((a) => ({ id: a.id }));
    let synced = 0;
    const failed: string[] = [];
    for (const t of targets) {
      const live = this.live.get(t.id);
      if (!live?.ready) {
        failed.push(t.id);
        continue;
      }
      try {
        synced += this.store.upsertContacts(t.id, await live.connector.listContacts());
      } catch (err) {
        this.log.warn(`Contact sync failed for ${t.id}`, errorMessage(err));
        failed.push(t.id);
      }
    }
    return { synced, failed };
  }

  /** Find or create the direct chat with a contact. */
  async openContactChat(userId: string, contactId: string): Promise<ChatDTO> {
    const contact = this.store.getContactForUser(userId, contactId);
    if (!contact) throw new HttpError(404, 'Contact not found');
    const live = this.live.get(contact.accountId);
    if (live?.ready && live.connector.openDirectChat) {
      const chat = await live.connector.openDirectChat(contact.externalId);
      const dto = this.store.upsertChat(contact.accountId, chat);
      this.broadcast.toUser(userId, 'chat:updated', dto);
      return dto;
    }
    const existing = this.store.getChatByExternal(contact.accountId, contact.externalId);
    if (existing) return existing;
    throw new HttpError(409, 'Connect this account to start a chat with the contact.');
  }

  // -------------------------------------------------------------------------
  // Login flows
  // -------------------------------------------------------------------------

  async beginLogin(userId: string, platform: Platform): Promise<LoginSessionDTO> {
    const driver = this.drivers.get(platform);
    if (!driver) throw new HttpError(404, 'Unknown platform');
    const availability = driver.availability();
    if (!availability.available) throw new HttpError(400, availability.reason);

    const id = newId();
    const session: LoginSession = {
      id,
      userId,
      platform,
      createdAt: Date.now(),
      busy: true,
      finished: false,
      step: { kind: 'progress', title: 'Starting…' },
      flow: undefined as unknown as LoginFlow,
    };
    session.flow = driver.createLoginFlow({
      logger: this.log.child(`login:${platform}`),
      update: (result) => {
        void this.applyLoginResult(session, result).catch((err) => this.log.error('Login update failed', err));
      },
    });
    this.logins.set(id, session);
    try {
      return await this.applyLoginResult(session, await session.flow.start());
    } catch (err) {
      this.logins.delete(id);
      await session.flow.cancel().catch(() => undefined);
      throw err;
    } finally {
      session.busy = false;
    }
  }

  async submitLogin(userId: string, loginId: string, values: Record<string, string>): Promise<LoginSessionDTO> {
    const session = this.logins.get(loginId);
    if (!session || session.userId !== userId) throw new HttpError(404, 'This sign-in has expired. Please start again.');
    if (session.finished) return this.loginDTO(session);
    if (session.busy) throw new HttpError(409, 'Still working on the previous step.');
    session.busy = true;
    try {
      return await this.applyLoginResult(session, await session.flow.submit(values));
    } catch (err) {
      if (err instanceof UserFacingError || err instanceof HttpError) throw err;
      this.log.error('Login step failed', err);
      return this.applyLoginResult(session, { step: { kind: 'failed', error: errorMessage(err) } });
    } finally {
      session.busy = false;
    }
  }

  async cancelLogin(userId: string, loginId: string): Promise<void> {
    const session = this.logins.get(loginId);
    if (!session || session.userId !== userId) return;
    this.logins.delete(loginId);
    if (!session.finished) await session.flow.cancel().catch(() => undefined);
  }

  getLogin(userId: string, loginId: string): LoginSessionDTO {
    const session = this.logins.get(loginId);
    if (!session || session.userId !== userId) throw new HttpError(404, 'This sign-in has expired. Please start again.');
    return this.loginDTO(session);
  }

  private loginDTO(session: LoginSession): LoginSessionDTO {
    return { loginId: session.id, platform: session.platform, step: session.step };
  }

  private async applyLoginResult(session: LoginSession, result: LoginResult): Promise<LoginSessionDTO> {
    if (session.finished) return this.loginDTO(session);
    if ('step' in result) {
      session.step = result.step;
      if (result.step.kind === 'failed') session.finished = true;
    } else {
      session.finished = true;
      session.step = { kind: 'progress', title: 'Adding account…' };
      const accountId = this.completeLogin(session.userId, session.platform, result.complete);
      session.step = { kind: 'done', accountId };
    }
    const dto = this.loginDTO(session);
    this.broadcast.toUser(session.userId, 'login:update', dto);
    return dto;
  }

  private completeLogin(
    userId: string,
    platform: Platform,
    result: { credentials: Record<string, unknown>; profile: Profile; handoff?: unknown },
  ): string {
    const existing = this.store.findAccount(userId, platform, result.profile.externalId);
    let accountId: string;
    if (existing) {
      accountId = existing.id;
      this.store.updateAccountCredentials(accountId, result.credentials);
      this.store.updateAccountProfile(accountId, result.profile);
      this.store.updateAccountPrefs(accountId, { enabled: true });
    } else {
      accountId = this.store.insertAccount({
        userId,
        platform,
        externalId: result.profile.externalId,
        profileName: result.profile.name,
        username: result.profile.username,
        credentials: result.credentials,
      }).id;
    }
    if (result.handoff !== undefined) this.handoffs.set(accountId, result.handoff);
    this.emitAccount(accountId);
    void this.startAccount(accountId);
    return accountId;
  }

  private sweepLogins(): void {
    const cutoff = Date.now() - LOGIN_TTL_MS;
    for (const [id, session] of this.logins) {
      if (session.createdAt < cutoff) {
        this.logins.delete(id);
        if (!session.finished) void session.flow.cancel().catch(() => undefined);
      }
    }
  }
}
