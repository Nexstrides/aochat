import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  proto,
  type AuthenticationCreds,
  type BaileysEventMap,
  type ConnectionState,
  type SignalKeyStore,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from '../../logger.js';
import type { ConnectorStorage } from '../types.js';

type SocketConfig = Parameters<typeof makeWASocket>[0];
type WAVersion = [number, number, number];

export function serialize(value: unknown): string {
  return JSON.stringify(value, BufferJSON.replacer);
}

export function deserialize<T>(json: string): T {
  return JSON.parse(json, BufferJSON.reviver) as T;
}

/**
 * Signal key storage. During sign-in the keys live in memory; once the
 * account exists they move into the encrypted per-account storage.
 */
export class KeyBackend {
  private readonly memory = new Map<string, string>();

  constructor(private storage: ConnectorStorage | null = null) {}

  get(keys: string[]): Record<string, string> {
    if (this.storage) return this.storage.get(keys);
    const out: Record<string, string> = {};
    for (const k of keys) {
      const v = this.memory.get(k);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  set(entries: Record<string, string | null>): void {
    if (this.storage) {
      this.storage.set(entries);
      return;
    }
    for (const [k, v] of Object.entries(entries)) {
      if (v === null) this.memory.delete(k);
      else this.memory.set(k, v);
    }
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.memory);
  }

  attach(storage: ConnectorStorage): void {
    if (this.memory.size) storage.set(this.snapshot());
    this.memory.clear();
    this.storage = storage;
  }
}

const KEY_PREFIX = 'sig:';

function signalStore(backend: KeyBackend): SignalKeyStore {
  return {
    get: async (type, ids) => {
      const raw = backend.get(ids.map((id) => `${KEY_PREFIX}${type}:${id}`));
      const out: Record<string, unknown> = {};
      for (const id of ids) {
        const json = raw[`${KEY_PREFIX}${type}:${id}`];
        if (json === undefined) continue;
        let value = deserialize<unknown>(json);
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>);
        }
        out[id] = value;
      }
      return out as never;
    },
    set: async (data) => {
      const entries: Record<string, string | null> = {};
      for (const [type, group] of Object.entries(data)) {
        for (const [id, value] of Object.entries(group ?? {})) {
          entries[`${KEY_PREFIX}${type}:${id}`] = value === null || value === undefined ? null : serialize(value);
        }
      }
      backend.set(entries);
    },
  };
}

/** Adapts the app logger to the pino-style interface Baileys expects, keeping it quiet. */
export function baileysLogger(log: Logger): SocketConfig['logger'] {
  const adapter = {
    level: 'warn',
    child: () => adapter,
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: (obj: unknown, msg?: string) => log.debug(`baileys: ${msg ?? ''}`, typeof obj === 'string' ? obj : undefined),
    error: (obj: unknown, msg?: string) => log.debug(`baileys error: ${msg ?? ''}`, typeof obj === 'string' ? obj : undefined),
  };
  return adapter as unknown as SocketConfig['logger'];
}

let versionPromise: Promise<WAVersion | undefined> | null = null;

/** The current WhatsApp Web version, fetched once; falls back to the bundled default. */
function waVersion(): Promise<WAVersion | undefined> {
  versionPromise ??= Promise.race([
    fetchLatestBaileysVersion()
      .then((r) => r.version as WAVersion)
      .catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5000)),
  ]);
  return versionPromise;
}

/** Receives everything a session reports. Swapped when a login hands its session to a connector. */
export interface SessionSink {
  qr?(qr: string): void;
  open(): void;
  reconnecting(reason: string): void;
  loggedOut(): void;
  fatal(message: string): void;
  event<K extends keyof BaileysEventMap>(name: K, payload: BaileysEventMap[K]): void;
}

const FORWARDED: Array<keyof BaileysEventMap> = [
  'messaging-history.set',
  'messages.upsert',
  'messages.update',
  'messages.delete',
  'chats.upsert',
  'chats.update',
  'contacts.upsert',
  'contacts.update',
  'groups.update',
  'lid-mapping.update',
];

export interface SessionOptions {
  creds: AuthenticationCreds;
  backend: KeyBackend;
  logger: Logger;
  /** Reconnect after every drop, or only when WhatsApp asks for a restart (during pairing). */
  reconnect: 'always' | 'restartOnly';
  onCreds?: (creds: AuthenticationCreds) => void;
  getMessage?: (id: string) => WAMessage | undefined;
}

export class WaSession {
  sock: WASocket | null = null;
  sink: SessionSink | null = null;
  readonly creds: AuthenticationCreds;
  readonly backend: KeyBackend;
  private stopped = false;
  private attempts = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private opts: SessionOptions) {
    this.creds = opts.creds;
    this.backend = opts.backend;
  }

  set onCreds(fn: ((creds: AuthenticationCreds) => void) | undefined) {
    this.opts = { ...this.opts, onCreds: fn };
  }

  set getMessage(fn: ((id: string) => WAMessage | undefined) | undefined) {
    this.opts = { ...this.opts, getMessage: fn };
  }

  set reconnectMode(mode: 'always' | 'restartOnly') {
    this.opts = { ...this.opts, reconnect: mode };
  }

  set logger(logger: Logger) {
    this.opts = { ...this.opts, logger };
  }

  async open(): Promise<void> {
    if (this.stopped) return;
    const version = await waVersion();
    const logger = baileysLogger(this.opts.logger);
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      logger,
      auth: { creds: this.creds, keys: makeCacheableSignalKeyStore(signalStore(this.backend), logger) },
      browser: Browsers.macOS('Desktop'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      getMessage: async (key) => (key.id ? (this.opts.getMessage?.(key.id)?.message ?? undefined) : undefined),
    });
    this.sock = sock;

    sock.ev.on('creds.update', (update) => {
      Object.assign(this.creds, update);
      this.opts.onCreds?.(this.creds);
    });
    sock.ev.on('connection.update', (update) => this.onConnection(sock, update));
    for (const name of FORWARDED) {
      sock.ev.on(name, (payload: unknown) => {
        if (this.sock !== sock) return;
        try {
          this.sink?.event(name, payload as never);
        } catch (err) {
          this.opts.logger.warn(`WhatsApp ${name} handler failed`, err);
        }
      });
    }
  }

  private onConnection(sock: WASocket, update: Partial<ConnectionState>): void {
    if (this.sock !== sock) return;
    if (update.qr) this.sink?.qr?.(update.qr);
    if (update.connection === 'open') {
      this.attempts = 0;
      this.sink?.open();
      return;
    }
    if (update.connection !== 'close') return;

    const error = update.lastDisconnect?.error as { output?: { statusCode?: number }; message?: string } | undefined;
    const code = error?.output?.statusCode;
    this.sock = null;
    if (this.stopped) return;
    if (code === DisconnectReason.loggedOut) {
      this.sink?.loggedOut();
      return;
    }
    if (code === DisconnectReason.connectionReplaced) {
      this.sink?.fatal('This WhatsApp session was opened somewhere else.');
      return;
    }
    if (code === DisconnectReason.restartRequired) {
      void this.open();
      return;
    }
    if (this.opts.reconnect === 'restartOnly') {
      this.sink?.fatal(error?.message ?? 'The connection to WhatsApp closed.');
      return;
    }
    const delay = Math.min(60_000, 2000 * 2 ** this.attempts++);
    this.sink?.reconnecting(`Reconnecting to WhatsApp in ${Math.round(delay / 1000)}s…`);
    this.timer = setTimeout(() => void this.open(), delay);
  }

  /** Close without unlinking the device. */
  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const sock = this.sock;
    this.sock = null;
    try {
      sock?.end(undefined);
    } catch {
      // already closed
    }
  }

  /** Unlink this device from the phone. */
  async logout(): Promise<void> {
    const sock = this.sock;
    if (sock) await sock.logout().catch(() => undefined);
    this.close();
  }
}
