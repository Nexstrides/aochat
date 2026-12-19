import type { MediaDTO } from '@aochat/shared';
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageType,
  Partials,
  PermissionFlagsBits,
  type Channel,
  type Message,
  type PartialMessage,
  type User,
} from 'discord.js';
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

/**
 * Discord through a bot account. Discord does not allow third-party
 * clients to log in as a user, so the workspace connects a bot that you
 * invite to your servers. You see and post in the channels the bot can
 * access, plus direct messages people send to the bot.
 */

const MAX_PROXY_BYTES = 50 * 1024 * 1024;
const PREVIEW_FETCH_LIMIT = 50;
/** View channels, send messages, read history, attach files, add reactions. */
const INVITE_PERMISSIONS = (
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.AddReactions
).toString();

const INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent,
  GatewayIntentBits.DirectMessages,
];

function createClient(): Client {
  return new Client({ intents: INTENTS, partials: [Partials.Channel, Partials.Message] });
}

export function inviteUrl(applicationId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot&permissions=${INVITE_PERMISSIONS}`;
}

function friendlyLoginError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown })?.code;
  if (code === 'TokenInvalid' || /invalid token/i.test(msg)) return 'That bot token is not valid. Copy it again from the Bot page of your application.';
  if (code === 4014 || /disallowed intents/i.test(msg)) {
    return 'Enable the "Message Content Intent" on the Bot page of your application in the Discord Developer Portal, then try again.';
  }
  return msg;
}

/** Log in and wait until the gateway reports ready. */
async function loginAndWait(client: Client, token: string, timeoutMs = 30_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let onReady: (() => void) | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out connecting to Discord.')), timeoutMs);
    onReady = () => resolve();
    client.once(Events.ClientReady, onReady);
  });
  try {
    await client.login(token);
    await ready;
  } finally {
    // Always clean up so a failed login cannot leave a pending rejection behind.
    clearTimeout(timer);
    if (onReady) client.off(Events.ClientReady, onReady);
    ready.catch(() => undefined);
  }
}

function userName(user: User | null | undefined): string {
  if (!user) return 'Unknown';
  return user.globalName ?? user.username;
}

function mediaOf(message: Message): MediaDTO | null {
  const attachment = message.attachments.first();
  if (attachment) {
    const mime = attachment.contentType ?? 'application/octet-stream';
    const kind = mime.startsWith('image/')
      ? mime === 'image/gif'
        ? 'gif'
        : 'photo'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? attachment.duration
            ? 'voice'
            : 'audio'
          : 'file';
    return { kind, mime, name: attachment.name, size: attachment.size, downloadable: attachment.size <= MAX_PROXY_BYTES };
  }
  const sticker = message.stickers.first();
  if (sticker) return { kind: 'sticker', name: sticker.name, mime: 'image/png', downloadable: false };
  return null;
}

const SYSTEM_TEXT: Partial<Record<MessageType, string>> = {
  [MessageType.UserJoin]: 'joined the server',
  [MessageType.ChannelPinnedMessage]: 'pinned a message',
  [MessageType.GuildBoost]: 'boosted the server',
  [MessageType.ThreadCreated]: 'started a thread',
  [MessageType.RecipientAdd]: 'added someone to the group',
  [MessageType.RecipientRemove]: 'removed someone from the group',
  [MessageType.ChannelNameChange]: 'changed the channel name',
  [MessageType.Call]: 'started a call',
};

function normalizeMessage(message: Message, selfId: string): NormalizedMessage {
  const author = message.author;
  const senderName = message.member?.displayName ?? userName(author);
  const isSystem = message.system || (message.type !== MessageType.Default && message.type !== MessageType.Reply && message.type !== MessageType.ChatInputCommand);
  let text = message.content ?? '';
  if (!text && message.embeds.length) {
    const e = message.embeds[0]!;
    text = [e.title, e.description, e.url].filter(Boolean).join('\n');
  }
  return {
    externalId: message.id,
    chatExternalId: message.channelId,
    senderId: author?.id ?? null,
    senderName: author?.id === selfId ? null : senderName,
    text: isSystem ? `${senderName} ${SYSTEM_TEXT[message.type] ?? 'did something'}` : text,
    kind: isSystem ? 'service' : 'text',
    outgoing: author?.id === selfId,
    timestamp: message.createdTimestamp,
    editedAt: message.editedTimestamp ?? null,
    media: isSystem ? null : mediaOf(message),
    replyTo: message.reference?.messageId ? { externalId: message.reference.messageId } : null,
    status: 'sent',
  };
}

type TextLike = Extract<Channel, { messages: unknown }>;

function isTextChannel(channel: Channel | null): channel is TextLike {
  if (!channel) return false;
  return (
    channel.type === ChannelType.GuildText ||
    channel.type === ChannelType.GuildAnnouncement ||
    channel.type === ChannelType.DM ||
    channel.type === ChannelType.GroupDM ||
    channel.type === ChannelType.PublicThread ||
    channel.type === ChannelType.PrivateThread
  );
}

class DiscordConnector implements Connector {
  private client: Client | null = null;
  private readonly token: string;

  constructor(private readonly ctx: ConnectorContext) {
    this.token = String(ctx.credentials.token ?? '');
  }

  private get dc(): Client<true> {
    if (!this.client?.isReady()) throw new UserFacingError('Discord is not connected', 409);
    return this.client;
  }

  async start(): Promise<void> {
    const client = createClient();
    this.client = client;
    try {
      await loginAndWait(client, this.token);
    } catch (err) {
      await client.destroy().catch(() => undefined);
      this.client = null;
      const msg = friendlyLoginError(err);
      if ((err as { code?: unknown })?.code === 'TokenInvalid') throw new AuthRequiredError(msg);
      throw new Error(msg);
    }

    client.on(Events.MessageCreate, (m) => this.onMessage(m));
    client.on(Events.MessageUpdate, (_old, m) => void this.onEdit(m));
    client.on(Events.MessageDelete, (m) => this.ctx.emit('messagesDeleted', m.channelId, [m.id]));
    client.on(Events.MessageBulkDelete, (msgs, channel) =>
      this.ctx.emit('messagesDeleted', channel.id, [...msgs.keys()]),
    );
    client.on(Events.ChannelUpdate, (_old, channel) => {
      const chat = this.toChat(channel as Channel);
      if (chat) this.ctx.emit('chatUpdated', chat);
    });
    client.on(Events.ShardDisconnect, () => this.ctx.emit('status', 'connecting', 'Reconnecting to Discord…'));
    client.on(Events.ShardReconnecting, () => this.ctx.emit('status', 'connecting', 'Reconnecting to Discord…'));
    client.on(Events.ShardResume, () => this.ctx.emit('status', 'connected'));
    client.on(Events.ShardReady, () => this.ctx.emit('status', 'connected'));
    client.on(Events.Invalidated, () => this.ctx.emit('status', 'auth_required', 'Discord invalidated the bot session.'));
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) await client.destroy().catch(() => undefined);
  }

  async logout(): Promise<void> {
    // Bot tokens are revoked from the Developer Portal; nothing to do here.
  }

  async getProfile(): Promise<Profile> {
    const me = this.dc.user;
    return { externalId: me.id, name: userName(me), username: me.username };
  }

  private toChat(channel: Channel | null): NormalizedChat | null {
    if (!isTextChannel(channel)) return null;
    const me = this.dc.user;
    if (channel.type === ChannelType.DM) {
      const recipient = channel.recipient;
      return {
        externalId: channel.id,
        title: recipient ? userName(recipient) : 'Direct message',
        type: recipient?.bot ? 'bot' : 'private',
        hasAvatar: Boolean(recipient),
        canSend: true,
      };
    }
    if (channel.type === ChannelType.GroupDM) {
      return { externalId: channel.id, title: channel.name ?? 'Group DM', type: 'group', canSend: true };
    }
    const perms = channel.permissionsFor(me);
    const canSend = Boolean(perms?.has(PermissionFlagsBits.SendMessages));
    return {
      externalId: channel.id,
      title: `#${channel.name} · ${channel.guild.name}`,
      type: channel.type === ChannelType.GuildAnnouncement ? 'channel' : 'group',
      hasAvatar: Boolean(channel.guild.icon),
      canSend,
    };
  }

  async listChats(limit: number): Promise<NormalizedChat[]> {
    const client = this.dc;
    const visible = [...client.channels.cache.values()].filter((c): c is TextLike => {
      if (!isTextChannel(c) || c.isThread()) return false;
      if (c.isDMBased()) return true;
      const perms = c.permissionsFor(client.user);
      return Boolean(perms?.has(PermissionFlagsBits.ViewChannel) && perms.has(PermissionFlagsBits.ReadMessageHistory));
    });
    // Newest activity first, judged from the snowflake of the last message id.
    visible.sort((a, b) => {
      const la = 'lastMessageId' in a && a.lastMessageId ? BigInt(a.lastMessageId) : 0n;
      const lb = 'lastMessageId' in b && b.lastMessageId ? BigInt(b.lastMessageId) : 0n;
      return la === lb ? 0 : la > lb ? -1 : 1;
    });
    const chats = visible.slice(0, limit);

    const out: NormalizedChat[] = [];
    for (let i = 0; i < chats.length; i += 5) {
      const batch = chats.slice(i, i + 5);
      const results = await Promise.all(
        batch.map(async (channel, j) => {
          const chat = this.toChat(channel);
          if (!chat) return null;
          if (i + j < PREVIEW_FETCH_LIMIT && 'lastMessageId' in channel && channel.lastMessageId) {
            const last = await channel.messages.fetch({ limit: 1 }).catch(() => null);
            const message = last?.first();
            if (message) chat.lastMessage = normalizeMessage(message, client.user.id);
          }
          return chat;
        }),
      );
      for (const r of results) if (r) out.push(r);
    }
    return out;
  }

  private async channel(id: string): Promise<TextLike> {
    const channel = await this.dc.channels.fetch(id).catch(() => null);
    if (!isTextChannel(channel)) throw new UserFacingError('Discord channel not found or not accessible.', 404);
    return channel;
  }

  async getMessages(chatExternalId: string, opts: FetchMessagesOptions): Promise<NormalizedMessage[]> {
    const channel = await this.channel(chatExternalId);
    const messages = await channel.messages.fetch({ limit: opts.limit, before: opts.beforeExternalId });
    return [...messages.values()].reverse().map((m) => normalizeMessage(m, this.dc.user.id));
  }

  async sendMessage(chatExternalId: string, input: SendMessageInput): Promise<NormalizedMessage> {
    const channel = await this.channel(chatExternalId);
    if (!('send' in channel)) throw new UserFacingError('You cannot send messages here.', 403);
    try {
      const sent = await channel.send({
        content: input.text,
        reply: input.replyToExternalId ? { messageReference: input.replyToExternalId, failIfNotExists: false } : undefined,
      });
      return normalizeMessage(sent, this.dc.user.id);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === 50013 || code === 50001) throw new UserFacingError('The bot does not have permission to post in this channel.', 403);
      if (code === 50007) throw new UserFacingError('This user does not accept direct messages from the bot.', 403);
      throw err;
    }
  }

  async markRead(): Promise<void> {
    // Bots have no read state on Discord; unread counts are tracked by the workspace.
  }

  async listContacts(): Promise<NormalizedContact[]> {
    const client = this.dc;
    const seen = new Map<string, NormalizedContact>();
    for (const user of client.users.cache.values()) {
      if (user.bot || user.id === client.user.id) continue;
      seen.set(user.id, { externalId: user.id, name: userName(user), username: user.username, hasAvatar: Boolean(user.avatar) });
    }
    return [...seen.values()];
  }

  async openDirectChat(contactExternalId: string): Promise<NormalizedChat> {
    const user = await this.dc.users.fetch(contactExternalId);
    const dm = await user.createDM();
    return this.toChat(dm)!;
  }

  private async fetchBuffer(url: string): Promise<Buffer | null> {
    const res = await fetch(url);
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  }

  async downloadMedia(chatExternalId: string, messageExternalId: string): Promise<MediaFile | null> {
    const channel = await this.channel(chatExternalId);
    const message = await channel.messages.fetch(messageExternalId);
    const attachment = message.attachments.first();
    if (!attachment || attachment.size > MAX_PROXY_BYTES) return null;
    const data = await this.fetchBuffer(attachment.url);
    return data ? { data, mime: attachment.contentType ?? 'application/octet-stream', name: attachment.name } : null;
  }

  async getChatAvatar(chatExternalId: string): Promise<MediaFile | null> {
    const channel = await this.channel(chatExternalId);
    const url =
      channel.type === ChannelType.DM
        ? channel.recipient?.displayAvatarURL({ size: 128, extension: 'png' })
        : 'guild' in channel && channel.guild
          ? channel.guild.iconURL({ size: 128, extension: 'png' })
          : null;
    if (!url) return null;
    const data = await this.fetchBuffer(url);
    return data ? { data, mime: 'image/png' } : null;
  }

  async getContactAvatar(contactExternalId: string): Promise<MediaFile | null> {
    const user = await this.dc.users.fetch(contactExternalId);
    const data = await this.fetchBuffer(user.displayAvatarURL({ size: 128, extension: 'png' }));
    return data ? { data, mime: 'image/png' } : null;
  }

  async getOwnAvatar(): Promise<MediaFile | null> {
    const me = this.dc.user;
    // Without a picture of their own, Discord shows a generic one: the app's logo says more.
    return me.avatar ? fetchPicture(me.displayAvatarURL({ size: 128, extension: 'png' })) : null;
  }

  private onMessage(message: Message): void {
    const chat = this.toChat(message.channel as Channel);
    if (!chat) return;
    this.ctx.emit('message', normalizeMessage(message, this.dc.user.id), chat);
  }

  private async onEdit(message: Message | PartialMessage): Promise<void> {
    const full = message.partial ? await message.fetch().catch(() => null) : message;
    if (!full || !full.editedTimestamp) return;
    this.ctx.emit('messageEdited', normalizeMessage(full, this.dc.user.id));
  }
}

class DiscordLoginFlow implements LoginFlow {
  private token = '';
  private profile: Profile | null = null;

  constructor(private readonly ctx: LoginFlowContext) {}

  private tokenStep(error?: string): LoginResult {
    return {
      step: {
        kind: 'form',
        title: 'Connect a Discord bot',
        description:
          'Discord only allows third-party apps to connect as a bot. Create one at https://discord.com/developers/applications, open Bot, enable "Message Content Intent", then copy its token.',
        fields: [
          {
            name: 'token',
            label: 'Bot token',
            type: 'password',
            required: true,
            help: 'Found on the Bot page of your application (Reset Token if you have not copied it before).',
          },
        ],
        submitLabel: 'Connect',
        error,
      },
    };
  }

  async start(): Promise<LoginResult> {
    return this.tokenStep();
  }

  async submit(values: Record<string, string>): Promise<LoginResult> {
    if (this.profile) {
      // Second step: the user confirmed after inviting the bot.
      return { complete: { credentials: { token: this.token }, profile: this.profile } };
    }
    const token = (values.token ?? '').trim();
    if (!token) return this.tokenStep('Paste your bot token.');
    const client = createClient();
    try {
      await loginAndWait(client, token);
      const me = client.user!;
      const appId = client.application?.id ?? me.id;
      this.token = token;
      this.profile = { externalId: me.id, name: userName(me), username: me.username };
      if (client.guilds.cache.size > 0) {
        return { complete: { credentials: { token }, profile: this.profile } };
      }
      return {
        step: {
          kind: 'form',
          title: `Invite ${this.profile.name} to a server`,
          description: `The bot is not in any server yet. Open ${inviteUrl(appId)} to add it to the servers you want in your workspace, then continue. You can invite it to more servers later.`,
          fields: [],
          submitLabel: 'I have invited the bot',
        },
      };
    } catch (err) {
      this.ctx.logger.warn('Discord login failed', err instanceof Error ? err.message : String(err));
      return this.tokenStep(friendlyLoginError(err));
    } finally {
      await client.destroy().catch(() => undefined);
    }
  }

  async cancel(): Promise<void> {}
}

export function discordDriver(): PlatformDriver {
  return {
    info: {
      id: 'discord',
      name: 'Discord',
      color: '#5865F2',
      description: 'Connect a bot to read and post in your servers and receive direct messages.',
      multiAccount: true,
    },
    availability: () => ({ available: true }),
    createLoginFlow: (ctx) => new DiscordLoginFlow(ctx),
    createConnector: (ctx) => new DiscordConnector(ctx),
  };
}
