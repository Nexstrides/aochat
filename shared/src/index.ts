/**
 * Types shared between the AOChat server and web client.
 * Every chat platform is normalised into these shapes so the UI never
 * needs to know which network a chat came from.
 */

export * from './desktop';
export * from './sync';

/** Apps the server can talk to itself. */
export type ApiPlatform = 'telegram' | 'discord' | 'slack' | 'whatsapp' | 'demo';

/** Apps that only run as their own web version, inside the desktop app. */
export type WebOnlyPlatform =
  | 'messenger'
  | 'instagram'
  | 'teams'
  | 'googlechat'
  | 'googlemessages'
  | 'linkedin'
  | 'x'
  | 'zalo'
  | 'element'
  | 'gmail'
  | 'outlook'
  | 'outlookwork'
  | 'yahoo'
  | 'proton'
  | 'icloud'
  /** Any other site, by its address. */
  | 'website';

export type Platform = ApiPlatform | WebOnlyPlatform;

export interface PlatformInfo {
  id: ApiPlatform;
  name: string;
  /** Brand colour used for badges. */
  color: string;
  description: string;
  /** False when the server is missing configuration for this platform. */
  available: boolean;
  unavailableReason?: string;
  /** Whether one workspace user can connect several accounts of this platform. */
  multiAccount: boolean;
}

export type AccountStatus = 'connecting' | 'connected' | 'disconnected' | 'auth_required' | 'error';

/**
 * api: the server talks to the platform itself and syncs full chats.
 * web: the platform's own web app runs in the desktop app, signed in like in a browser.
 */
export type AccountKind = 'api' | 'web';

/** Picture that stands for an account in the sidebar. */
export type AccountIcon =
  /** The chat app's own logo: the default where the account's own picture can't be shown. */
  | { type: 'app' }
  /**
   * The account's own profile picture from its chat app, with the app's logo when it has none.
   * The default for accounts connected through an API (see defaultAccountIcon).
   */
  | { type: 'avatar' }
  | { type: 'initials' }
  | { type: 'emoji'; value: string }
  /** A small picture as a data: URL. */
  | { type: 'image'; value: string };

/** Chat apps whose API gives the signed-in account's own profile picture. */
export const PROFILE_PICTURE_PLATFORMS: readonly Platform[] = ['telegram', 'whatsapp', 'discord', 'slack'];

/**
 * Whether AOChat can show the account's own profile picture. Only accounts connected through an
 * API can: for apps signed in on their own page, AOChat would have to read the page, which it never does.
 */
export function hasProfilePicture(account: { kind: AccountKind; platform: Platform }): boolean {
  return account.kind === 'api' && PROFILE_PICTURE_PLATFORMS.includes(account.platform);
}

/** The icon of an account whose user never chose one. */
export function defaultAccountIcon(account: { kind: AccountKind; platform: Platform }): AccountIcon {
  return hasProfilePicture(account) ? { type: 'avatar' } : { type: 'app' };
}

export interface AccountDTO {
  id: string;
  platform: Platform;
  kind: AccountKind;
  /** Address of a site the user added themselves, otherwise null. */
  webUrl: string | null;
  /** Label shown in the workspace. Defaults to the profile name. */
  displayName: string;
  /** Name reported by the platform. */
  profileName: string;
  username: string | null;
  externalId: string;
  status: AccountStatus;
  statusMessage: string | null;
  color: string | null;
  icon: AccountIcon;
  enabled: boolean;
  unreadCount: number;
  createdAt: number;
}

export type ChatType = 'private' | 'group' | 'channel' | 'bot';

export interface ChatDTO {
  id: string;
  accountId: string;
  platform: Platform;
  externalId: string;
  title: string;
  type: ChatType;
  unreadCount: number;
  lastMessageAt: number | null;
  lastMessagePreview: string | null;
  lastMessageSender: string | null;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  hasAvatar: boolean;
  canSend: boolean;
}

export type MediaKind =
  | 'photo'
  | 'video'
  | 'audio'
  | 'voice'
  | 'file'
  | 'sticker'
  | 'gif'
  | 'location'
  | 'contact'
  | 'poll'
  | 'other';

export interface MediaDTO {
  kind: MediaKind;
  name?: string | null;
  mime?: string | null;
  size?: number | null;
  /** Whether the server can stream the file via the media endpoint. */
  downloadable: boolean;
}

export type MessageStatus = 'pending' | 'sent' | 'read' | 'failed';

export interface ReplyRefDTO {
  externalId: string;
  senderName?: string | null;
  text?: string | null;
}

export interface MessageDTO {
  id: string;
  chatId: string;
  externalId: string;
  senderId: string | null;
  senderName: string | null;
  text: string;
  outgoing: boolean;
  timestamp: number;
  editedAt: number | null;
  status: MessageStatus;
  kind: 'text' | 'service';
  media: MediaDTO | null;
  replyTo: ReplyRefDTO | null;
}

export interface ContactDTO {
  id: string;
  accountId: string;
  platform: Platform;
  externalId: string;
  name: string;
  username: string | null;
  phone: string | null;
  notes: string;
  tags: string[];
  favorite: boolean;
  hasAvatar: boolean;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Account login flows. Each platform describes its sign-in as a series of
// steps; the web client renders whatever step the server sends back.
// ---------------------------------------------------------------------------

export interface LoginField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'tel' | 'number' | 'textarea';
  placeholder?: string;
  help?: string;
  required?: boolean;
  defaultValue?: string;
}

export type LoginStep =
  | {
      kind: 'form';
      title: string;
      description?: string;
      fields: LoginField[];
      submitLabel?: string;
      error?: string;
    }
  | { kind: 'qr'; title: string; description?: string; qrDataUrl: string; error?: string }
  | { kind: 'progress'; title: string; description?: string }
  | { kind: 'done'; accountId: string }
  | { kind: 'failed'; error: string };

export interface LoginSessionDTO {
  loginId: string;
  platform: Platform;
  step: LoginStep;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface NotificationSettings {
  /** In-app toast notifications. */
  enabled: boolean;
  /** Operating-system notifications through the browser. */
  desktop: boolean;
  sound: boolean;
  /** Show message text in notifications. */
  showPreview: boolean;
  /** Epoch ms until which notifications are silenced. */
  dndUntil: number | null;
}

export type ThemePreference = 'system' | 'light' | 'dark';

export const ACCENTS = ['indigo', 'blue', 'emerald', 'rose', 'amber'] as const;
export type Accent = (typeof ACCENTS)[number];

export type Density = 'comfortable' | 'compact';

export const SIDEBAR_SIZES = ['small', 'medium', 'large'] as const;
export type SidebarSize = (typeof SIDEBAR_SIZES)[number];

export interface UserSettings {
  notifications: NotificationSettings;
  theme: ThemePreference;
  accent: Accent;
  density: Density;
  /** Size of the icons in the account sidebar. */
  sidebarSize: SidebarSize;
}

export const DEFAULT_SETTINGS: UserSettings = {
  notifications: {
    enabled: true,
    desktop: false,
    sound: true,
    showPreview: true,
    dndUntil: null,
  },
  theme: 'system',
  accent: 'indigo',
  density: 'comfortable',
  sidebarSize: 'small',
};

// ---------------------------------------------------------------------------
// Realtime events (Socket.IO)
// ---------------------------------------------------------------------------

export interface NewMessageEvent {
  message: MessageDTO;
  chat: ChatDTO;
  /** True when the client should alert the user (incoming and not muted). */
  notify: boolean;
}

export interface ServerToClientEvents {
  'account:updated': (account: AccountDTO) => void;
  'account:removed': (payload: { id: string }) => void;
  /** The user put their accounts in a new order: every id of theirs, first to last. */
  'accounts:reordered': (payload: { ids: string[] }) => void;
  'chats:synced': (payload: { accountId: string }) => void;
  'chat:updated': (chat: ChatDTO) => void;
  'message:new': (payload: NewMessageEvent) => void;
  'message:updated': (message: MessageDTO) => void;
  'message:deleted': (payload: { chatId: string; ids: string[] }) => void;
  'login:update': (session: LoginSessionDTO) => void;
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ClientToServerEvents {}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MEDIA_LABELS: Record<MediaKind, string> = {
  photo: 'Photo',
  video: 'Video',
  audio: 'Audio',
  voice: 'Voice message',
  file: 'File',
  sticker: 'Sticker',
  gif: 'GIF',
  location: 'Location',
  contact: 'Contact',
  poll: 'Poll',
  other: 'Attachment',
};

export function mediaLabel(media: MediaDTO): string {
  if (media.kind === 'file' && media.name) return media.name;
  return MEDIA_LABELS[media.kind];
}

/** One-line summary of a message for chat lists and notifications. */
export function messagePreview(m: Pick<MessageDTO, 'text' | 'media'>): string {
  const text = m.text.replace(/\s+/g, ' ').trim();
  if (m.media) {
    const label = mediaLabel(m.media);
    return text ? `${label}: ${text}` : label;
  }
  return text;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
  details?: unknown;
}

// ---------------------------------------------------------------------------
// Workspace users (sign in / sign up)
// ---------------------------------------------------------------------------

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  createdAt: number;
}

export interface SessionDTO {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  userAgent: string | null;
  ip: string | null;
  current: boolean;
}

/** Someone who can sign in with a PIN on this computer (desktop app). */
export interface PinProfileDTO {
  userId: string;
  name: string;
  /** Too many wrong PINs; works again after signing in with the password. */
  blocked: boolean;
  /** The PIN is asked for every time the app starts. */
  atStart: boolean;
}

export interface AuthConfigDTO {
  signup: 'open' | 'first-user' | 'closed';
  signupAllowed: boolean;
  hasUsers: boolean;
}
