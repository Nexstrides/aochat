import type { Platform, ThemePreference } from './index';
import type { SyncResult, SyncView } from './sync';

// ---------------------------------------------------------------------------
// Browser sign-in: accounts that run the chat app's own web version inside the
// desktop app, so people sign in exactly as they would in a browser.
// ---------------------------------------------------------------------------

export interface WebAppInfo {
  name: string;
  kind: 'chat' | 'mail';
  /** Page opened for the account. Shows the sign-in page until the user signs in. */
  url: string;
  /** Hosts that belong to the app itself; subdomains are included. Only they can post to the inbox. */
  hosts: string[];
  /** Paths that are the app, on hosts that also serve other pages. Everything else opens in the browser. */
  paths?: RegExp;
  /** How people sign in, shown while they pick an app. */
  signIn: string;
  /** What to switch on inside the app, when it raises no alerts until asked to. */
  alerts?: string;
}

const MICROSOFT_MAIL = ['outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'];
const OUTLOOK_ALERTS = 'In Outlook, open Settings, then General, then Notifications, and turn on desktop notifications.';

/** Apps with a web version people can sign in to, in the order they are offered. */
export const WEB_APPS: Partial<Record<Platform, WebAppInfo>> = {
  telegram: {
    name: 'Telegram',
    kind: 'chat',
    url: 'https://web.telegram.org/a/',
    hosts: ['web.telegram.org'],
    signIn: 'QR code or phone number',
  },
  whatsapp: {
    name: 'WhatsApp',
    kind: 'chat',
    url: 'https://web.whatsapp.com/',
    hosts: ['web.whatsapp.com'],
    signIn: 'QR code from your phone',
  },
  discord: {
    name: 'Discord',
    kind: 'chat',
    url: 'https://discord.com/app',
    hosts: ['discord.com'],
    paths: /^\/(app|channels|login|register)\b/,
    signIn: 'Email and password, or QR code',
  },
  slack: {
    name: 'Slack',
    kind: 'chat',
    url: 'https://app.slack.com/client',
    hosts: ['slack.com'],
    signIn: 'Work email',
  },
  messenger: {
    name: 'Messenger',
    kind: 'chat',
    url: 'https://www.facebook.com/messages/',
    hosts: ['facebook.com'],
    paths: /^\/(messages|login|checkpoint|two_step_verification|two_factor|recover|cookie)\b/,
    signIn: 'Facebook account',
  },
  instagram: {
    name: 'Instagram',
    kind: 'chat',
    url: 'https://www.instagram.com/direct/inbox/',
    hosts: ['instagram.com'],
    paths: /^\/(direct|accounts|challenge|auth_platform|consent)\b/,
    signIn: 'Instagram or Facebook account',
  },
  teams: {
    name: 'Microsoft Teams',
    kind: 'chat',
    url: 'https://teams.microsoft.com/v2/',
    hosts: ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'],
    signIn: 'Microsoft account',
  },
  googlechat: {
    name: 'Google Chat',
    kind: 'chat',
    url: 'https://accounts.google.com/ServiceLogin?continue=https://chat.google.com/',
    hosts: ['chat.google.com', 'mail.google.com'],
    signIn: 'Google account',
  },
  googlemessages: {
    name: 'Google Messages',
    kind: 'chat',
    url: 'https://messages.google.com/web/',
    hosts: ['messages.google.com'],
    signIn: 'Google account on your phone',
  },
  linkedin: {
    name: 'LinkedIn',
    kind: 'chat',
    url: 'https://www.linkedin.com/messaging/',
    hosts: ['linkedin.com'],
    paths: /^\/(messaging|login|uas|checkpoint|authwall)\b/,
    signIn: 'LinkedIn account',
  },
  x: {
    name: 'X',
    kind: 'chat',
    url: 'https://x.com/messages',
    hosts: ['x.com'],
    paths: /^\/(messages|i|login|account|home)\b/,
    signIn: 'X account',
  },
  zalo: {
    name: 'Zalo',
    kind: 'chat',
    url: 'https://chat.zalo.me/',
    hosts: ['chat.zalo.me'],
    signIn: 'QR code or phone number',
  },
  element: {
    name: 'Element',
    kind: 'chat',
    url: 'https://app.element.io/',
    hosts: ['app.element.io'],
    signIn: 'Matrix account',
  },
  gmail: {
    name: 'Gmail',
    kind: 'mail',
    url: 'https://mail.google.com/mail/',
    hosts: ['mail.google.com'],
    signIn: 'Google account',
    alerts: 'In Gmail, open Settings, then See all settings, and turn on New mail notifications under Desktop notifications.',
  },
  outlook: {
    name: 'Outlook.com',
    kind: 'mail',
    url: 'https://login.live.com/login.srf?wa=wsignin1.0&wreply=https://outlook.live.com/mail/',
    hosts: MICROSOFT_MAIL,
    signIn: 'Outlook.com, Hotmail or Live',
    alerts: OUTLOOK_ALERTS,
  },
  outlookwork: {
    name: 'Outlook for work',
    kind: 'mail',
    url: 'https://outlook.office.com/mail/',
    hosts: MICROSOFT_MAIL,
    signIn: 'Work or school account',
    alerts: OUTLOOK_ALERTS,
  },
  yahoo: {
    name: 'Yahoo Mail',
    kind: 'mail',
    url: 'https://mail.yahoo.com/',
    hosts: ['mail.yahoo.com'],
    signIn: 'Yahoo account',
  },
  proton: {
    name: 'Proton Mail',
    kind: 'mail',
    url: 'https://mail.proton.me/',
    hosts: ['mail.proton.me'],
    signIn: 'Proton account',
  },
  icloud: {
    name: 'iCloud Mail',
    kind: 'mail',
    url: 'https://www.icloud.com/mail/',
    hosts: ['icloud.com'],
    signIn: 'Apple Account',
  },
};

/** Address of a site the user adds themselves, tidied up, or null when it cannot be used. */
export function websiteUrl(input: string): string | null {
  const text = input.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]+:\d/.test(text) ? text : `https://${text}`);
    if (u.protocol !== 'https:' || u.username || u.password || !/^[^.]+(\.[^.]+)+$/.test(u.hostname)) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** The web app behind an account: one from the list, or the user's own website. */
export function webAppOf(account: { platform: Platform; webUrl?: string | null }): WebAppInfo | undefined {
  if (account.platform !== 'website') return WEB_APPS[account.platform];
  const url = websiteUrl(account.webUrl ?? '');
  if (!url) return undefined;
  const host = new URL(url).hostname.replace(/^www\./, '');
  return { name: host, kind: 'chat', url, hosts: [host], signIn: '' };
}

export function hostMatches(host: string, hosts: string[]): boolean {
  const h = host.toLowerCase();
  return hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

// ---------------------------------------------------------------------------
// Proxies: an account can connect through a server of the user's choice
// ---------------------------------------------------------------------------

export const PROXY_TYPES = { http: 'HTTP', https: 'HTTPS', socks5: 'SOCKS5' } as const;
export type ProxyType = keyof typeof PROXY_TYPES;

export interface ProxySettings {
  type: ProxyType;
  host: string;
  port: number;
  /** Empty when the proxy needs no sign-in. */
  username: string;
  /** Null keeps the password that is already saved. */
  password: string | null;
}

/** What the workspace page gets to know about a saved proxy. The password stays in the shell. */
export type ProxyInfo = Omit<ProxySettings, 'password'> & { hasPassword: boolean };

/**
 * Which proxy an account connects through: its own, or the default proxy of the app,
 * which every account without its own uses.
 */
export type ProxySource = 'account' | 'default';

/** Stands for the default proxy where the id of an account is asked for. */
export const DEFAULT_PROXY_ID = 'default';

export type ProxyCheck = { ip: string; country: string | null; error?: undefined } | { error: string };

/** How an account connects: through its own proxy, the default proxy, or the computer's own connection. */
export type ConnectionRoute = ProxySource | 'direct';

/** The address an account's own browser session connects from, as the check page saw it. */
export interface AddressCheck {
  accountId: string;
  /** When the check finished. */
  at: number;
  via: ConnectionRoute;
  /** Null when the check got no answer: see error. */
  ip: string | null;
  /** Two-letter country code, when the check page gives one. */
  country: string | null;
  error: string | null;
  /** The proxy failed, so the account has no connection at all, and nothing was sent past it. */
  proxyDown: boolean;
}

/** Only names and addresses: anything else could change the meaning of the browser's proxy rules. */
export function isProxyHost(host: string): boolean {
  return host.length <= 253 && (/^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/i.test(host) || /^\[[0-9a-f:.]+\]$/i.test(host));
}

/**
 * Read a proxy in any of the ways providers write it: host:port,
 * host:port:user:password, user:password@host:port, or an address such as
 * socks5://user:password@host:port. Null when it is none of these.
 */
export function parseProxy(text: string, type: ProxyType = 'http'): ProxySettings | null {
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const [, scheme, rest = ''] = /^(?:([a-z0-9]+):\/\/)?(.*?)\/?$/i.exec(text.trim()) ?? [];
  const name = scheme?.toLowerCase().replace(/^socks5?h?$/, 'socks5');
  if (name && !Object.hasOwn(PROXY_TYPES, name)) return null;
  // user:password@host:port. The address is after the last "@": a host never has one.
  const at = rest.lastIndexOf('@');
  const address = at < 0 ? null : /^(\[[^\]]+\]|[^:@]+):(\d{1,5})$/.exec(rest.slice(at + 1));
  const login = rest.slice(0, at);
  const colon = login.indexOf(':');
  const first = address && [address[1], address[2], decode(colon < 0 ? login : login.slice(0, colon)), decode(colon < 0 ? '' : login.slice(colon + 1))];
  const last = first ? null : /^(\[[^\]]+\]|[^:]+):(\d{1,5})(?::([^:]*):(.*))?$/.exec(rest);
  const [host, digits, username, password] = first ?? last?.slice(1) ?? [];
  const port = Number(digits);
  if (!host || !isProxyHost(host) || port < 1 || port > 65535) return null;
  return { type: (name as ProxyType | undefined) ?? type, host, port, username: username ?? '', password: password ?? '' };
}

// ---------------------------------------------------------------------------
// Bridge between the workspace UI and the desktop shell (window.aochatDesktop)
// ---------------------------------------------------------------------------

export type WebViewStatus = 'loading' | 'ready' | 'error';

/** Live state of one browser-based account. */
export interface WebViewState {
  accountId: string;
  status: WebViewStatus;
  error: string | null;
  /** The page is still fetching things, even if part of it already shows. */
  busy: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Unread count reported by the web app, or null when it has not reported one. */
  unread: number | null;
  /** The web app signals activity without giving a number. */
  attention: boolean;
  /** The proxy the account connects through, and only through; null when it uses the computer's connection. */
  proxy: ProxySource | null;
}

export interface WebNotification {
  accountId: string;
  /** Identifies the notification inside the web app, so a click can be passed on. */
  notificationId: string;
  title: string;
  body: string;
}

export interface WebAccountRef {
  id: string;
  platform: Platform;
  name: string;
  /** Address of a site the user added themselves. */
  webUrl?: string | null;
}

export interface ViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type WebCommand = 'back' | 'forward' | 'reload' | 'home';

export interface DesktopSettings {
  /** Keep running in the tray when the window is closed, so messages still arrive. */
  closeToTray: boolean;
  openAtLogin: boolean;
}

export interface DesktopNotification {
  title: string;
  body: string;
  chatId?: string;
  /** The account it is about. Not shown while that account is open in front of the user. */
  accountId?: string;
}

/** Actions from the app menu, tray or a notification that the workspace UI carries out. */
export type DesktopAction =
  | { type: 'open-chat'; chatId: string }
  | { type: 'open-account'; accountId: string }
  | { type: 'palette' }
  | { type: 'all-chats' }
  | { type: 'account'; index: number }
  | { type: 'add-account' }
  | { type: 'settings' };

export interface DesktopEvents {
  'web-state': WebViewState;
  'web-notification': WebNotification;
  action: DesktopAction;
  'sync-state': SyncView;
  'update-state': UpdateView;
}

/** A newer AOChat on nexstrides.org/downloads, with what CHANGELOG.md says about it. */
export interface UpdateOffer {
  version: string;
  /** The changelog's items for that version, as plain text. */
  notes: string[];
}

/** In-app updates: what the app knows about newer versions, and what it is doing about one. */
export interface UpdateView {
  /** False where AOChat does not update itself, such as a local build. */
  supported: boolean;
  /** The version running now. */
  current: string;
  checking: boolean;
  /** When AOChat last heard from nexstrides.org about the newest version. */
  checkedAt: number | null;
  /** A version newer than this one, or null. */
  available: UpdateOffer | null;
  /** Show the notice about `available`: the person has not skipped that version or chosen Later. */
  notice: boolean;
  /** The version the person chose to skip. */
  skipped: string | null;
  /** Percent of the download, while Update now runs; otherwise null. */
  downloading: number | null;
  /** The download matched its checksum and AOChat is restarting into the new version. */
  installing: boolean;
  /** What went wrong with the last check, download or install. */
  error: string | null;
}

/**
 * Updates from nexstrides.org/downloads. AOChat looks for a newer version at start and every
 * few hours, and installs one only when the person chooses Update now.
 */
export interface DesktopUpdates {
  view(): Promise<UpdateView>;
  /** Asks nexstrides.org now, as the Check for updates button does. */
  check(): Promise<UpdateView>;
  /** Downloads the available version, checks it against its checksum, then restarts into it. */
  install(): Promise<UpdateView>;
  /** Hides the notice until AOChat starts again, or a newer version comes out. */
  later(): Promise<UpdateView>;
  /** Hides the notice about this version for good. A newer one shows again. */
  skip(): Promise<UpdateView>;
}

/**
 * Account sync: moves this computer's accounts to another one through an end-to-end encrypted
 * sync server. Upload and restore restart the app, which packs or unpacks before anything opens.
 */
export interface DesktopSync {
  view(): Promise<SyncView>;
  /** Asks the server for the latest state. */
  refresh(): Promise<SyncView>;
  /** Another sync server, or null for the default. Only while signed out. */
  setServer(address: string | null): Promise<SyncResult>;
  /** Makes a sync account. The result has the recovery code, shown once. */
  signUp(email: string, password: string): Promise<SyncResult>;
  signIn(email: string, password: string): Promise<SyncResult>;
  /** Signs in with the recovery code and sets a new password. */
  recover(email: string, recoveryCode: string, newPassword: string): Promise<SyncResult>;
  changePassword(current: string, next: string): Promise<SyncResult>;
  /** Restarts the app to pack the accounts, then uploads them. */
  upload(): Promise<SyncResult>;
  /** Uploads what was packed, after an upload that did not work. */
  retryUpload(): Promise<SyncResult>;
  /** Downloads the accounts, then restarts the app to put them in place. The other computer signs them out. */
  restore(): Promise<SyncResult>;
  /** Signs this computer out of sync. Its accounts stay. */
  signOut(): Promise<SyncResult>;
  /** Deletes the sync account and everything synced from the server. */
  deleteData(password: string): Promise<SyncResult>;
  /** Hides the notice about a move or a restore. */
  dismiss(): Promise<SyncView>;
}

export interface DesktopBridge {
  version: string;
  platform: string;
  web: {
    /** Run exactly these accounts: start missing ones, stop the rest. Returns their current state. */
    sync(accounts: WebAccountRef[]): Promise<WebViewState[]>;
    show(accountId: string, bounds: ViewBounds): void;
    hide(): void;
    /** Image of the account's page, shown in its place while a dialog is open. */
    snapshot(accountId: string): Promise<string | null>;
    command(accountId: string, command: WebCommand): void;
    /** Erase the account's sign-in and all its browser data from this computer. */
    forget(accountId: string): Promise<void>;
    openNotification(accountId: string, notificationId: string): void;
    /** The proxy of each account that has one of its own. */
    proxies(): Promise<Record<string, ProxyInfo>>;
    /**
     * Connect an account through a proxy of its own, or with null through the default proxy again
     * (or directly, when there is none). Answers with what is wrong, or null.
     */
    setProxy(accountId: string, proxy: ProxySettings | null): Promise<string | null>;
    /** The proxy every account without its own connects through, or null. */
    defaultProxy(): Promise<ProxyInfo | null>;
    /** Set the default proxy, or remove it with null. Answers with what is wrong, or null. */
    setDefaultProxy(proxy: ProxySettings | null): Promise<string | null>;
    /**
     * Find out which address other sites see through a proxy. A saved password comes from the
     * account with that id, or from the default proxy with DEFAULT_PROXY_ID.
     */
    checkProxy(proxy: ProxySettings, savedFor: string | null): Promise<ProxyCheck>;
    /**
     * Find out which address a running account's own pages connect from, through exactly the
     * route they use. Null when the account is not running in this window.
     */
    checkAddress(accountId: string): Promise<AddressCheck | null>;
    /** Silence sounds from accounts that are not on screen. */
    setQuiet(quiet: boolean): void;
  };
  notify(notification: DesktopNotification): void;
  /** Show a sample notification and report what the operating system did with it. */
  testNotification(): Promise<{ shown: boolean; error: string | null }>;
  setBadge(badge: { count: number; attention: boolean; icon: string | null }): void;
  setTheme(theme: ThemePreference): void;
  getSettings(): Promise<DesktopSettings>;
  setSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings>;
  sync: DesktopSync;
  updates: DesktopUpdates;
  on<K extends keyof DesktopEvents>(event: K, listener: (payload: DesktopEvents[K]) => void): () => void;
}
