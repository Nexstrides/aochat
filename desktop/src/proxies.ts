import { app, net, safeStorage, session, type AuthInfo, type Session } from 'electron';
import { DEFAULT_PROXY_ID, isProxyHost, PROXY_TYPES, type AddressCheck, type ProxyCheck, type ProxyInfo, type ProxySettings, type ProxySource } from '@aochat/shared';
import { isAccountId, proxyErrorText, readTrace, sharedLogin } from './policy';
import { SocksRelay } from './socksRelay';
import type { DesktopState, StoredProxy } from './state';

/** Answers with the address a request came from, and its country. */
const CHECK_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
const CHECK_TIMEOUT_MS = 20_000;

type Proxy = Omit<ProxySettings, 'password'> & { password: string };

/** A proxy that a browser session uses right now. */
interface Route {
  proxy: Proxy;
  relay: SocksRelay | null;
  /** The address the browser itself connects to. */
  host: string;
  port: number;
  rejected: boolean;
}

/** Point a session at its proxy, and at nothing else: without the proxy it has no connection at all. */
async function openRoute(ses: Session, proxy: Proxy): Promise<Route> {
  const relay = proxy.type === 'socks5' && proxy.username ? new SocksRelay(proxy) : null;
  const host = relay ? '127.0.0.1' : proxy.host;
  const port = relay ? await relay.start() : proxy.port;
  await ses.setProxy({ mode: 'fixed_servers', proxyRules: `${relay ? 'http' : proxy.type}://${host}:${port}` });
  // The browser ignores rules it cannot read and would then connect directly.
  if (/DIRECT/i.test(await ses.resolveProxy('https://example.com/'))) {
    relay?.close();
    throw new Error('The proxy settings were not accepted.');
  }
  return { proxy, relay, host, port, rejected: false };
}

/** User name and password for the browser's next step towards the proxy, if it asks for the right one. */
function answer(route: Route, auth: AuthInfo): [string, string] | null {
  if (!auth.isProxy || auth.port !== route.port || auth.host.toLowerCase() !== route.host.toLowerCase().replace(/^\[|\]$/g, '')) return null;
  if (route.relay) return [route.relay.username, route.relay.password];
  return route.proxy.username ? [route.proxy.username, route.proxy.password] : null;
}

const refused = (route: Route) => route.rejected || Boolean(route.relay?.rejected);

/**
 * Open the check page through a session, without cookies, and answer with its text. A proxy that
 * asks for a sign-in gets the route's user name and password once; anything else that asks gets nothing.
 */
function askCheckPage(ses: Session, route: Route | null): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const request = net.request({ url: CHECK_URL, session: ses, credentials: 'omit', cache: 'no-store' });
    const timer = setTimeout(() => request.abort(), CHECK_TIMEOUT_MS);
    const fail = (err?: Error) => {
      clearTimeout(timer);
      reject(err ?? new Error('The request was given up'));
    };
    let asked = false;
    request.on('login', (auth, callback) => {
      const login = route && answer(route, auth);
      if (login && !asked) {
        asked = true;
        return callback(...login);
      }
      if (route && auth.isProxy) route.rejected = true;
      request.abort();
    });
    request.on('abort', () => fail());
    request.on('error', fail);
    request.on('response', (response) => {
      let body = '';
      response.on('data', (chunk) => (body = (body + String(chunk)).slice(0, 10_000)));
      response.on('end', () => {
        clearTimeout(timer);
        resolve(body);
      });
    });
    request.end();
  });
}

const info = ({ type, host, port, username, password }: StoredProxy): ProxyInfo => ({ type, host, port, username, hasPassword: Boolean(password) });

/**
 * The proxy of each account: saved, applied to its browser session, and signed in to.
 * An account connects through its own proxy, or else through the default proxy, or else,
 * when there is neither, through the computer's own connection.
 */
export class AccountProxies {
  private readonly routes = new Map<string, { ses: Session; route: Route }>();
  /** The last change of each account's session, so that changes happen one after the other. */
  private readonly changes = new Map<string, Promise<void>>();

  constructor(private readonly store: DesktopState) {
    app.on('login', (event, contents, details, auth, callback) => {
      const asking = [...this.routes.values()].filter(({ ses, route }) => (contents ? contents.session === ses : answer(route, auth)));
      // Some requests do not say which page they belong to. Never guess between accounts:
      // answer only when all of them would answer the same, as on the default proxy.
      const login = sharedLogin(asking.map(({ route }) => answer(route, auth)));
      if (!login) return;
      // Asked again for the same request: the answer was wrong.
      for (const { route } of asking) route.rejected = !details.firstAuthAttempt;
      if (!details.firstAuthAttempt) return;
      event.preventDefault();
      callback(...login);
    });
  }

  /** The account has a proxy of its own. */
  hasOwn(accountId: string): boolean {
    return accountId in this.store.data.proxies;
  }

  /** Which proxy the account connects through, or null for the computer's connection. */
  source(accountId: string): ProxySource | null {
    if (this.hasOwn(accountId)) return 'account';
    return this.store.data.defaultProxy ? 'default' : null;
  }

  /** The account connects only through a proxy, its own or the default one. */
  uses(accountId: string): boolean {
    return this.source(accountId) !== null;
  }

  private effective(accountId: string): StoredProxy | null {
    return this.store.data.proxies[accountId] ?? this.store.data.defaultProxy;
  }

  list(): Record<string, ProxyInfo> {
    return Object.fromEntries(Object.entries(this.store.data.proxies).map(([id, stored]) => [id, info(stored)]));
  }

  defaultInfo(): ProxyInfo | null {
    return this.store.data.defaultProxy && info(this.store.data.defaultProxy);
  }

  /** Save the proxy of an account, or remove it with null. Answers with what is wrong, or null. */
  save(accountId: string, input: unknown): string | null {
    const before = this.store.data.proxies[accountId];
    if (input === null && !before) return null;
    const problem = this.write(input, accountId, (stored) => {
      if (stored) this.store.data.proxies[accountId] = stored;
      else delete this.store.data.proxies[accountId];
    });
    if (problem) return problem;
    this.close(accountId);
    return null;
  }

  /**
   * Save the default proxy, or remove it with null. Answers with what is wrong, or null.
   * Accounts without a proxy of their own use it once they apply their proxy again.
   */
  saveDefault(input: unknown): string | null {
    if (input === null && !this.store.data.defaultProxy) return null;
    const problem = this.write(input, DEFAULT_PROXY_ID, (stored) => (this.store.data.defaultProxy = stored));
    if (problem) return problem;
    for (const accountId of [...this.routes.keys()]) if (!this.hasOwn(accountId)) this.close(accountId);
    return null;
  }

  /** Check, encrypt and write one proxy; put everything back when writing fails. */
  /** Every proxy with its password readable, for the encrypted sync package. */
  exportAll(): { proxies: Record<string, ProxySettings>; defaultProxy: ProxySettings | null } {
    const open = (stored: StoredProxy): ProxySettings => ({ ...stored, password: this.reveal(stored) });
    const proxies = Object.fromEntries(Object.entries(this.store.data.proxies).map(([id, stored]) => [id, open(stored)]));
    return { proxies, defaultProxy: this.store.data.defaultProxy ? open(this.store.data.defaultProxy) : null };
  }

  /** Replaces every proxy with these, and encrypts their passwords for this computer. Returns how many were refused. */
  importAll(data: { proxies?: Record<string, unknown>; defaultProxy?: unknown }): number {
    let refused = 0;
    this.store.data.proxies = {};
    this.store.data.defaultProxy = null;
    for (const [id, proxy] of Object.entries(data.proxies ?? {})) if (!isAccountId(id) || this.save(id, proxy)) refused++;
    if (data.defaultProxy && this.saveDefault(data.defaultProxy)) refused++;
    this.store.save();
    return refused;
  }

  private write(input: unknown, owner: string, put: (stored: StoredProxy | null) => void): string | null {
    const before = owner === DEFAULT_PROXY_ID ? this.store.data.defaultProxy : (this.store.data.proxies[owner] ?? null);
    let stored: StoredProxy | null = null;
    if (input !== null) {
      const proxy = this.read(input, owner);
      if (typeof proxy === 'string') return proxy;
      if (proxy.password && !safeStorage.isEncryptionAvailable()) return 'This computer cannot store the password safely, so the proxy was not saved.';
      stored = { ...proxy, password: proxy.password && safeStorage.encryptString(proxy.password).toString('base64') };
    }
    put(stored);
    if (!this.store.save()) {
      put(before);
      return 'The proxy could not be saved on this computer, so nothing was changed.';
    }
    return null;
  }

  /** Make a session use the account's proxy, or the computer's own settings. Call before it loads anything. */
  apply(ses: Session, accountId: string): Promise<void> {
    const before = this.changes.get(accountId);
    // Without a proxy now or before, the session already is as it should be.
    if (!before && !this.uses(accountId)) return Promise.resolve();
    const change = (before ?? Promise.resolve()).catch(() => undefined).then(() => this.applyNow(ses, accountId));
    this.changes.set(accountId, change);
    return change;
  }

  private async applyNow(ses: Session, accountId: string): Promise<void> {
    if (this.routes.get(accountId)?.ses === ses) return;
    const stored = this.effective(accountId);
    if (!stored) return ses.setProxy({ mode: 'system' });
    const route = await openRoute(ses, { ...stored, password: this.reveal(stored) });
    if (this.effective(accountId) !== stored) {
      // Changed in the meantime.
      route.relay?.close();
      return this.applyNow(ses, accountId);
    }
    this.close(accountId);
    this.routes.set(accountId, { ses, route });
  }

  /** What a failed page load means for an account with a proxy. Null when the proxy is not to blame. */
  explain(accountId: string, code: number): string | null {
    const route = this.routes.get(accountId)?.route;
    return route ? proxyErrorText(code, refused(route)) : null;
  }

  /** Ask a website which address it sees when called through the proxy. */
  async check(input: unknown, savedFor: string | null): Promise<ProxyCheck> {
    const proxy = this.read(input, savedFor);
    if (typeof proxy === 'string') return { error: proxy };
    // Lives in memory only and knows nothing about any account.
    const ses = session.fromPartition('proxy-check');
    let route: Route | null = null;
    try {
      // Nothing of an earlier check may make this one succeed.
      await ses.closeAllConnections();
      await ses.clearAuthCache();
      const opened = (route = await openRoute(ses, proxy));
      const { ip, country } = readTrace(await askCheckPage(ses, opened));
      if (!ip) return { error: refused(opened) ? proxyErrorText(-127, true)! : 'The proxy answered, but did not open the test page.' };
      return { ip, country };
    } catch {
      return { error: proxyErrorText(-130, Boolean(route && refused(route)))! };
    } finally {
      route?.relay?.close();
    }
  }

  /**
   * Ask the check page which address an account's pages connect from, through its own session and
   * so through exactly their route. With a proxy, nothing is sent unless that proxy is in place.
   */
  async checkAccount(ses: Session, accountId: string): Promise<AddressCheck> {
    const via = this.source(accountId) ?? 'direct';
    const result = (found: { ip?: string | null; country?: string | null; error?: string; proxyDown?: boolean }): AddressCheck => ({
      accountId,
      at: Date.now(),
      via,
      ip: found.ip ?? null,
      country: found.country ?? null,
      error: found.error ?? null,
      proxyDown: found.proxyDown ?? false,
    });
    let route: Route | null = null;
    // Put the account's current route in place first: the session may still have an older one.
    const applied = await this.apply(ses, accountId).then(
      () => true,
      () => false,
    );
    if (via === 'direct' && (!applied || this.source(accountId) !== null)) {
      return result({ error: 'The connection changed during the check. Try again in a moment.' });
    }
    if (via !== 'direct') {
      const entry = this.routes.get(accountId);
      // Without its proxy in place the session might connect directly, so it does not ask at all.
      if (!entry || entry.ses !== ses || this.source(accountId) !== via || /DIRECT/i.test(await ses.resolveProxy(CHECK_URL))) {
        return result({ error: 'The proxy is not in place yet, so nothing was sent. Try again in a moment.' });
      }
      route = entry.route;
    }
    try {
      const { ip, country } = readTrace(await askCheckPage(ses, route));
      if (ip) return result({ ip, country });
      if (route && refused(route)) return result({ error: proxyErrorText(-127, true)!, proxyDown: true });
      return result({ error: route ? 'The proxy answered, but did not open the check page.' : 'The check page gave no address.' });
    } catch {
      if (route) return result({ error: proxyErrorText(-130, refused(route))!, proxyDown: true });
      return result({ error: 'The check page could not be reached. Check the internet connection of this computer.' });
    }
  }

  /**
   * Checked settings with the password filled in, or what is wrong with them. A password left out
   * comes from the saved proxy of the account with that id, or of the default proxy.
   */
  private read(input: unknown, savedFor: string | null): Proxy | string {
    const p = input as Partial<Record<keyof ProxySettings, unknown>> | null;
    if (typeof p?.type !== 'string' || !Object.hasOwn(PROXY_TYPES, p.type)) return 'Choose the type of proxy.';
    if (typeof p.host !== 'string' || !isProxyHost(p.host)) return 'Enter the address of the proxy.';
    if (!Number.isInteger(p.port) || Number(p.port) < 1 || Number(p.port) > 65535) return 'Enter the port of the proxy.';
    const username = typeof p.username === 'string' ? p.username.slice(0, 255) : '';
    const saved = savedFor === DEFAULT_PROXY_ID ? this.store.data.defaultProxy : savedFor ? this.store.data.proxies[savedFor] : undefined;
    const password = typeof p.password === 'string' ? p.password.slice(0, 255) : saved ? this.reveal(saved) : '';
    return { type: p.type as Proxy['type'], host: p.host, port: Number(p.port), username, password: username ? password : '' };
  }

  private reveal(stored: StoredProxy): string {
    try {
      return stored.password && safeStorage.decryptString(Buffer.from(stored.password, 'base64'));
    } catch {
      // Saved by another Windows account. The proxy will refuse it, and the user can enter it again.
      return '';
    }
  }

  private close(accountId: string): void {
    this.routes.get(accountId)?.route.relay?.close();
    this.routes.delete(accountId);
  }
}
