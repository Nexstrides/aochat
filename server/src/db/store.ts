import {
  DEFAULT_SETTINGS,
  defaultAccountIcon,
  messagePreview,
  type AccountDTO,
  type AccountIcon,
  type AccountKind,
  type AccountStatus,
  type ChatDTO,
  type ChatType,
  type ContactDTO,
  type MediaDTO,
  type MessageDTO,
  type MessageStatus,
  type Platform,
  type ReplyRefDTO,
  type UserSettings,
} from '@aochat/shared';
import type { NormalizedChat, NormalizedContact, NormalizedMessage } from '../connectors/types.js';
import type { SecretBox } from '../crypto.js';
import { newId } from '../crypto.js';
import type { DB } from './index.js';

export interface AccountRow {
  id: string;
  user_id: string;
  platform: Platform;
  kind: AccountKind;
  external_id: string;
  profile_name: string;
  username: string | null;
  display_name: string | null;
  color: string | null;
  icon: string | null;
  web_url: string | null;
  enabled: number;
  credentials: string;
  status: AccountStatus;
  status_message: string | null;
  /** Place in the sidebar: lowest first. */
  position: number;
  created_at: number;
  updated_at: number;
}

interface ChatRow {
  id: string;
  account_id: string;
  external_id: string;
  title: string;
  type: ChatType;
  unread_count: number;
  last_message_at: number | null;
  last_message_preview: string | null;
  last_message_sender: string | null;
  pinned: number;
  muted: number;
  archived: number;
  has_avatar: number;
  can_send: number;
  updated_at: number;
  platform: Platform;
}

interface MessageRow {
  id: string;
  chat_id: string;
  external_id: string;
  sender_id: string | null;
  sender_name: string | null;
  text: string;
  outgoing: number;
  timestamp: number;
  edited_at: number | null;
  status: MessageStatus;
  kind: 'text' | 'service';
  media: string | null;
  reply_to: string | null;
}

interface ContactRow {
  id: string;
  account_id: string;
  external_id: string;
  name: string;
  username: string | null;
  phone: string | null;
  notes: string;
  tags: string;
  favorite: number;
  has_avatar: number;
  updated_at: number;
  platform: Platform;
}

export interface ChatQuery {
  accountId?: string;
  q?: string;
  filter?: 'all' | 'unread' | 'archived';
  limit?: number;
}

export interface ContactQuery {
  accountId?: string;
  platform?: Platform;
  q?: string;
  tag?: string;
  favorite?: boolean;
}

const CHAT_SELECT = `SELECT c.*, a.platform FROM chats c JOIN accounts a ON a.id = c.account_id`;
const CONTACT_SELECT = `SELECT ct.*, a.platform FROM contacts ct JOIN accounts a ON a.id = ct.account_id`;

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export class Store {
  constructor(
    readonly db: DB,
    private readonly box: SecretBox,
    /** Settings for users who have not saved their own yet. */
    private readonly defaults: UserSettings = DEFAULT_SETTINGS,
  ) {}

  // -------------------------------------------------------------------------
  // Accounts
  // -------------------------------------------------------------------------

  private accountToDTO(row: AccountRow): AccountDTO {
    const unread = this.db
      .prepare(
        `SELECT COALESCE(SUM(unread_count), 0) AS n FROM chats
         WHERE account_id = ? AND muted = 0 AND archived = 0`,
      )
      .get(row.id) as { n: number };
    return {
      id: row.id,
      platform: row.platform,
      kind: row.kind,
      webUrl: row.web_url,
      displayName: row.display_name || row.profile_name,
      profileName: row.profile_name,
      username: row.username,
      externalId: row.external_id,
      status: row.status,
      statusMessage: row.status_message,
      color: row.color,
      // Nothing stored: the user never chose an icon, so the account's own picture, where there can be one.
      icon: parseJson<AccountIcon>(row.icon) ?? defaultAccountIcon({ kind: row.kind, platform: row.platform }),
      enabled: row.enabled === 1,
      unreadCount: unread.n,
      createdAt: row.created_at,
    };
  }

  listAccounts(userId: string): AccountDTO[] {
    const rows = this.db
      .prepare(`SELECT * FROM accounts WHERE user_id = ? ORDER BY position ASC, created_at ASC, id ASC`)
      .all(userId) as AccountRow[];
    return rows.map((r) => this.accountToDTO(r));
  }

  listEnabledAccountRows(): AccountRow[] {
    return this.db.prepare(`SELECT * FROM accounts WHERE enabled = 1`).all() as AccountRow[];
  }

  getAccountRow(id: string): AccountRow | undefined {
    return this.db.prepare(`SELECT * FROM accounts WHERE id = ?`).get(id) as AccountRow | undefined;
  }

  getAccountRowForUser(userId: string, id: string): AccountRow | undefined {
    return this.db.prepare(`SELECT * FROM accounts WHERE id = ? AND user_id = ?`).get(id, userId) as
      | AccountRow
      | undefined;
  }

  getAccountDTO(id: string): AccountDTO | undefined {
    const row = this.getAccountRow(id);
    return row ? this.accountToDTO(row) : undefined;
  }

  findAccount(userId: string, platform: Platform, externalId: string): AccountRow | undefined {
    return this.db
      .prepare(`SELECT * FROM accounts WHERE user_id = ? AND platform = ? AND external_id = ?`)
      .get(userId, platform, externalId) as AccountRow | undefined;
  }

  insertAccount(input: {
    userId: string;
    platform: Platform;
    kind?: AccountKind;
    webUrl?: string | null;
    externalId: string;
    profileName: string;
    username?: string | null;
    credentials: Record<string, unknown>;
  }): AccountRow {
    const now = Date.now();
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO accounts (id, user_id, platform, kind, web_url, external_id, profile_name, username, credentials,
           status, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'connecting',
           (SELECT COALESCE(MAX(position), -1) + 1 FROM accounts WHERE user_id = ?), ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.platform,
        input.kind ?? 'api',
        input.webUrl ?? null,
        input.externalId,
        input.profileName,
        input.username ?? null,
        this.box.encrypt(input.credentials),
        input.userId,
        now,
        now,
      );
    return this.getAccountRow(id)!;
  }

  /**
   * Put a user's accounts in the given order. Ids that are not theirs are left out; their
   * accounts missing from the list keep their order and come after the others.
   * Answers with the ids in their new order.
   */
  reorderAccounts(userId: string, ids: readonly string[]): string[] {
    const current = (this.db.prepare(`SELECT id FROM accounts WHERE user_id = ? ORDER BY position ASC, created_at ASC, id ASC`).all(userId) as Array<{ id: string }>).map((r) => r.id);
    const owned = new Set(current);
    const first = [...new Set(ids)].filter((id) => owned.has(id));
    const named = new Set(first);
    const order = [...first, ...current.filter((id) => !named.has(id))];
    const update = this.db.prepare(`UPDATE accounts SET position = ? WHERE id = ? AND user_id = ?`);
    this.db.transaction(() => order.forEach((id, i) => update.run(i, id, userId)))();
    return order;
  }

  decryptCredentials(row: AccountRow): Record<string, unknown> {
    return this.box.decrypt<Record<string, unknown>>(row.credentials);
  }

  updateAccountCredentials(id: string, credentials: Record<string, unknown>): void {
    this.db
      .prepare(`UPDATE accounts SET credentials = ?, updated_at = ? WHERE id = ?`)
      .run(this.box.encrypt(credentials), Date.now(), id);
  }

  updateAccountProfile(id: string, profile: { name: string; username?: string | null }): void {
    this.db
      .prepare(`UPDATE accounts SET profile_name = ?, username = ?, updated_at = ? WHERE id = ?`)
      .run(profile.name, profile.username ?? null, Date.now(), id);
  }

  updateAccountStatus(id: string, status: AccountStatus, message: string | null = null): void {
    this.db
      .prepare(`UPDATE accounts SET status = ?, status_message = ?, updated_at = ? WHERE id = ?`)
      .run(status, message, Date.now(), id);
  }

  updateAccountPrefs(
    id: string,
    prefs: { displayName?: string | null; color?: string | null; icon?: AccountIcon; enabled?: boolean },
  ): void {
    const sets: string[] = [];
    const args: unknown[] = [];
    if (prefs.displayName !== undefined) {
      sets.push('display_name = ?');
      args.push(prefs.displayName?.trim() || null);
    }
    if (prefs.color !== undefined) {
      sets.push('color = ?');
      args.push(prefs.color);
    }
    if (prefs.icon !== undefined) {
      sets.push('icon = ?');
      // Every choice is kept, the logo too, so it is never taken for "not chosen yet".
      args.push(JSON.stringify(prefs.icon));
    }
    if (prefs.enabled !== undefined) {
      sets.push('enabled = ?');
      args.push(prefs.enabled ? 1 : 0);
    }
    if (!sets.length) return;
    sets.push('updated_at = ?');
    args.push(Date.now(), id);
    this.db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`).run(...args);
  }

  deleteAccount(id: string): void {
    this.db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id);
  }

  // -------------------------------------------------------------------------
  // Chats
  // -------------------------------------------------------------------------

  private chatToDTO(row: ChatRow): ChatDTO {
    return {
      id: row.id,
      accountId: row.account_id,
      platform: row.platform,
      externalId: row.external_id,
      title: row.title,
      type: row.type,
      unreadCount: row.unread_count,
      lastMessageAt: row.last_message_at,
      lastMessagePreview: row.last_message_preview,
      lastMessageSender: row.last_message_sender,
      pinned: row.pinned === 1,
      muted: row.muted === 1,
      archived: row.archived === 1,
      hasAvatar: row.has_avatar === 1,
      canSend: row.can_send === 1,
    };
  }

  getChat(id: string): ChatDTO | undefined {
    const row = this.db.prepare(`${CHAT_SELECT} WHERE c.id = ?`).get(id) as ChatRow | undefined;
    return row ? this.chatToDTO(row) : undefined;
  }

  getChatForUser(userId: string, id: string): ChatDTO | undefined {
    const row = this.db.prepare(`${CHAT_SELECT} WHERE c.id = ? AND a.user_id = ?`).get(id, userId) as
      | ChatRow
      | undefined;
    return row ? this.chatToDTO(row) : undefined;
  }

  getChatByExternal(accountId: string, externalId: string): ChatDTO | undefined {
    const row = this.db
      .prepare(`${CHAT_SELECT} WHERE c.account_id = ? AND c.external_id = ?`)
      .get(accountId, externalId) as ChatRow | undefined;
    return row ? this.chatToDTO(row) : undefined;
  }

  listChats(userId: string, query: ChatQuery = {}): ChatDTO[] {
    const where = ['a.user_id = ?', 'a.enabled = 1'];
    const args: unknown[] = [userId];
    if (query.accountId) {
      where.push('c.account_id = ?');
      args.push(query.accountId);
    }
    if (query.filter === 'archived') where.push('c.archived = 1');
    else where.push('c.archived = 0');
    if (query.filter === 'unread') where.push('c.unread_count > 0');
    if (query.q?.trim()) {
      where.push(`c.title LIKE ? ESCAPE '\\'`);
      args.push(`%${escapeLike(query.q.trim())}%`);
    }
    args.push(query.limit ?? 500);
    const rows = this.db
      .prepare(
        `${CHAT_SELECT} WHERE ${where.join(' AND ')}
         ORDER BY c.pinned DESC, COALESCE(c.last_message_at, 0) DESC LIMIT ?`,
      )
      .all(...args) as ChatRow[];
    return rows.map((r) => this.chatToDTO(r));
  }

  /**
   * Insert or refresh a chat from platform data. Workspace-level flags
   * (pinned, muted, archived) are only taken from the platform when the
   * chat is first seen; afterwards the user controls them here.
   */
  upsertChat(accountId: string, chat: NormalizedChat): ChatDTO {
    const now = Date.now();
    const last = chat.lastMessage ?? null;
    const existing = this.db
      .prepare(`SELECT id, last_message_at FROM chats WHERE account_id = ? AND external_id = ?`)
      .get(accountId, chat.externalId) as { id: string; last_message_at: number | null } | undefined;

    if (!existing) {
      const id = newId();
      this.db
        .prepare(
          `INSERT INTO chats (id, account_id, external_id, title, type, unread_count, last_message_at,
             last_message_preview, last_message_sender, pinned, muted, archived, has_avatar, can_send, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          accountId,
          chat.externalId,
          chat.title,
          chat.type,
          chat.unreadCount ?? 0,
          last?.timestamp ?? null,
          last ? messagePreview({ text: last.text, media: last.media ?? null }) : null,
          last ? (last.outgoing ? 'You' : last.senderName) : null,
          chat.pinned ? 1 : 0,
          chat.muted ? 1 : 0,
          chat.archived ? 1 : 0,
          chat.hasAvatar ? 1 : 0,
          chat.canSend === false ? 0 : 1,
          now,
        );
      if (last) this.upsertMessage(id, last);
      return this.getChat(id)!;
    }

    const sets = ['title = ?', 'type = ?', 'has_avatar = ?', 'can_send = ?', 'updated_at = ?'];
    const args: unknown[] = [chat.title, chat.type, chat.hasAvatar ? 1 : 0, chat.canSend === false ? 0 : 1, now];
    if (chat.unreadCount !== undefined) {
      sets.push('unread_count = ?');
      args.push(chat.unreadCount);
    }
    if (last && (existing.last_message_at === null || last.timestamp >= existing.last_message_at)) {
      sets.push('last_message_at = ?', 'last_message_preview = ?', 'last_message_sender = ?');
      args.push(
        last.timestamp,
        messagePreview({ text: last.text, media: last.media ?? null }),
        last.outgoing ? 'You' : last.senderName,
      );
    }
    args.push(existing.id);
    this.db.prepare(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    if (last) this.upsertMessage(existing.id, last);
    return this.getChat(existing.id)!;
  }

  setChatFlags(id: string, flags: { pinned?: boolean; muted?: boolean; archived?: boolean }): void {
    const sets: string[] = [];
    const args: unknown[] = [];
    for (const key of ['pinned', 'muted', 'archived'] as const) {
      if (flags[key] !== undefined) {
        sets.push(`${key} = ?`);
        args.push(flags[key] ? 1 : 0);
      }
    }
    if (!sets.length) return;
    args.push(id);
    this.db.prepare(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`).run(...args);
  }

  setChatUnread(id: string, count: number): void {
    this.db.prepare(`UPDATE chats SET unread_count = ? WHERE id = ?`).run(Math.max(0, count), id);
  }

  /** Clear every unread chat of an account. Returns the ids that changed. */
  clearAccountUnread(accountId: string): string[] {
    const rows = this.db
      .prepare(`UPDATE chats SET unread_count = 0 WHERE account_id = ? AND unread_count > 0 RETURNING id`)
      .all(accountId) as { id: string }[];
    return rows.map((r) => r.id);
  }

  incrementChatUnread(id: string): void {
    this.db.prepare(`UPDATE chats SET unread_count = unread_count + 1 WHERE id = ?`).run(id);
  }

  /** Point the chat list preview at this message if it is the newest one. */
  touchChatWithMessage(chatId: string, message: MessageDTO): void {
    this.db
      .prepare(
        `UPDATE chats SET last_message_at = ?, last_message_preview = ?, last_message_sender = ?, updated_at = ?
         WHERE id = ? AND (last_message_at IS NULL OR last_message_at <= ?)`,
      )
      .run(
        message.timestamp,
        messagePreview(message),
        message.outgoing ? 'You' : message.senderName,
        Date.now(),
        chatId,
        message.timestamp,
      );
  }

  /** Recalculate the preview from the newest stored message, for example after a delete. */
  refreshChatPreview(chatId: string): void {
    const latest = this.db
      .prepare(`SELECT * FROM messages WHERE chat_id = ? ORDER BY timestamp DESC LIMIT 1`)
      .get(chatId) as MessageRow | undefined;
    if (!latest) return;
    const dto = this.messageToDTO(latest);
    this.db
      .prepare(
        `UPDATE chats SET last_message_at = ?, last_message_preview = ?, last_message_sender = ? WHERE id = ?`,
      )
      .run(dto.timestamp, messagePreview(dto), dto.outgoing ? 'You' : dto.senderName, chatId);
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  private messageToDTO(row: MessageRow): MessageDTO {
    return {
      id: row.id,
      chatId: row.chat_id,
      externalId: row.external_id,
      senderId: row.sender_id,
      senderName: row.sender_name,
      text: row.text,
      outgoing: row.outgoing === 1,
      timestamp: row.timestamp,
      editedAt: row.edited_at,
      status: row.status,
      kind: row.kind,
      media: parseJson<MediaDTO>(row.media),
      replyTo: parseJson<ReplyRefDTO>(row.reply_to),
    };
  }

  upsertMessage(chatId: string, m: NormalizedMessage): MessageDTO {
    let replyTo = m.replyTo ?? null;
    if (replyTo && !replyTo.text) {
      const quoted = this.getMessageByExternal(chatId, replyTo.externalId);
      if (quoted) {
        replyTo = {
          externalId: replyTo.externalId,
          senderName: quoted.outgoing ? 'You' : quoted.senderName,
          text: messagePreview(quoted).slice(0, 200),
        };
      }
    }
    const row = this.db
      .prepare(
        `INSERT INTO messages (id, chat_id, external_id, sender_id, sender_name, text, outgoing, timestamp,
           edited_at, status, kind, media, reply_to)
         VALUES (@id, @chatId, @externalId, @senderId, @senderName, @text, @outgoing, @timestamp,
           @editedAt, @status, @kind, @media, @replyTo)
         ON CONFLICT (chat_id, external_id) DO UPDATE SET
           sender_id = excluded.sender_id,
           sender_name = COALESCE(excluded.sender_name, messages.sender_name),
           text = excluded.text,
           edited_at = excluded.edited_at,
           kind = excluded.kind,
           media = excluded.media,
           reply_to = COALESCE(excluded.reply_to, messages.reply_to),
           status = CASE WHEN messages.status = 'read' THEN 'read' ELSE excluded.status END
         RETURNING *`,
      )
      .get({
        id: newId(),
        chatId,
        externalId: m.externalId,
        senderId: m.senderId,
        senderName: m.senderName,
        text: m.text ?? '',
        outgoing: m.outgoing ? 1 : 0,
        timestamp: m.timestamp,
        editedAt: m.editedAt ?? null,
        status: m.status ?? 'sent',
        kind: m.kind ?? 'text',
        media: m.media ? JSON.stringify(m.media) : null,
        replyTo: replyTo ? JSON.stringify(replyTo) : null,
      }) as MessageRow;
    return this.messageToDTO(row);
  }

  getMessage(id: string): MessageDTO | undefined {
    const row = this.db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as MessageRow | undefined;
    return row ? this.messageToDTO(row) : undefined;
  }

  getMessageByExternal(chatId: string, externalId: string): MessageDTO | undefined {
    const row = this.db
      .prepare(`SELECT * FROM messages WHERE chat_id = ? AND external_id = ?`)
      .get(chatId, externalId) as MessageRow | undefined;
    return row ? this.messageToDTO(row) : undefined;
  }

  /** Messages in ascending time order, optionally older than a given message. */
  listMessages(chatId: string, opts: { before?: MessageDTO; limit: number }): MessageDTO[] {
    // Platform timestamps can tie (Telegram has one-second precision), so ties
    // are broken by the platform id compared as a natural number.
    const order = `ORDER BY timestamp DESC, length(external_id) DESC, external_id DESC`;
    const rows = opts.before
      ? (this.db
          .prepare(
            `SELECT * FROM messages WHERE chat_id = @chatId AND (
               timestamp < @ts OR (timestamp = @ts AND (
                 length(external_id) < @len OR (length(external_id) = @len AND external_id < @ext))))
             ${order} LIMIT @limit`,
          )
          .all({
            chatId,
            ts: opts.before.timestamp,
            len: opts.before.externalId.length,
            ext: opts.before.externalId,
            limit: opts.limit,
          }) as MessageRow[])
      : (this.db
          .prepare(`SELECT * FROM messages WHERE chat_id = ? ${order} LIMIT ?`)
          .all(chatId, opts.limit) as MessageRow[]);
    return rows.reverse().map((r) => this.messageToDTO(r));
  }

  deleteMessagesByExternal(chatId: string, externalIds: string[]): string[] {
    const removed: string[] = [];
    const stmt = this.db.prepare(`DELETE FROM messages WHERE chat_id = ? AND external_id = ? RETURNING id`);
    this.db.transaction(() => {
      for (const ext of externalIds) {
        const row = stmt.get(chatId, ext) as { id: string } | undefined;
        if (row) removed.push(row.id);
      }
    })();
    return removed;
  }

  /** Find which chats of an account contain the given message ids (platforms that omit the chat on delete). */
  findChatsWithMessages(accountId: string, externalIds: string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const stmt = this.db.prepare(
      `SELECT m.chat_id FROM messages m JOIN chats c ON c.id = m.chat_id
       WHERE c.account_id = ? AND m.external_id = ?`,
    );
    for (const ext of externalIds) {
      for (const row of stmt.all(accountId, ext) as { chat_id: string }[]) {
        const list = out.get(row.chat_id) ?? [];
        list.push(ext);
        out.set(row.chat_id, list);
      }
    }
    return out;
  }

  /** Mark outgoing messages as read up to a given message. Returns the updated messages. */
  markOutgoingRead(chatId: string, upToExternalId: string): MessageDTO[] {
    const target = this.getMessageByExternal(chatId, upToExternalId);
    const ts = target?.timestamp ?? Date.now();
    const rows = this.db
      .prepare(
        `UPDATE messages SET status = 'read'
         WHERE chat_id = ? AND outgoing = 1 AND status = 'sent' AND timestamp <= ?
         RETURNING *`,
      )
      .all(chatId, ts) as MessageRow[];
    return rows.map((r) => this.messageToDTO(r));
  }

  // -------------------------------------------------------------------------
  // Contacts
  // -------------------------------------------------------------------------

  private contactToDTO(row: ContactRow): ContactDTO {
    return {
      id: row.id,
      accountId: row.account_id,
      platform: row.platform,
      externalId: row.external_id,
      name: row.name,
      username: row.username,
      phone: row.phone,
      notes: row.notes,
      tags: parseJson<string[]>(row.tags) ?? [],
      favorite: row.favorite === 1,
      hasAvatar: row.has_avatar === 1,
      updatedAt: row.updated_at,
    };
  }

  upsertContacts(accountId: string, contacts: NormalizedContact[]): number {
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT INTO contacts (id, account_id, external_id, name, username, phone, has_avatar, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, external_id) DO UPDATE SET
         name = excluded.name, username = excluded.username, phone = excluded.phone,
         has_avatar = excluded.has_avatar, updated_at = excluded.updated_at`,
    );
    this.db.transaction(() => {
      for (const c of contacts) {
        stmt.run(
          newId(),
          accountId,
          c.externalId,
          c.name,
          c.username ?? null,
          c.phone ?? null,
          c.hasAvatar ? 1 : 0,
          now,
        );
      }
    })();
    return contacts.length;
  }

  listContacts(userId: string, query: ContactQuery = {}): ContactDTO[] {
    const where = ['a.user_id = ?'];
    const args: unknown[] = [userId];
    if (query.accountId) {
      where.push('ct.account_id = ?');
      args.push(query.accountId);
    }
    if (query.platform) {
      where.push('a.platform = ?');
      args.push(query.platform);
    }
    if (query.favorite) where.push('ct.favorite = 1');
    if (query.q?.trim()) {
      const like = `%${escapeLike(query.q.trim())}%`;
      where.push(
        `(ct.name LIKE ? ESCAPE '\\' OR ct.username LIKE ? ESCAPE '\\' OR ct.phone LIKE ? ESCAPE '\\' OR ct.notes LIKE ? ESCAPE '\\')`,
      );
      args.push(like, like, like, like);
    }
    let rows = this.db
      .prepare(`${CONTACT_SELECT} WHERE ${where.join(' AND ')} ORDER BY ct.favorite DESC, ct.name COLLATE NOCASE ASC`)
      .all(...args) as ContactRow[];
    if (query.tag) {
      const tag = query.tag.toLowerCase();
      rows = rows.filter((r) => (parseJson<string[]>(r.tags) ?? []).some((t) => t.toLowerCase() === tag));
    }
    return rows.map((r) => this.contactToDTO(r));
  }

  getContactForUser(userId: string, id: string): ContactDTO | undefined {
    const row = this.db.prepare(`${CONTACT_SELECT} WHERE ct.id = ? AND a.user_id = ?`).get(id, userId) as
      | ContactRow
      | undefined;
    return row ? this.contactToDTO(row) : undefined;
  }

  updateContact(id: string, patch: { notes?: string; tags?: string[]; favorite?: boolean }): void {
    const sets: string[] = [];
    const args: unknown[] = [];
    if (patch.notes !== undefined) {
      sets.push('notes = ?');
      args.push(patch.notes);
    }
    if (patch.tags !== undefined) {
      const clean = [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))];
      sets.push('tags = ?');
      args.push(JSON.stringify(clean));
    }
    if (patch.favorite !== undefined) {
      sets.push('favorite = ?');
      args.push(patch.favorite ? 1 : 0);
    }
    if (!sets.length) return;
    args.push(id);
    this.db.prepare(`UPDATE contacts SET ${sets.join(', ')} WHERE id = ?`).run(...args);
  }

  listContactTags(userId: string): string[] {
    const rows = this.db
      .prepare(`SELECT ct.tags FROM contacts ct JOIN accounts a ON a.id = ct.account_id WHERE a.user_id = ?`)
      .all(userId) as { tags: string }[];
    const set = new Set<string>();
    for (const r of rows) for (const t of parseJson<string[]>(r.tags) ?? []) set.add(t);
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  // -------------------------------------------------------------------------
  // Connector key/value storage (values encrypted at rest)
  // -------------------------------------------------------------------------

  kvGet(accountId: string, keys: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    if (!keys.length) return out;
    const stmt = this.db.prepare(`SELECT value FROM account_kv WHERE account_id = ? AND key = ?`);
    for (const key of keys) {
      const row = stmt.get(accountId, key) as { value: string } | undefined;
      if (row) out[key] = this.box.decrypt<string>(row.value);
    }
    return out;
  }

  kvSet(accountId: string, entries: Record<string, string | null>): void {
    const put = this.db.prepare(
      `INSERT INTO account_kv (account_id, key, value) VALUES (?, ?, ?)
       ON CONFLICT (account_id, key) DO UPDATE SET value = excluded.value`,
    );
    const del = this.db.prepare(`DELETE FROM account_kv WHERE account_id = ? AND key = ?`);
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(entries)) {
        if (value === null) del.run(accountId, key);
        else put.run(accountId, key, this.box.encrypt(value));
      }
    })();
  }

  kvKeys(accountId: string, prefix: string): string[] {
    const rows = this.db
      .prepare(`SELECT key FROM account_kv WHERE account_id = ? AND key LIKE ? ESCAPE '\\'`)
      .all(accountId, `${escapeLike(prefix)}%`) as { key: string }[];
    return rows.map((r) => r.key);
  }

  kvClear(accountId: string): void {
    this.db.prepare(`DELETE FROM account_kv WHERE account_id = ?`).run(accountId);
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  getSettings(userId: string): UserSettings {
    const row = this.db.prepare(`SELECT data FROM settings WHERE user_id = ?`).get(userId) as
      | { data: string }
      | undefined;
    const stored = parseJson<Partial<UserSettings>>(row?.data ?? null) ?? {};
    return {
      ...this.defaults,
      ...stored,
      notifications: { ...this.defaults.notifications, ...(stored.notifications ?? {}) },
    };
  }

  saveSettings(userId: string, settings: UserSettings): UserSettings {
    this.db
      .prepare(
        `INSERT INTO settings (user_id, data) VALUES (?, ?)
         ON CONFLICT (user_id) DO UPDATE SET data = excluded.data`,
      )
      .run(userId, JSON.stringify(settings));
    return this.getSettings(userId);
  }
}
