import type { ChatType } from '@aochat/shared';
import type {
  Connector,
  ConnectorContext,
  FetchMessagesOptions,
  LoginFlow,
  LoginResult,
  MediaFile,
  NormalizedChat,
  NormalizedContact,
  NormalizedMessage,
  PlatformDriver,
  Profile,
  SendMessageInput,
} from '../types.js';

/**
 * A fake chat network for development and automated tests. It behaves like
 * a real connector (history, replies, read receipts, incoming messages) so
 * the whole pipeline can be exercised without real credentials.
 * Enabled with AOCHAT_DEMO=1.
 */

interface DemoCredentials {
  name: string;
  seed: number;
}

interface DemoChat {
  externalId: string;
  title: string;
  type: ChatType;
  people: string[];
  unread: number;
  canSend: boolean;
  messages: NormalizedMessage[];
}

const PEOPLE = ['Alice Johnson', 'Bob Smith', 'Carla Gomez', 'Dmitri Petrov', 'Erin Walsh', 'Farah Khan'];
const LINES = [
  'Hey! Are we still on for tomorrow?',
  'I pushed the latest changes, can you take a look?',
  'Sounds good to me 👍',
  'Lunch at 1?',
  'Did you see the new design mockups?',
  'Running 5 minutes late, sorry!',
  'Can you send me the report when you get a chance?',
  'Haha that is great',
  'Let us sync up after the standup.',
  'Thanks, that helps a lot!',
  'Meeting moved to 3pm.',
  'Happy Friday everyone 🎉',
];
const REPLIES = ['Got it, thanks!', 'Okay 👌', 'Makes sense.', 'Will do!', 'Interesting, tell me more.', 'Sure thing.'];

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function pick<T>(rand: () => number, items: T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}

const PHOTO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#06b6d4"/></linearGradient></defs>
<rect width="480" height="300" fill="url(#g)"/><circle cx="370" cy="80" r="40" fill="#fde68a"/>
<path d="M0 300 L150 140 L260 250 L340 180 L480 300 Z" fill="#1e293b" opacity="0.6"/></svg>`;

class DemoConnector implements Connector {
  private chats: DemoChat[] = [];
  private timer: NodeJS.Timeout | null = null;
  private pending = new Set<NodeJS.Timeout>();
  private counter = 1000;
  private readonly creds: DemoCredentials;

  constructor(
    private readonly ctx: ConnectorContext,
    private readonly intervalMs: number,
    private readonly replyDelayMs: number,
  ) {
    this.creds = ctx.credentials as unknown as DemoCredentials;
  }

  private nextId(): string {
    return String(++this.counter);
  }

  private seed(): void {
    const rand = rng(this.creds.seed);
    const now = Date.now();
    const defs: Array<Omit<DemoChat, 'messages' | 'unread'> & { count: number; unread: number }> = [
      { externalId: 'u-alice', title: PEOPLE[0]!, type: 'private', people: [PEOPLE[0]!], canSend: true, count: 30, unread: 2 },
      { externalId: 'u-bob', title: PEOPLE[1]!, type: 'private', people: [PEOPLE[1]!], canSend: true, count: 12, unread: 0 },
      { externalId: 'g-team', title: 'Product Team', type: 'group', people: PEOPLE.slice(0, 5), canSend: true, count: 60, unread: 5 },
      { externalId: 'g-family', title: 'Family', type: 'group', people: ['Mom', 'Dad', 'Sam'], canSend: true, count: 20, unread: 0 },
      { externalId: 'c-news', title: 'Tech News Daily', type: 'channel', people: ['Tech News Daily'], canSend: false, count: 15, unread: 3 },
      { externalId: 'b-helper', title: 'Helper Bot', type: 'bot', people: ['Helper Bot'], canSend: true, count: 4, unread: 0 },
    ];
    this.chats = defs.map((d, ci) => {
      const messages: NormalizedMessage[] = [];
      let ts = now - (ci + 1) * 3600_000 - d.count * 900_000;
      for (let i = 0; i < d.count; i++) {
        ts += Math.floor(rand() * 1_200_000) + 60_000;
        const outgoing = d.type !== 'channel' && rand() < 0.35 && i < d.count - d.unread;
        const sender = pick(rand, d.people);
        messages.push({
          externalId: String(i + 1),
          chatExternalId: d.externalId,
          senderId: outgoing ? 'me' : sender,
          senderName: outgoing ? null : sender,
          text: d.type === 'channel' ? `📰 ${pick(rand, LINES)}` : pick(rand, LINES),
          outgoing,
          timestamp: Math.min(ts, now - (d.count - i) * 1000),
          status: outgoing ? 'read' : 'sent',
          media: ci === 0 && i === d.count - 3 ? { kind: 'photo', mime: 'image/svg+xml', downloadable: true } : null,
        });
      }
      return { ...d, messages, unread: d.unread };
    });
  }

  async start(): Promise<void> {
    if (!this.chats.length) this.seed();
    if (this.intervalMs > 0) {
      this.timer = setInterval(() => this.simulateIncoming(), this.intervalMs);
      this.timer.unref();
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const t of this.pending) clearTimeout(t);
    this.pending.clear();
  }

  async logout(): Promise<void> {}

  async getProfile(): Promise<Profile> {
    return { externalId: `demo-${this.creds.seed}`, name: this.creds.name, username: 'demo' };
  }

  private toChat(c: DemoChat): NormalizedChat {
    return {
      externalId: c.externalId,
      title: c.title,
      type: c.type,
      unreadCount: c.unread,
      canSend: c.canSend,
      hasAvatar: false,
      lastMessage: c.messages.at(-1) ?? null,
    };
  }

  private chat(externalId: string): DemoChat {
    const chat = this.chats.find((c) => c.externalId === externalId);
    if (!chat) throw new Error('Unknown demo chat');
    return chat;
  }

  async listChats(limit: number): Promise<NormalizedChat[]> {
    return this.chats.slice(0, limit).map((c) => this.toChat(c));
  }

  async getMessages(chatExternalId: string, opts: FetchMessagesOptions): Promise<NormalizedMessage[]> {
    const chat = this.chat(chatExternalId);
    let end = chat.messages.length;
    if (opts.beforeExternalId) {
      const idx = chat.messages.findIndex((m) => m.externalId === opts.beforeExternalId);
      if (idx >= 0) end = idx;
    }
    return chat.messages.slice(Math.max(0, end - opts.limit), end);
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.pending.delete(t);
      fn();
    }, ms);
    this.pending.add(t);
  }

  async sendMessage(chatExternalId: string, input: SendMessageInput): Promise<NormalizedMessage> {
    const chat = this.chat(chatExternalId);
    const message: NormalizedMessage = {
      externalId: this.nextId(),
      chatExternalId,
      senderId: 'me',
      senderName: null,
      text: input.text,
      outgoing: true,
      timestamp: Date.now(),
      status: 'sent',
      replyTo: input.replyToExternalId ? { externalId: input.replyToExternalId } : null,
    };
    chat.messages.push(message);
    if (chat.type !== 'channel') {
      this.later(this.replyDelayMs / 2, () => {
        message.status = 'read';
        this.ctx.emit('outboxRead', chatExternalId, message.externalId);
      });
      this.later(this.replyDelayMs, () => this.receive(chat, pick(Math.random, REPLIES)));
    }
    return message;
  }

  private receive(chat: DemoChat, text: string): void {
    const sender = pick(Math.random, chat.people);
    const message: NormalizedMessage = {
      externalId: this.nextId(),
      chatExternalId: chat.externalId,
      senderId: sender,
      senderName: sender,
      text,
      outgoing: false,
      timestamp: Date.now(),
    };
    chat.messages.push(message);
    chat.unread += 1;
    this.ctx.emit('message', message, this.toChat(chat));
  }

  /** Public so tests can trigger an incoming message deterministically. */
  simulateIncoming(): void {
    if (!this.chats.length) return;
    this.receive(pick(Math.random, this.chats), pick(Math.random, LINES));
  }

  async markRead(chatExternalId: string): Promise<void> {
    this.chat(chatExternalId).unread = 0;
  }

  async listContacts(): Promise<NormalizedContact[]> {
    return [...PEOPLE, 'Mom', 'Dad', 'Sam'].map((name, i) => ({
      externalId: i < 2 ? ['u-alice', 'u-bob'][i]! : `u-${name.split(' ')[0]!.toLowerCase()}`,
      name,
      username: name.split(' ')[0]!.toLowerCase(),
      phone: `+1 555 01${String(i).padStart(2, '0')}`,
      hasAvatar: false,
    }));
  }

  async openDirectChat(contactExternalId: string): Promise<NormalizedChat> {
    let chat = this.chats.find((c) => c.externalId === contactExternalId);
    if (!chat) {
      const contact = (await this.listContacts()).find((c) => c.externalId === contactExternalId);
      if (!contact) throw new Error('Unknown contact');
      chat = { externalId: contactExternalId, title: contact.name, type: 'private', people: [contact.name], unread: 0, canSend: true, messages: [] };
      this.chats.push(chat);
    }
    return this.toChat(chat);
  }

  async downloadMedia(): Promise<MediaFile | null> {
    return { data: Buffer.from(PHOTO_SVG), mime: 'image/svg+xml' };
  }
}

class DemoLoginFlow implements LoginFlow {
  async start(): Promise<LoginResult> {
    return {
      step: {
        kind: 'form',
        title: 'Add a demo account',
        description: 'A simulated network for trying the workspace without real credentials.',
        fields: [{ name: 'name', label: 'Display name', type: 'text', required: true, defaultValue: 'Demo User' }],
        submitLabel: 'Create',
      },
    };
  }

  async submit(values: Record<string, string>): Promise<LoginResult> {
    const name = (values.name ?? '').trim() || 'Demo User';
    const seed = Math.floor(Math.random() * 1_000_000) + 1;
    return {
      complete: {
        credentials: { name, seed },
        profile: { externalId: `demo-${seed}`, name, username: 'demo' },
      },
    };
  }

  async cancel(): Promise<void> {}
}

export interface DemoOptions {
  /** Interval between simulated incoming messages. 0 disables. */
  intervalMs?: number;
  replyDelayMs?: number;
}

export function demoDriver(opts: DemoOptions = {}): PlatformDriver {
  return {
    info: {
      id: 'demo',
      name: 'Demo',
      color: '#8B5CF6',
      description: 'Simulated chats for development and testing.',
      multiAccount: true,
    },
    availability: () => ({ available: true }),
    createLoginFlow: () => new DemoLoginFlow(),
    createConnector: (ctx) => new DemoConnector(ctx, opts.intervalMs ?? 45_000, opts.replyDelayMs ?? 2_000),
  };
}

export type { DemoConnector };
