import type { MediaDTO } from '@aochat/shared';
import {
  downloadMediaMessage,
  getContentType,
  initAuthCreds,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  type AuthenticationCreds,
  type BaileysEventMap,
  type Chat,
  type Contact,
  type WAMessage,
  type WAMessageKey,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import {
  AuthRequiredError,
  UserFacingError,
  type Connector,
  type ConnectorContext,
  type LoginFlow,
  type LoginFlowContext,
  type LoginResult,
  type MediaFile,
  type NormalizedChat,
  type NormalizedContact,
  type NormalizedMessage,
  type PlatformDriver,
  type Profile,
  type SendMessageInput,
} from '../types.js';
import { fetchPicture } from '../../services/pictures.js';
import { baileysLogger, deserialize, KeyBackend, serialize, WaSession, type SessionSink } from './session.js';

/**
 * WhatsApp as a linked device (multi-device protocol via Baileys).
 * WhatsApp has no public API for personal accounts, so this uses the same
 * protocol as WhatsApp Web. History arrives once at link time and is kept
 * in the workspace database.
 */

const MAX_PROXY_BYTES = 50 * 1024 * 1024;
const MESSAGE_CACHE_SIZE = 3000;
const StubType = proto.WebMessageInfo.StubType;

interface WaHandoff {
  session: WaSession;
  buffer: Array<[keyof BaileysEventMap, unknown]>;
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'toNumber' in value) return (value as { toNumber(): number }).toNumber();
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function phoneOf(jid: string): string {
  const user = jid.split('@')[0]?.split(':')[0] ?? jid;
  return /^\d+$/.test(user) ? `+${user}` : user;
}

function ignoredJid(jid: string | null | undefined): boolean {
  return !jid || isJidStatusBroadcast(jid) || isJidBroadcast(jid) || Boolean(isJidNewsletter(jid));
}

function stubText(type: number | null | undefined, params: string[] | null | undefined): string | null {
  switch (type) {
    case StubType.GROUP_CREATE:
      return 'created the group';
    case StubType.GROUP_CHANGE_SUBJECT:
      return `changed the group name to "${params?.[0] ?? ''}"`;
    case StubType.GROUP_CHANGE_ICON:
      return 'changed the group icon';
    case StubType.GROUP_PARTICIPANT_ADD:
      return 'added a participant';
    case StubType.GROUP_PARTICIPANT_REMOVE:
      return 'removed a participant';
    case StubType.GROUP_PARTICIPANT_LEAVE:
      return 'left';
    case StubType.GROUP_PARTICIPANT_INVITE:
      return 'joined using an invite link';
    case StubType.CALL_MISSED_VOICE:
      return 'Missed voice call';
    case StubType.CALL_MISSED_VIDEO:
      return 'Missed video call';
    default:
      return null;
  }
}

function textOf(content: proto.IMessage | null | undefined): string {
  if (!content) return '';
  return (
    content.conversation ??
    content.extendedTextMessage?.text ??
    content.imageMessage?.caption ??
    content.videoMessage?.caption ??
    content.documentMessage?.caption ??
    ''
  );
}

class WhatsAppConnector implements Connector {
  private session: WaSession | null = null;
  private me = '';
  private readonly names = new Map<string, string>();
  private readonly groupNames = new Map<string, string>();
  private readonly lidToPn = new Map<string, string>();
  private readonly cache = new Map<string, WAMessage>();
  private readonly unread = new Map<string, WAMessageKey[]>();

  constructor(private readonly ctx: ConnectorContext) {}

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(): Promise<void> {
    this.loadPersisted();
    const handoff = this.ctx.handoff as WaHandoff | undefined;
    let session: WaSession;

    if (handoff) {
      // Adopt the socket from the QR login so nothing sent at link time is lost.
      session = handoff.session;
      session.backend.attach(this.ctx.storage);
      session.logger = this.ctx.logger;
      session.reconnectMode = 'always';
      this.ctx.emit('credentials', { creds: serialize(session.creds) });
    } else {
      const raw = this.ctx.credentials.creds;
      if (typeof raw !== 'string') throw new AuthRequiredError('WhatsApp needs to be linked again.');
      const keys = this.ctx.credentials.keys as Record<string, string> | undefined;
      if (keys && Object.keys(keys).length && this.ctx.storage.keys('sig:').length === 0) {
        this.ctx.storage.set(keys);
        this.ctx.emit('credentials', { creds: raw });
      }
      session = new WaSession({
        creds: deserialize<AuthenticationCreds>(raw),
        backend: new KeyBackend(this.ctx.storage),
        logger: this.ctx.logger,
        reconnect: 'always',
      });
    }

    this.session = session;
    session.onCreds = (creds) => this.ctx.emit('credentials', { creds: serialize(creds) });
    session.getMessage = (id) => this.cache.get(id);

    if (handoff) {
      session.sink = this.sink(() => undefined, () => undefined);
      this.onOpen();
      for (const [name, payload] of handoff.buffer) this.handle(name, payload as never);
      handoff.buffer.length = 0;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting to WhatsApp. Still retrying in the background.')), 45_000);
      session.sink = this.sink(
        () => {
          clearTimeout(timer);
          resolve();
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
      void session.open();
    });
  }

  private sink(onFirstOpen: () => void, onFail: (err: Error) => void): SessionSink {
    let opened = false;
    return {
      open: () => {
        this.onOpen();
        if (!opened) {
          opened = true;
          onFirstOpen();
        }
      },
      reconnecting: (reason) => this.ctx.emit('status', 'connecting', reason),
      loggedOut: () => {
        this.ctx.storage.clear();
        const message = 'WhatsApp unlinked this device. Link it again to reconnect.';
        this.ctx.emit('status', 'auth_required', message);
        onFail(new AuthRequiredError(message));
      },
      fatal: (message) => {
        this.ctx.emit('status', 'error', message);
        onFail(new Error(message));
      },
      event: (name, payload) => this.handle(name, payload),
    };
  }

  private onOpen(): void {
    const user = this.session?.sock?.user;
    if (user?.id) this.me = jidNormalizedUser(user.id);
    this.ctx.emit('status', 'connected');
  }

  async stop(): Promise<void> {
    this.session?.close();
    this.session = null;
  }

  async logout(): Promise<void> {
    await this.session?.logout();
    this.session = null;
  }

  private get sock() {
    const sock = this.session?.sock;
    if (!sock) throw new UserFacingError('WhatsApp is not connected', 409);
    return sock;
  }

  async getProfile(): Promise<Profile> {
    const user = this.sock.user;
    if (!user) throw new Error('WhatsApp profile not available');
    const jid = jidNormalizedUser(user.id);
    return { externalId: jid, name: user.name || user.verifiedName || phoneOf(jid), username: null };
  }

  // -------------------------------------------------------------------------
  // Identity helpers
  // -------------------------------------------------------------------------

  private loadPersisted(): void {
    const nameKeys = this.ctx.storage.keys('name:');
    for (const [k, v] of Object.entries(this.ctx.storage.get(nameKeys))) this.names.set(k.slice(5), v);
    const lidKeys = this.ctx.storage.keys('lid:');
    for (const [k, v] of Object.entries(this.ctx.storage.get(lidKeys))) this.lidToPn.set(k.slice(4), v);
  }

  private rememberName(jid: string, name: string | null | undefined, overwrite = true): void {
    if (!jid || !name) return;
    if (!overwrite && this.names.has(jid)) return;
    if (this.names.get(jid) === name) return;
    this.names.set(jid, name);
    this.ctx.storage.set({ [`name:${jid}`]: name });
  }

  private rememberLid(lid: string | null | undefined, pn: string | null | undefined): void {
    if (!lid || !pn || !lid.endsWith('@lid') || pn.endsWith('@lid')) return;
    const l = jidNormalizedUser(lid);
    const p = jidNormalizedUser(pn);
    if (this.lidToPn.get(l) === p) return;
    this.lidToPn.set(l, p);
    this.ctx.storage.set({ [`lid:${l}`]: p });
  }

  /** Prefer phone-number JIDs so the same person never shows up as two chats. */
  private canonical(jid: string | null | undefined, alt?: string | null): string {
    if (!jid) return '';
    const normalized = jidNormalizedUser(jid);
    if (normalized.endsWith('@lid')) {
      if (alt && !alt.endsWith('@lid')) {
        this.rememberLid(normalized, alt);
        return jidNormalizedUser(alt);
      }
      return this.lidToPn.get(normalized) ?? normalized;
    }
    return normalized;
  }

  private nameFor(jid: string): string {
    return this.names.get(jid) ?? phoneOf(jid);
  }

  private async chatInfo(jid: string, name?: string | null): Promise<NormalizedChat> {
    if (isJidGroup(jid)) {
      let title = name ?? this.groupNames.get(jid);
      if (!title && this.session?.sock) {
        title = await this.sock
          .groupMetadata(jid)
          .then((m) => m.subject)
          .catch(() => undefined);
      }
      if (title) this.groupNames.set(jid, title);
      return { externalId: jid, title: title ?? 'WhatsApp group', type: 'group', hasAvatar: true };
    }
    if (name) this.rememberName(jid, name, false);
    return { externalId: jid, title: this.nameFor(jid), type: 'private', hasAvatar: true };
  }

  // -------------------------------------------------------------------------
  // Normalisation
  // -------------------------------------------------------------------------

  private remember(msg: WAMessage): void {
    const id = msg.key.id;
    if (!id) return;
    this.cache.delete(id);
    this.cache.set(id, msg);
    if (this.cache.size > MESSAGE_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
  }

  private normalize(msg: WAMessage): NormalizedMessage | null {
    const key = msg.key;
    if (!key.id || ignoredJid(key.remoteJid)) return null;
    const chatJid = this.canonical(key.remoteJid, key.remoteJidAlt);
    const fromMe = Boolean(key.fromMe);
    const senderJid = fromMe ? this.me : isJidGroup(chatJid) ? this.canonical(key.participant, key.participantAlt) : chatJid;
    if (!fromMe && msg.pushName) this.rememberName(senderJid, msg.pushName, false);
    const senderName = fromMe ? null : msg.pushName || this.nameFor(senderJid);
    const base = {
      externalId: key.id,
      chatExternalId: chatJid,
      senderId: senderJid || null,
      senderName,
      outgoing: fromMe,
      timestamp: toNumber(msg.messageTimestamp) * 1000 || Date.now(),
    };

    const content = normalizeMessageContent(msg.message);
    if (!content) {
      const stub = stubText(msg.messageStubType, msg.messageStubParameters);
      if (!stub) return null;
      const who = fromMe ? 'You' : (senderName ?? 'Someone');
      return { ...base, text: stub.startsWith('Missed') ? stub : `${who} ${stub}`, kind: 'service' };
    }

    const type = getContentType(content);
    if (!type || type === 'protocolMessage' || type === 'reactionMessage' || type === 'senderKeyDistributionMessage') {
      return null;
    }

    let media: MediaDTO | null = null;
    let text = textOf(content);
    const sized = (m: { fileLength?: unknown; mimetype?: string | null } | null | undefined) => {
      const size = m?.fileLength ? toNumber(m.fileLength) : null;
      return { size, mime: m?.mimetype ?? null, downloadable: size === null || size <= MAX_PROXY_BYTES };
    };
    switch (type) {
      case 'imageMessage':
        media = { kind: 'photo', ...sized(content.imageMessage) };
        break;
      case 'videoMessage':
        media = { kind: content.videoMessage?.gifPlayback ? 'gif' : 'video', ...sized(content.videoMessage) };
        break;
      case 'ptvMessage':
        media = { kind: 'video', ...sized(content.ptvMessage) };
        break;
      case 'audioMessage':
        media = { kind: content.audioMessage?.ptt ? 'voice' : 'audio', ...sized(content.audioMessage) };
        break;
      case 'documentMessage':
        media = { kind: 'file', name: content.documentMessage?.fileName ?? 'Document', ...sized(content.documentMessage) };
        break;
      case 'stickerMessage':
        media = { kind: 'sticker', ...sized(content.stickerMessage), mime: content.stickerMessage?.mimetype ?? 'image/webp' };
        break;
      case 'locationMessage':
      case 'liveLocationMessage': {
        const loc = content.locationMessage ?? content.liveLocationMessage;
        media = { kind: 'location', name: content.locationMessage?.name ?? null, downloadable: false };
        if (loc?.degreesLatitude != null) text = `https://maps.google.com/?q=${loc.degreesLatitude},${loc.degreesLongitude}`;
        break;
      }
      case 'contactMessage':
        media = { kind: 'contact', name: content.contactMessage?.displayName ?? null, downloadable: false };
        break;
      case 'contactsArrayMessage':
        media = { kind: 'contact', name: content.contactsArrayMessage?.displayName ?? 'Contacts', downloadable: false };
        break;
      case 'pollCreationMessage':
      case 'pollCreationMessageV2':
      case 'pollCreationMessageV3': {
        const poll = content.pollCreationMessage ?? content.pollCreationMessageV2 ?? content.pollCreationMessageV3;
        media = { kind: 'poll', name: poll?.name ?? null, downloadable: false };
        break;
      }
      case 'conversation':
      case 'extendedTextMessage':
        break;
      default:
        if (!text) media = { kind: 'other', name: null, downloadable: false };
    }

    const contextInfo =
      content.extendedTextMessage?.contextInfo ??
      content.imageMessage?.contextInfo ??
      content.videoMessage?.contextInfo ??
      content.audioMessage?.contextInfo ??
      content.documentMessage?.contextInfo ??
      content.stickerMessage?.contextInfo;
    const replyTo = contextInfo?.stanzaId
      ? {
          externalId: contextInfo.stanzaId,
          text: textOf(normalizeMessageContent(contextInfo.quotedMessage)) || null,
          senderName: contextInfo.participant ? this.nameFor(this.canonical(contextInfo.participant)) : null,
        }
      : null;

    return {
      ...base,
      text,
      kind: 'text',
      media,
      replyTo,
      status: fromMe && toNumber(msg.status) >= proto.WebMessageInfo.Status.READ ? 'read' : 'sent',
    };
  }

  private normalizeChat(chat: Chat): NormalizedChat | null {
    if (ignoredJid(chat.id)) return null;
    const jid = this.canonical(chat.id, chat.pnJid);
    if (!jid) return null;
    if (chat.lidJid && chat.pnJid) this.rememberLid(chat.lidJid, chat.pnJid);
    const group = Boolean(isJidGroup(jid));
    if (chat.name) {
      if (group) this.groupNames.set(jid, chat.name);
      else this.rememberName(jid, chat.name, false);
    }
    const muteEnd = toNumber(chat.muteEndTime);
    return {
      externalId: jid,
      title: group ? (this.groupNames.get(jid) ?? chat.name ?? 'WhatsApp group') : this.nameFor(jid),
      type: group ? 'group' : 'private',
      unreadCount: chat.unreadCount ?? undefined,
      archived: Boolean(chat.archived),
      pinned: Boolean(chat.pinned),
      muted: muteEnd > Date.now() / 1000 || muteEnd === -1,
      hasAvatar: true,
      canSend: !chat.readOnly,
    };
  }

  private persistMedia(msg: WAMessage, normalized: NormalizedMessage): void {
    if (!normalized.media?.downloadable) return;
    this.ctx.storage.set({ [`msg:${normalized.chatExternalId}:${normalized.externalId}`]: serialize(msg) });
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  private handle<K extends keyof BaileysEventMap>(name: K, payload: BaileysEventMap[K]): void {
    switch (name) {
      case 'messaging-history.set':
        this.onHistory(payload as BaileysEventMap['messaging-history.set']);
        break;
      case 'messages.upsert':
        void this.onUpsert(payload as BaileysEventMap['messages.upsert']);
        break;
      case 'messages.update':
        for (const { key, update } of payload as BaileysEventMap['messages.update']) {
          if (key.fromMe && key.id && update.status != null && toNumber(update.status) >= proto.WebMessageInfo.Status.READ) {
            this.ctx.emit('outboxRead', this.canonical(key.remoteJid, key.remoteJidAlt), key.id);
          }
        }
        break;
      case 'messages.delete': {
        const p = payload as BaileysEventMap['messages.delete'];
        if ('keys' in p) {
          for (const key of p.keys) {
            if (key.id) this.ctx.emit('messagesDeleted', this.canonical(key.remoteJid, key.remoteJidAlt), [key.id]);
          }
        }
        break;
      }
      case 'chats.upsert':
        for (const chat of payload as Chat[]) {
          const n = this.normalizeChat(chat);
          if (n) this.ctx.emit('chatUpdated', n);
        }
        break;
      case 'chats.update':
        for (const update of payload as BaileysEventMap['chats.update']) {
          if (!update.id || ignoredJid(update.id)) continue;
          const jid = this.canonical(update.id, update.pnJid);
          if (typeof update.unreadCount === 'number') {
            this.ctx.emit('readState', jid, Math.max(0, update.unreadCount));
            if (update.unreadCount === 0) this.unread.delete(jid);
          }
        }
        break;
      case 'contacts.upsert':
      case 'contacts.update':
        for (const c of payload as Partial<Contact>[]) {
          if (!c.id) continue;
          if (c.lid && c.phoneNumber) this.rememberLid(c.lid, c.phoneNumber);
          const jid = this.canonical(c.id, c.phoneNumber);
          this.rememberName(jid, c.name ?? c.notify ?? c.verifiedName, Boolean(c.name));
        }
        break;
      case 'groups.update':
        for (const g of payload as BaileysEventMap['groups.update']) {
          if (!g.id || !g.subject) continue;
          this.groupNames.set(g.id, g.subject);
          this.ctx.emit('chatUpdated', { externalId: g.id, title: g.subject, type: 'group', hasAvatar: true });
        }
        break;
      case 'lid-mapping.update': {
        const m = payload as BaileysEventMap['lid-mapping.update'];
        this.rememberLid(m.lid, m.pn);
        break;
      }
      default:
        break;
    }
  }

  private onHistory(payload: BaileysEventMap['messaging-history.set']): void {
    for (const m of payload.lidPnMappings ?? []) this.rememberLid(m.lid, m.pn);
    for (const c of payload.contacts) {
      if (c.lid && c.phoneNumber) this.rememberLid(c.lid, c.phoneNumber);
      this.rememberName(this.canonical(c.id, c.phoneNumber), c.name ?? c.notify ?? c.verifiedName, Boolean(c.name));
    }
    const chats = new Map<string, NormalizedChat>();
    for (const chat of payload.chats) {
      const n = this.normalizeChat(chat);
      if (n) chats.set(n.externalId, n);
    }
    const messages: NormalizedMessage[] = [];
    for (const msg of payload.messages) {
      const n = this.normalize(msg);
      if (!n) continue;
      this.remember(msg);
      this.persistMedia(msg, n);
      messages.push(n);
      if (!chats.has(n.chatExternalId)) {
        const group = Boolean(isJidGroup(n.chatExternalId));
        chats.set(n.chatExternalId, {
          externalId: n.chatExternalId,
          title: group ? (this.groupNames.get(n.chatExternalId) ?? 'WhatsApp group') : this.nameFor(n.chatExternalId),
          type: group ? 'group' : 'private',
          hasAvatar: true,
        });
      }
    }
    this.ctx.emit('historySync', [...chats.values()], messages);
  }

  private async onUpsert({ messages, type }: BaileysEventMap['messages.upsert']): Promise<void> {
    for (const msg of messages) {
      try {
        await this.onIncoming(msg, type === 'notify');
      } catch (err) {
        this.ctx.logger.warn('Failed to process WhatsApp message', err);
      }
    }
  }

  private async onIncoming(msg: WAMessage, live: boolean): Promise<void> {
    if (ignoredJid(msg.key.remoteJid)) return;
    const content = normalizeMessageContent(msg.message);
    const protocol = content?.protocolMessage;
    if (protocol?.key?.id) {
      const chatJid = this.canonical(msg.key.remoteJid, msg.key.remoteJidAlt);
      if (protocol.type === proto.Message.ProtocolMessage.Type.REVOKE) {
        this.ctx.emit('messagesDeleted', chatJid, [protocol.key.id]);
      } else if (protocol.type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT && protocol.editedMessage) {
        const original = this.cache.get(protocol.key.id);
        const edited = this.normalize({
          ...(original ?? msg),
          key: original?.key ?? { ...msg.key, id: protocol.key.id },
          message: protocol.editedMessage,
        });
        if (edited) this.ctx.emit('messageEdited', { ...edited, editedAt: Date.now() });
      }
      return;
    }

    const normalized = this.normalize(msg);
    if (!normalized) return;
    this.remember(msg);
    this.persistMedia(msg, normalized);
    const chat = await this.chatInfo(normalized.chatExternalId);
    if (!live) {
      this.ctx.emit('historySync', [chat], [normalized]);
      return;
    }
    if (!normalized.outgoing) {
      const keys = this.unread.get(normalized.chatExternalId) ?? [];
      keys.push(msg.key);
      this.unread.set(normalized.chatExternalId, keys.slice(-100));
    }
    this.ctx.emit('message', normalized, chat);
  }

  // -------------------------------------------------------------------------
  // Connector API
  // -------------------------------------------------------------------------

  async listChats(): Promise<NormalizedChat[]> {
    // WhatsApp pushes chats through history sync and live events; the database is the source of truth.
    return [];
  }

  async getMessages(): Promise<NormalizedMessage[]> {
    return [];
  }

  private findMessage(chatExternalId: string, id: string): WAMessage | undefined {
    const cached = this.cache.get(id);
    if (cached) return cached;
    const raw = this.ctx.storage.get([`msg:${chatExternalId}:${id}`])[`msg:${chatExternalId}:${id}`];
    return raw ? deserialize<WAMessage>(raw) : undefined;
  }

  async sendMessage(chatExternalId: string, input: SendMessageInput): Promise<NormalizedMessage> {
    const quoted = input.replyToExternalId ? this.findMessage(chatExternalId, input.replyToExternalId) : undefined;
    const sent = await this.sock.sendMessage(chatExternalId, { text: input.text }, quoted ? { quoted } : undefined);
    if (!sent) throw new Error('WhatsApp did not confirm the message.');
    this.remember(sent);
    const normalized = this.normalize(sent);
    if (!normalized) throw new Error('Sent message could not be read back.');
    return { ...normalized, chatExternalId };
  }

  async markRead(chatExternalId: string): Promise<void> {
    const keys = this.unread.get(chatExternalId);
    if (!keys?.length) return;
    this.unread.delete(chatExternalId);
    await this.sock.readMessages(keys);
  }

  async listContacts(): Promise<NormalizedContact[]> {
    const out: NormalizedContact[] = [];
    for (const [jid, name] of this.names) {
      if (!jid.endsWith('@s.whatsapp.net') || jid === this.me) continue;
      out.push({ externalId: jid, name, phone: phoneOf(jid), hasAvatar: true });
    }
    return out;
  }

  async openDirectChat(contactExternalId: string): Promise<NormalizedChat> {
    return this.chatInfo(contactExternalId);
  }

  async downloadMedia(chatExternalId: string, messageExternalId: string): Promise<MediaFile | null> {
    const msg = this.findMessage(chatExternalId, messageExternalId);
    if (!msg) return null;
    const sock = this.sock;
    const data = await downloadMediaMessage(msg, 'buffer', {}, {
      logger: baileysLogger(this.ctx.logger)!,
      reuploadRequest: sock.updateMediaMessage,
    });
    const content = normalizeMessageContent(msg.message);
    const mediaContent =
      content?.imageMessage ?? content?.videoMessage ?? content?.audioMessage ?? content?.documentMessage ?? content?.stickerMessage ?? content?.ptvMessage;
    return {
      data,
      mime: mediaContent?.mimetype?.split(';')[0] ?? 'application/octet-stream',
      name: content?.documentMessage?.fileName ?? undefined,
    };
  }

  async getChatAvatar(chatExternalId: string): Promise<MediaFile | null> {
    const url = await this.sock.profilePictureUrl(chatExternalId, 'preview').catch(() => undefined);
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    return { data: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'image/jpeg' };
  }

  async getContactAvatar(contactExternalId: string): Promise<MediaFile | null> {
    return this.getChatAvatar(contactExternalId);
  }

  async getOwnAvatar(): Promise<MediaFile | null> {
    const user = this.sock.user;
    if (!user) return null;
    const url = await this.sock.profilePictureUrl(jidNormalizedUser(user.id), 'preview').catch(() => undefined);
    return fetchPicture(url);
  }
}

class WhatsAppLoginFlow implements LoginFlow {
  private session: WaSession | null = null;
  private done = false;

  constructor(private readonly ctx: LoginFlowContext) {}

  start(): Promise<LoginResult> {
    const backend = new KeyBackend();
    const creds = initAuthCreds();
    const session = new WaSession({ creds, backend, logger: this.ctx.logger, reconnect: 'restartOnly' });
    this.session = session;
    const buffer: WaHandoff['buffer'] = [];

    return new Promise<LoginResult>((resolve) => {
      let first = true;
      const deliver = (result: LoginResult) => {
        if (first) {
          first = false;
          clearTimeout(timer);
          resolve(result);
        } else {
          this.ctx.update(result);
        }
      };
      const timer = setTimeout(
        () => deliver({ step: { kind: 'failed', error: 'WhatsApp did not respond. Check the server internet connection and try again.' } }),
        30_000,
      );

      session.sink = {
        qr: (qr) => {
          void QRCode.toDataURL(qr, { margin: 1, width: 320 }).then((qrDataUrl) =>
            deliver({
              step: {
                kind: 'qr',
                title: 'Scan with WhatsApp',
                description: 'On your phone open WhatsApp → Settings → Linked devices → Link a device, then scan this code.',
                qrDataUrl,
              },
            }),
          );
        },
        open: () => {
          const user = session.sock?.user;
          if (!user?.id || this.done) return;
          this.done = true;
          const jid = jidNormalizedUser(user.id);
          deliver({
            complete: {
              credentials: { creds: serialize(session.creds), keys: backend.snapshot() },
              profile: { externalId: jid, name: user.name || user.verifiedName || phoneOf(jid), username: null },
              handoff: { session, buffer } satisfies WaHandoff,
            },
          });
        },
        reconnecting: () => undefined,
        loggedOut: () => deliver({ step: { kind: 'failed', error: 'WhatsApp rejected the link. Try again.' } }),
        fatal: (message) => deliver({ step: { kind: 'failed', error: message } }),
        // Anything that arrives between linking and the connector taking over is kept for replay.
        event: (name, payload) => {
          if (this.done) buffer.push([name, payload]);
        },
      };
      void session.open();
    });
  }

  async submit(): Promise<LoginResult> {
    throw new UserFacingError('Scan the QR code with WhatsApp on your phone to continue.');
  }

  async cancel(): Promise<void> {
    if (!this.done) this.session?.close();
    this.session = null;
  }
}

export function whatsappDriver(): PlatformDriver {
  return {
    info: {
      id: 'whatsapp',
      name: 'WhatsApp',
      color: '#25D366',
      description: 'Link as a device by scanning a QR code, like WhatsApp Web.',
      multiAccount: true,
    },
    availability: () => ({ available: true }),
    createLoginFlow: (ctx) => new WhatsAppLoginFlow(ctx),
    createConnector: (ctx) => new WhatsAppConnector(ctx),
  };
}
