import type { ChatType, MediaDTO } from '@aochat/shared';
import { LogLevel, SocketModeClient } from '@slack/socket-mode';
import { WebClient } from '@slack/web-api';
import {
  AuthRequiredError,
  UserFacingError,
  type Connector,
  type ConnectorContext,
  type FetchMessagesOptions,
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
import { mentionedUsers, mpimTitle, slackToText, tsToMs } from './format.js';

/**
 * Slack as your own user, through a Slack app you install in your
 * workspace: a user token (xoxp-) acts on your behalf and an app-level
 * token (xapp-) receives realtime events over Socket Mode.
 */

const MAX_PROXY_BYTES = 50 * 1024 * 1024;
const PREVIEW_FETCH_LIMIT = 40;
const SERVICE_SUBTYPES = new Set([
  'channel_join',
  'channel_leave',
  'channel_topic',
  'channel_purpose',
  'channel_name',
  'channel_archive',
  'channel_unarchive',
  'group_join',
  'group_leave',
  'group_topic',
  'group_purpose',
  'group_name',
  'pinned_item',
  'unpinned_item',
]);

interface SlackUser {
  name: string;
  username: string | null;
  isBot: boolean;
  image: string | null;
}

interface SlackFile {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
}

interface SlackMessage {
  type?: string;
  subtype?: string;
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  username?: string;
  bot_profile?: { name?: string };
  text?: string;
  files?: SlackFile[];
  edited?: { ts?: string };
}

interface SlackConversation {
  id?: string;
  name?: string;
  is_im?: boolean;
  is_mpim?: boolean;
  is_private?: boolean;
  is_archived?: boolean;
  user?: string;
}

function mediaOf(file: SlackFile | undefined): MediaDTO | null {
  if (!file) return null;
  const mime = file.mimetype ?? 'application/octet-stream';
  const kind = mime.startsWith('image/')
    ? mime === 'image/gif'
      ? 'gif'
      : 'photo'
    : mime.startsWith('video/')
      ? 'video'
      : mime.startsWith('audio/')
        ? 'audio'
        : 'file';
  return {
    kind,
    mime,
    name: file.name ?? file.title ?? null,
    size: file.size ?? null,
    downloadable: Boolean(file.url_private_download ?? file.url_private) && (file.size ?? 0) <= MAX_PROXY_BYTES,
  };
}

function slackError(err: unknown): string | undefined {
  return (err as { data?: { error?: string } })?.data?.error;
}

const AUTH_ERRORS = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive']);

class SlackConnector implements Connector {
  private web: WebClient;
  private socket: SocketModeClient | null = null;
  private selfId = '';
  private teamId = '';
  private readonly users = new Map<string, SlackUser>();
  private readonly channels = new Map<string, SlackConversation>();
  private readonly latestTs = new Map<string, string>();
  private readonly userToken: string;
  private readonly appToken: string;

  constructor(private readonly ctx: ConnectorContext) {
    this.userToken = String(ctx.credentials.userToken ?? '');
    this.appToken = String(ctx.credentials.appToken ?? '');
    this.web = new WebClient(this.userToken, { logLevel: LogLevel.ERROR as never });
  }

  async start(): Promise<void> {
    try {
      const auth = await this.web.auth.test();
      this.selfId = auth.user_id ?? '';
      this.teamId = auth.team_id ?? '';
    } catch (err) {
      if (AUTH_ERRORS.has(slackError(err) ?? '')) throw new AuthRequiredError('Slack rejected the token. Connect the workspace again.');
      throw err;
    }

    const socket = new SocketModeClient({ appToken: this.appToken, logLevel: LogLevel.ERROR });
    this.socket = socket;
    socket.on('message', async ({ event, ack }: { event: SlackMessage & { channel?: string; message?: SlackMessage; deleted_ts?: string; previous_message?: SlackMessage }; ack: () => Promise<void> }) => {
      await ack();
      void this.onMessageEvent(event).catch((err) => this.ctx.logger.warn('Slack event failed', err));
    });
    socket.on('channel_rename', async ({ event, ack }: { event: { channel?: { id?: string; name?: string } }; ack: () => Promise<void> }) => {
      await ack();
      const id = event.channel?.id;
      if (!id) return;
      this.channels.set(id, { ...(this.channels.get(id) ?? {}), id, name: event.channel?.name });
      const chat = await this.chatFor(id).catch(() => null);
      if (chat) this.ctx.emit('chatUpdated', chat);
    });
    socket.on('connected', () => this.ctx.emit('status', 'connected'));
    socket.on('reconnecting', () => this.ctx.emit('status', 'connecting', 'Reconnecting to Slack…'));
    try {
      await socket.start();
    } catch (err) {
      this.socket = null;
      throw new Error(`Could not open the Slack realtime connection: ${slackError(err) ?? (err as Error).message}. Check the app-level token and that Socket Mode is enabled.`);
    }
  }

  async stop(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.removeAllListeners();
      await socket.disconnect().catch(() => undefined);
    }
  }

  async logout(): Promise<void> {
    // The tokens belong to your Slack app installation; they stay valid until you revoke them in Slack.
  }

  async getProfile(): Promise<Profile> {
    const [auth, user] = await Promise.all([this.web.auth.test(), this.user(this.selfId)]);
    return { externalId: `${auth.team_id}:${auth.user_id}`, name: `${user.name} · ${auth.team ?? 'Slack'}`, username: user.username };
  }

  // -------------------------------------------------------------------------
  // Users & conversations
  // -------------------------------------------------------------------------

  private async user(id: string): Promise<SlackUser> {
    const cached = this.users.get(id);
    if (cached) return cached;
    try {
      const res = await this.web.users.info({ user: id });
      const u = res.user;
      const user: SlackUser = {
        name: u?.profile?.display_name || u?.real_name || u?.name || id,
        username: u?.name ?? null,
        isBot: Boolean(u?.is_bot) || id === 'USLACKBOT',
        image: u?.profile?.image_72 ?? null,
      };
      this.users.set(id, user);
      return user;
    } catch {
      return { name: id, username: null, isBot: false, image: null };
    }
  }

  private async ensureUsers(messages: SlackMessage[]): Promise<void> {
    const ids = new Set<string>();
    for (const m of messages) {
      if (m.user) ids.add(m.user);
      for (const id of mentionedUsers(m.text ?? '')) ids.add(id);
    }
    const missing = [...ids].filter((id) => !this.users.has(id));
    for (let i = 0; i < missing.length; i += 10) {
      await Promise.all(missing.slice(i, i + 10).map((id) => this.user(id)));
    }
  }

  private async conversation(id: string): Promise<SlackConversation> {
    const cached = this.channels.get(id);
    if (cached) return cached;
    const res = await this.web.conversations.info({ channel: id });
    const conv = (res.channel ?? { id }) as SlackConversation;
    this.channels.set(id, conv);
    return conv;
  }

  private async chatFor(id: string): Promise<NormalizedChat> {
    return this.toChat(await this.conversation(id));
  }

  private async toChat(conv: SlackConversation): Promise<NormalizedChat> {
    const id = conv.id!;
    if (conv.is_im && conv.user) {
      const user = await this.user(conv.user);
      return {
        externalId: id,
        title: conv.user === this.selfId ? `${user.name} (you)` : user.name,
        type: user.isBot ? 'bot' : 'private',
        hasAvatar: Boolean(user.image),
        canSend: true,
      };
    }
    const type: ChatType = 'group';
    return {
      externalId: id,
      title: conv.is_mpim ? mpimTitle(conv.name ?? 'Group DM') : `#${conv.name ?? id}`,
      type,
      hasAvatar: false,
      canSend: !conv.is_archived,
    };
  }

  private lookup() {
    return {
      user: (id: string) => this.users.get(id)?.name,
      channel: (id: string) => this.channels.get(id)?.name,
    };
  }

  private normalize(m: SlackMessage, channelId: string): NormalizedMessage {
    const ts = m.ts ?? '0';
    const user = m.user ? this.users.get(m.user) : undefined;
    const senderName = user?.name ?? m.username ?? m.bot_profile?.name ?? (m.user || m.bot_id || 'Slack');
    const outgoing = m.user === this.selfId;
    const isService = Boolean(m.subtype && SERVICE_SUBTYPES.has(m.subtype));
    const text = slackToText(m.text ?? '', this.lookup());
    const prev = this.latestTs.get(channelId);
    if (!prev || Number.parseFloat(ts) > Number.parseFloat(prev)) this.latestTs.set(channelId, ts);
    return {
      externalId: ts,
      chatExternalId: channelId,
      senderId: m.user ?? m.bot_id ?? null,
      senderName: outgoing ? null : senderName,
      text,
      kind: isService ? 'service' : 'text',
      outgoing,
      timestamp: tsToMs(ts),
      editedAt: m.edited?.ts ? tsToMs(m.edited.ts) : null,
      media: isService ? null : mediaOf(m.files?.[0]),
      replyTo: m.thread_ts && m.thread_ts !== ts ? { externalId: m.thread_ts } : null,
      status: 'sent',
    };
  }

  async listChats(limit: number): Promise<NormalizedChat[]> {
    const convs: SlackConversation[] = [];
    let cursor: string | undefined;
    do {
      const res = await this.web.users.conversations({
        types: 'im,mpim,public_channel,private_channel',
        exclude_archived: true,
        limit: 200,
        cursor,
      });
      for (const c of (res.channels ?? []) as SlackConversation[]) {
        if (!c.id) continue;
        this.channels.set(c.id, c);
        convs.push(c);
      }
      cursor = res.response_metadata?.next_cursor || undefined;
    } while (cursor && convs.length < limit);

    // Direct messages first; they matter most and Slack gives no activity order.
    convs.sort((a, b) => Number(Boolean(b.is_im || b.is_mpim)) - Number(Boolean(a.is_im || a.is_mpim)));
    const chosen = convs.slice(0, limit);
    const chats: NormalizedChat[] = [];
    for (let i = 0; i < chosen.length; i += 4) {
      const batch = chosen.slice(i, i + 4);
      const results = await Promise.all(
        batch.map(async (conv, j) => {
          const chat = await this.toChat(conv);
          if (i + j < PREVIEW_FETCH_LIMIT) {
            const history = await this.web.conversations.history({ channel: conv.id!, limit: 1 }).catch(() => null);
            const last = history?.messages?.[0] as SlackMessage | undefined;
            if (last) {
              await this.ensureUsers([last]);
              chat.lastMessage = this.normalize(last, conv.id!);
            }
          }
          return chat;
        }),
      );
      chats.push(...results);
    }
    return chats;
  }

  async getMessages(chatExternalId: string, opts: FetchMessagesOptions): Promise<NormalizedMessage[]> {
    const res = await this.web.conversations.history({
      channel: chatExternalId,
      limit: opts.limit,
      latest: opts.beforeExternalId,
      inclusive: false,
    });
    const messages = (res.messages ?? []) as SlackMessage[];
    await this.ensureUsers(messages);
    return messages
      .filter((m) => m.ts)
      .map((m) => this.normalize(m, chatExternalId))
      .reverse();
  }

  async sendMessage(chatExternalId: string, input: SendMessageInput): Promise<NormalizedMessage> {
    try {
      const res = await this.web.chat.postMessage({
        channel: chatExternalId,
        text: input.text,
        thread_ts: input.replyToExternalId,
      });
      const message = { ...(res.message as SlackMessage), ts: res.ts, user: (res.message as SlackMessage)?.user ?? this.selfId };
      return this.normalize(message, chatExternalId);
    } catch (err) {
      const code = slackError(err);
      if (code === 'not_in_channel' || code === 'channel_not_found') throw new UserFacingError('You are not a member of this Slack channel.', 403);
      if (code === 'is_archived') throw new UserFacingError('This Slack channel is archived.', 403);
      if (code === 'missing_scope') throw new UserFacingError('The Slack app is missing the chat:write user scope.', 403);
      throw err;
    }
  }

  async markRead(chatExternalId: string): Promise<void> {
    let ts = this.latestTs.get(chatExternalId);
    if (!ts) {
      const history = await this.web.conversations.history({ channel: chatExternalId, limit: 1 });
      ts = (history.messages?.[0] as SlackMessage | undefined)?.ts;
    }
    if (ts) await this.web.conversations.mark({ channel: chatExternalId, ts });
  }

  async listContacts(): Promise<NormalizedContact[]> {
    const out: NormalizedContact[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await this.web.users.list({ limit: 200, cursor });
      for (const u of res.members ?? []) {
        if (!u.id || u.deleted || u.is_bot || u.id === 'USLACKBOT' || u.id === this.selfId) continue;
        const user: SlackUser = {
          name: u.profile?.display_name || u.real_name || u.name || u.id,
          username: u.name ?? null,
          isBot: false,
          image: u.profile?.image_72 ?? null,
        };
        this.users.set(u.id, user);
        out.push({
          externalId: u.id,
          name: user.name,
          username: user.username,
          phone: u.profile?.phone || null,
          hasAvatar: Boolean(user.image),
        });
      }
      cursor = res.response_metadata?.next_cursor || undefined;
    } while (cursor && ++pages < 25);
    return out;
  }

  async openDirectChat(contactExternalId: string): Promise<NormalizedChat> {
    const res = await this.web.conversations.open({ users: contactExternalId });
    const id = res.channel?.id;
    if (!id) throw new UserFacingError('Slack could not open a direct message with this person.');
    const conv: SlackConversation = { id, is_im: true, user: contactExternalId };
    this.channels.set(id, conv);
    return this.toChat(conv);
  }

  private async fetchImage(url: string | null): Promise<MediaFile | null> {
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    return { data: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'image/png' };
  }

  async getChatAvatar(chatExternalId: string): Promise<MediaFile | null> {
    const conv = await this.conversation(chatExternalId);
    if (!conv.is_im || !conv.user) return null;
    return this.fetchImage((await this.user(conv.user)).image);
  }

  async getContactAvatar(contactExternalId: string): Promise<MediaFile | null> {
    return this.fetchImage((await this.user(contactExternalId)).image);
  }

  async getOwnAvatar(): Promise<MediaFile | null> {
    return this.selfId ? fetchPicture((await this.user(this.selfId)).image) : null;
  }

  async downloadMedia(chatExternalId: string, messageExternalId: string): Promise<MediaFile | null> {
    const res = await this.web.conversations.history({
      channel: chatExternalId,
      latest: messageExternalId,
      inclusive: true,
      limit: 1,
    });
    const message = (res.messages?.[0] as SlackMessage | undefined) ?? null;
    const file = message?.ts === messageExternalId ? message.files?.[0] : undefined;
    const url = file?.url_private_download ?? file?.url_private;
    if (!file || !url || (file.size ?? 0) > MAX_PROXY_BYTES) return null;
    // Private Slack files need the token; the server fetches them so the browser never sees it.
    const download = await fetch(url, { headers: { Authorization: `Bearer ${this.userToken}` } });
    if (!download.ok) return null;
    return {
      data: Buffer.from(await download.arrayBuffer()),
      mime: file.mimetype ?? 'application/octet-stream',
      name: file.name,
    };
  }

  // -------------------------------------------------------------------------
  // Realtime
  // -------------------------------------------------------------------------

  private async onMessageEvent(
    event: SlackMessage & { channel?: string; message?: SlackMessage; deleted_ts?: string; previous_message?: SlackMessage },
  ): Promise<void> {
    const channel = event.channel;
    if (!channel) return;
    if (event.subtype === 'message_deleted' && event.deleted_ts) {
      this.ctx.emit('messagesDeleted', channel, [event.deleted_ts]);
      return;
    }
    if (event.subtype === 'message_changed' && event.message?.ts) {
      if (event.message.subtype === 'tombstone') return;
      await this.ensureUsers([event.message]);
      this.ctx.emit('messageEdited', this.normalize(event.message, channel));
      return;
    }
    if (event.subtype === 'message_replied' || !event.ts) return;
    await this.ensureUsers([event]);
    const chat = await this.chatFor(channel);
    this.ctx.emit('message', this.normalize(event, channel), chat);
  }
}

class SlackLoginFlow implements LoginFlow {
  constructor(private readonly ctx: LoginFlowContext) {}

  private form(error?: string): LoginResult {
    return {
      step: {
        kind: 'form',
        title: 'Connect a Slack workspace',
        description:
          'Create a Slack app from the manifest in docs/slack-app-manifest.json at https://api.slack.com/apps (Create New App → From a manifest), install it to your workspace, then paste the two tokens below. Messages are sent as you.',
        fields: [
          {
            name: 'userToken',
            label: 'User OAuth token',
            type: 'password',
            placeholder: 'xoxp-…',
            required: true,
            help: 'OAuth & Permissions → User OAuth Token.',
          },
          {
            name: 'appToken',
            label: 'App-level token',
            type: 'password',
            placeholder: 'xapp-…',
            required: true,
            help: 'Basic Information → App-Level Tokens, with the connections:write scope. Used for realtime updates.',
          },
        ],
        submitLabel: 'Connect',
        error,
      },
    };
  }

  async start(): Promise<LoginResult> {
    return this.form();
  }

  async submit(values: Record<string, string>): Promise<LoginResult> {
    const userToken = (values.userToken ?? '').trim();
    const appToken = (values.appToken ?? '').trim();
    if (!userToken.startsWith('xoxp-')) return this.form('The user token starts with xoxp-. Bot tokens (xoxb-) cannot read your direct messages.');
    if (!appToken.startsWith('xapp-')) return this.form('The app-level token starts with xapp-.');
    const web = new WebClient(userToken, { logLevel: LogLevel.ERROR as never });
    try {
      const auth = await web.auth.test();
      await new WebClient(appToken, { logLevel: LogLevel.ERROR as never }).apps.connections.open();
      const info = await web.users.info({ user: auth.user_id! });
      const name = info.user?.profile?.display_name || info.user?.real_name || auth.user || 'Slack user';
      return {
        complete: {
          credentials: { userToken, appToken },
          profile: { externalId: `${auth.team_id}:${auth.user_id}`, name: `${name} · ${auth.team ?? 'Slack'}`, username: auth.user ?? null },
        },
      };
    } catch (err) {
      const code = slackError(err);
      this.ctx.logger.warn('Slack login failed', code ?? (err as Error).message);
      if (code && AUTH_ERRORS.has(code)) return this.form('Slack rejected one of the tokens. Copy them again.');
      if (code === 'missing_scope') return this.form('The app is missing scopes. Recreate it from the manifest and reinstall it.');
      return this.form(code ? `Slack error: ${code}` : (err as Error).message);
    }
  }

  async cancel(): Promise<void> {}
}

export function slackDriver(): PlatformDriver {
  return {
    info: {
      id: 'slack',
      name: 'Slack',
      color: '#4A154B',
      description: 'Connect a workspace with your own Slack app and chat as yourself.',
      multiAccount: true,
    },
    availability: () => ({ available: true }),
    createLoginFlow: (ctx) => new SlackLoginFlow(ctx),
    createConnector: (ctx) => new SlackConnector(ctx),
  };
}
