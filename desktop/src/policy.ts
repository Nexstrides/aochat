/**
 * Decisions the shell makes about web apps, kept free of Electron so they can
 * be tested directly.
 */
import { hostMatches, webAppOf, type Platform } from '@aochat/shared';

/** What decides which web app an account runs. */
export interface AppRef {
  platform: Platform;
  webUrl?: string | null;
}

// ---- Unread counts ----------------------------------------------------------

export interface TitleUnread {
  count: number;
  /** Something is unread, but the app gives no number. */
  attention: boolean;
}

const number = (digits: string) => Number(digits.replace(/\D/g, ''));

/** Read the unread count a web app puts in its page title. Null when this title does not say. */
export function parseTitle(title: string, account?: AppRef, pageUrl = ''): TitleUnread | null {
  const t = title.replace(/[\u200b-\u200f\ufeff]/g, '').trim();
  const app = account && webAppOf(account);

  if (account?.platform === 'gmail') {
    // "Inbox (1,204) - ada@example.com - Gmail", in any language. Other folders and open mails do not say.
    if (!/(?:\/mail\/u\/\d+\/|#inbox(?:\/p\d+)?)$/.test(pageUrl) || !/ - \S+@\S+/.test(t)) return null;
    const m = /\((\d[\d.,\s]*)\) - \S+@\S+/.exec(t);
    return { count: m ? number(m[1]!) : 0, attention: false };
  }

  const m =
    // "(3) WhatsApp", "(12) Discord | #general", "(245 unread) - Ada - Yahoo Mail"
    /^\((\d[\d.,]*)\+?(?: unread)?\)/i.exec(t) ??
    // "3 notifications", "1 new message"
    /^(\d+)\+? (?:new |unread )?(?:notifications?|messages?)\b/i.exec(t) ??
    // "general (Channel) - Acme - 2 new items - Slack"
    / - (\d+)\+? new items?\b/i.exec(t) ??
    // "Telegram (3)"
    (app && t.toLowerCase().startsWith(app.name.toLowerCase()) ? /^[^(]*\((\d+)\+?\)$/.exec(t) : null);
  if (m) return { count: number(m[1]!), attention: false };
  return { count: 0, attention: /^[•●*!]\s/.test(t) };
}

// ---- Links and pop-ups --------------------------------------------------------

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Links that may be handed to the operating system. Never file:, custom schemes and the like. */
export function canOpenExternally(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && ['https:', 'http:', 'mailto:', 'tel:'].includes(u.protocol);
}

/** Whether a page belongs to the account's web app, over HTTPS. */
export function isAppPage(account: AppRef, url: string): boolean {
  const u = parseUrl(url);
  const app = webAppOf(account);
  return Boolean(u && app && u.protocol === 'https:' && hostMatches(u.hostname, app.hosts));
}

/** Pages that are the app itself rather than the rest of its website (help, blog, legal). */
function isWorkspacePage(account: AppRef, url: URL): boolean {
  if (account.platform === 'slack') {
    return url.hostname === 'app.slack.com' || /^\/(client|ssb|signin|checkcookie|z-app|sso|openid)\b/.test(url.pathname);
  }
  const paths = webAppOf(account)?.paths;
  return !paths || paths.test(url.pathname);
}

export type WindowOpenDecision =
  /** Replace the page inside the account's own view. */
  | 'same-view'
  /** A small window sharing the account's session, used by "Continue with Google" and similar. */
  | 'popup'
  /** The user's normal browser. */
  | 'external'
  | 'deny';

export function decideWindowOpen(account: AppRef, url: string, disposition: string): WindowOpenDecision {
  const sized = disposition === 'new-window';
  if (url === '' || url === 'about:blank') return sized ? 'popup' : 'deny';
  const u = parseUrl(url);
  if (!u) return 'deny';
  if (isAppPage(account, url) && isWorkspacePage(account, u)) return sized ? 'popup' : 'same-view';
  if (sized && u.protocol === 'https:') return 'popup';
  return canOpenExternally(url) ? 'external' : 'deny';
}

// ---- Identity -------------------------------------------------------------------

/** The browser identity of the Chromium inside, without the app's own product tokens. */
export function browserUserAgent(defaultAgent: string): string {
  return defaultAgent.replace(/ (?!(?:Mozilla|AppleWebKit|Chrome|Safari)\/)\S+\/\S+/g, '');
}

/**
 * Google refuses sign-in from a browser that hides what it is, so its pages
 * must see the app's real identity.
 */
export function needsRealIdentity(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && u.protocol === 'https:' && u.hostname === 'accounts.google.com';
}

/** Account ids become folder names, so accept nothing but the ids the server makes. */
export function isAccountId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
}

/**
 * The user name and password to give a proxy that asks without saying which account it asks for.
 * Only when every account it could be asking for would answer the same, as accounts on the
 * default proxy do. Otherwise null: never guess between accounts.
 */
export function sharedLogin(logins: ReadonlyArray<readonly [string, string] | null>): [string, string] | null {
  const first = logins[0];
  if (!first || logins.some((l) => !l || l[0] !== first[0] || l[1] !== first[1])) return null;
  return [first[0], first[1]];
}

/** The address and country in the answer of the check page, which lists them as "ip=…" and "loc=…" lines. */
export function readTrace(text: string): { ip: string | null; country: string | null } {
  const ip = /^ip=([0-9a-f.:]+)$/im.exec(text)?.[1] ?? null;
  return { ip, country: ip ? (/^loc=([A-Z]{2})$/m.exec(text)?.[1] ?? null) : null };
}

/** Plain-language reason when the proxy an account connects through is what failed, otherwise null. */
export function proxyErrorText(code: number, rejected: boolean): string | null {
  // Every net error about reaching, signing in to or going through a proxy.
  if (![-21, -100, -101, -102, -105, -106, -111, -115, -118, -120, -121, -127, -130, -131, -136, -137, -140].includes(code)) return null;
  return rejected ? 'The proxy did not accept the user name or password.' : 'There was no connection through the proxy. Check that it is running and that its address and type are right.';
}

/** Plain-language reason for a page that did not load. */
export function loadErrorText(code: number, description: string): string {
  if (code === -106 || code === -105 || code === -21 || code === -137) return 'No internet connection.';
  if (code === -130 || code === -111 || code === -115 || code === -336) return 'The network proxy on this computer refused the connection.';
  if (code === -118 || code === -7) return 'The connection timed out.';
  if (code <= -200 && code > -300) return 'The connection is not secure, so the page was blocked.';
  return `The page could not be loaded (${description || code}).`;
}
