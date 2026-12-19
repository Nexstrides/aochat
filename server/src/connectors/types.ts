import type {
  AccountStatus,
  ChatType,
  LoginStep,
  MediaDTO,
  MessageStatus,
  Platform,
  PlatformInfo,
  ReplyRefDTO,
} from '@aochat/shared';
import type { Logger } from '../logger.js';

/**
 * The contract every chat platform implements. Connectors translate a
 * platform's own objects into these normalised shapes; everything above
 * this layer (storage, HTTP, realtime, UI) is platform-agnostic.
 */

export interface NormalizedMessage {
  externalId: string;
  chatExternalId: string;
  senderId: string | null;
  senderName: string | null;
  text: string;
  outgoing: boolean;
  /** Epoch milliseconds. */
  timestamp: number;
  editedAt?: number | null;
  kind?: 'text' | 'service';
  media?: MediaDTO | null;
  replyTo?: ReplyRefDTO | null;
  status?: MessageStatus;
}

export interface NormalizedChat {
  externalId: string;
  title: string;
  type: ChatType;
  unreadCount?: number;
  lastMessage?: NormalizedMessage | null;
  pinned?: boolean;
  muted?: boolean;
  archived?: boolean;
  hasAvatar?: boolean;
  canSend?: boolean;
}

export interface NormalizedContact {
  externalId: string;
  name: string;
  username?: string | null;
  phone?: string | null;
  hasAvatar?: boolean;
}

export interface Profile {
  externalId: string;
  name: string;
  username?: string | null;
}

export interface MediaFile {
  data: Buffer;
  mime: string;
  name?: string;
}

/** Events a live connector reports back to the account manager. */
export interface ConnectorEvents {
  message(message: NormalizedMessage, chat: NormalizedChat): void;
  messageEdited(message: NormalizedMessage): void;
  messagesDeleted(chatExternalId: string | null, messageExternalIds: string[]): void;
  /** Unread count changed on the platform side (for example read on another device). */
  readState(chatExternalId: string, unreadCount: number): void;
  /** The other side read our messages up to and including this one. */
  outboxRead(chatExternalId: string, upToExternalId: string): void;
  chatUpdated(chat: NormalizedChat): void;
  /**
   * Bulk import of chats and messages (for example WhatsApp history sync).
   * Stored without notifications or unread increments.
   */
  historySync(chats: NormalizedChat[], messages: NormalizedMessage[]): void;
  status(status: AccountStatus, message?: string | null): void;
  /** The stored credentials changed (for example a refreshed token). */
  credentials(credentials: Record<string, unknown>): void;
}

export type ConnectorEmit = <K extends keyof ConnectorEvents>(
  event: K,
  ...args: Parameters<ConnectorEvents[K]>
) => void;

/** Encrypted key/value storage scoped to one account. */
export interface ConnectorStorage {
  get(keys: string[]): Record<string, string>;
  set(entries: Record<string, string | null>): void;
  keys(prefix: string): string[];
  clear(): void;
}

export interface ConnectorContext {
  accountId: string;
  credentials: Record<string, unknown>;
  emit: ConnectorEmit;
  logger: Logger;
  storage: ConnectorStorage;
  /** A live session handed over by the login flow that created this account, if any. */
  handoff?: unknown;
}

export interface FetchMessagesOptions {
  limit: number;
  /** Return messages strictly older than this one. */
  beforeExternalId?: string;
}

export interface SendMessageInput {
  text: string;
  replyToExternalId?: string;
}

export interface Connector {
  /** Connect with stored credentials. Should resolve once usable or throw. */
  start(): Promise<void>;
  /** Disconnect but keep the session valid. */
  stop(): Promise<void>;
  /** Revoke the session on the platform. Best effort. */
  logout(): Promise<void>;
  getProfile(): Promise<Profile>;
  listChats(limit: number): Promise<NormalizedChat[]>;
  getMessages(chatExternalId: string, opts: FetchMessagesOptions): Promise<NormalizedMessage[]>;
  sendMessage(chatExternalId: string, input: SendMessageInput): Promise<NormalizedMessage>;
  markRead(chatExternalId: string): Promise<void>;
  listContacts(): Promise<NormalizedContact[]>;
  /** Return the chat used to message a contact directly, creating it if needed. */
  openDirectChat?(contactExternalId: string): Promise<NormalizedChat>;
  downloadMedia?(chatExternalId: string, messageExternalId: string): Promise<MediaFile | null>;
  getChatAvatar?(chatExternalId: string): Promise<MediaFile | null>;
  getContactAvatar?(contactExternalId: string): Promise<MediaFile | null>;
  /** The signed-in account's own profile picture, or null when it has none. */
  getOwnAvatar?(): Promise<MediaFile | null>;
}

/** What a login flow returns after each step. */
export type LoginResult =
  | { step: LoginStep }
  | {
      complete: {
        credentials: Record<string, unknown>;
        profile: Profile;
        /** Optional live session for the new connector to adopt instead of reconnecting. */
        handoff?: unknown;
      };
    };

export interface LoginFlowContext {
  /** Push an asynchronous result, for example a refreshed QR code or a completed scan. */
  update(result: LoginResult): void;
  logger: Logger;
}

export interface LoginFlow {
  start(): Promise<LoginResult>;
  submit(values: Record<string, string>): Promise<LoginResult>;
  cancel(): Promise<void>;
}

export interface PlatformDriver {
  info: Omit<PlatformInfo, 'available' | 'unavailableReason'>;
  availability(): { available: true } | { available: false; reason: string };
  createLoginFlow(ctx: LoginFlowContext): LoginFlow;
  createConnector(ctx: ConnectorContext): Connector;
}

export type DriverRegistry = Map<Platform, PlatformDriver>;

/** Thrown for errors that should be shown to the user verbatim. */
export class UserFacingError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'UserFacingError';
  }
}

/** Thrown when stored credentials are no longer valid and the user must sign in again. */
export class AuthRequiredError extends Error {
  constructor(message = 'The session has expired. Please sign in again.') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}
