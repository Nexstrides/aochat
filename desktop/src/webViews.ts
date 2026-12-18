import {
  app,
  dialog,
  ipcMain,
  powerMonitor,
  session,
  shell,
  WebContentsView,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  hostMatches,
  webAppOf,
  type AddressCheck,
  type ViewBounds,
  type WebAccountRef,
  type WebCommand,
  type WebNotification,
  type WebViewState,
} from '@aochat/shared';
import { attachContextMenu } from './contextMenu';
import { browserUserAgent, canOpenExternally, decideWindowOpen, isAccountId, isAppPage, loadErrorText, needsRealIdentity, parseTitle } from './policy';
import type { AccountProxies } from './proxies';
import type { DesktopState } from './state';

/** Starting every account at once makes the first seconds sluggish, so space them out. */
const START_GAP_MS = 1200;
const RETRY_MS = [5_000, 15_000, 30_000, 60_000];
/** Some apps flash "3 notifications" in the title; keep the count steady between flashes. */
const UNREAD_SETTLE_MS = 4_000;

/** Alerts kept so that a click can still be passed on to the app. */
const KEEP_ALERTS = 100;

const ALWAYS_ALLOWED = new Set(['notifications', 'fullscreen', 'clipboard-sanitized-write', 'persistent-storage', 'pointerLock']);

/** A notification raised through an app's service worker. */
export interface WorkerAlert {
  title: string;
  body: string;
  tag: string;
  /** The app's own data for the click, as JSON. */
  data: string;
}

interface View {
  ref: WebAccountRef;
  view: WebContentsView;
  state: WebViewState;
  retries: number;
  retryTimer: NodeJS.Timeout | null;
  unreadTimer: NodeJS.Timeout | null;
  /** The app reports its count through the badge API, which beats reading the title. */
  badgeApi: boolean;
  started: boolean;
  /** Alerts whose clicks go to the service worker with this scope. */
  workerAlerts: Map<string, { scope: string; alert: WorkerAlert }>;
}

export interface WebViewEvents {
  state(state: WebViewState): void;
  notification(notification: WebNotification): void;
}

const partitionName = (accountId: string) => `web-${accountId}`;

/**
 * One isolated browser session per account, each running the chat app's own
 * web version. Accounts keep running while hidden so messages still arrive.
 */
export class WebViews {
  private readonly views = new Map<string, View>();
  private active: string | null = null;
  /** Account whose page is showing something, such as a video, full screen. */
  private fullScreen: string | null = null;
  private bounds: Electron.Rectangle = { x: 0, y: 0, width: 1000, height: 700 };
  private quiet = false;
  private startQueue: Promise<void> = Promise.resolve();
  private alertSequence = 0;
  /** Service workers currently known per account, referenced so their listeners stay alive. */
  private readonly workers = new Map<string, Map<number, Electron.ServiceWorkerMain>>();

  constructor(
    private readonly win: BrowserWindow,
    private readonly store: DesktopState,
    private readonly proxies: AccountProxies,
    private readonly preload: string,
    private readonly workerPreload: string,
    private readonly events: WebViewEvents,
  ) {
    ipcMain.on('web:notification', (event, payload: unknown) => {
      const v = this.fromAppPage(event.sender, event.senderFrame?.url);
      const n = payload as { id?: unknown; title?: unknown; body?: unknown } | null;
      if (!v || typeof n?.id !== 'string' || typeof n.title !== 'string') return;
      this.events.notification({
        accountId: v.ref.id,
        notificationId: n.id.slice(0, 64),
        title: n.title.slice(0, 200),
        body: typeof n.body === 'string' ? n.body.slice(0, 4000) : '',
      });
    });
    ipcMain.on('web:notification-for-worker', (event, scope: unknown, alert: unknown) => {
      const v = this.fromAppPage(event.sender, event.senderFrame?.url);
      if (v && typeof scope === 'string') this.workerAlert(v, scope, alert);
    });
    ipcMain.on('web:badge', (event, count: unknown) => {
      const v = this.fromAppPage(event.sender, event.senderFrame?.url);
      if (v) this.badge(v, count);
    });
    powerMonitor.on('resume', () => {
      for (const v of this.views.values()) if (v.state.status === 'error') this.load(v);
    });
  }

  /** The account a message came from, but only while its view shows the real app. */
  private fromAppPage(wc: WebContents, url: string | undefined): View | undefined {
    for (const v of this.views.values()) {
      if (v.view.webContents === wc) return url && isAppPage(v.ref, url) ? v : undefined;
    }
    return undefined;
  }

  // ---- Lifecycle --------------------------------------------------------------

  sync(refs: WebAccountRef[]): WebViewState[] {
    const wanted = new Map(
      refs
        .filter((r) => isAccountId(r?.id) && webAppOf(r))
        .map((r) => [r.id, { id: r.id, platform: r.platform, name: String(r.name).slice(0, 80), webUrl: r.webUrl ? String(r.webUrl) : null }]),
    );
    for (const id of [...this.views.keys()]) if (!wanted.has(id)) this.destroy(id);
    for (const ref of wanted.values()) {
      const existing = this.views.get(ref.id);
      if (existing) existing.ref = ref;
      else this.create(ref);
    }
    return [...this.views.values()].map((v) => v.state);
  }

  private create(ref: WebAccountRef): void {
    const ses = session.fromPartition(`persist:${partitionName(ref.id)}`);
    this.configureSession(ses, ref);

    const view = new WebContentsView({
      webPreferences: { session: ses, preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, focusOnNavigation: false },
    });
    const v: View = {
      ref,
      view,
      state: { accountId: ref.id, status: 'loading', error: null, busy: false, canGoBack: false, canGoForward: false, unread: null, attention: false, proxy: this.proxies.source(ref.id) },
      retries: 0,
      retryTimer: null,
      unreadTimer: null,
      badgeApi: false,
      started: false,
      workerAlerts: new Map(),
    };
    this.views.set(ref.id, v);
    view.setBounds(this.bounds);
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    this.wire(v);
    this.applyQuiet(v);

    this.startQueue = this.startQueue.then(async () => {
      // Opening an account starts it right away, so it may be running by now.
      if (this.views.get(ref.id) !== v || v.started) return;
      this.load(v);
      await new Promise((resolve) => setTimeout(resolve, START_GAP_MS));
    });
  }

  private wire(v: View): void {
    const wc = v.view.webContents;
    attachContextMenu(wc);
    this.guardWindow(wc, v, (url) => void wc.loadURL(url));

    wc.on('did-start-loading', () => this.patch(v, { busy: true }));
    wc.on('did-stop-loading', () => this.patch(v, { busy: false }));
    const navigated = () => {
      this.patch(v, { canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward() });
    };
    wc.on('did-navigate', navigated);
    wc.on('did-navigate-in-page', navigated);
    wc.on('dom-ready', () => {
      if (v.state.status === 'error') return;
      v.retries = 0;
      this.patch(v, { status: 'ready', error: null });
    });
    wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
      // -3 is a navigation that another one replaced.
      if (isMainFrame && code !== -3) this.fail(v, this.proxies.explain(v.ref.id, code) ?? loadErrorText(code, description));
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason !== 'clean-exit') this.fail(v, 'The page stopped unexpectedly.');
    });
    wc.on('page-title-updated', (_e, title) => {
      if (v.badgeApi || !isAppPage(v.ref, wc.getURL())) return;
      const unread = parseTitle(title, v.ref, wc.getURL());
      if (unread) this.setUnread(v, unread.count, unread.attention);
    });
    // Drafts are saved by the apps themselves; never let a page block a reload.
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    wc.on('enter-html-full-screen', () => {
      this.fullScreen = v.ref.id;
      this.place(v);
    });
    wc.on('leave-html-full-screen', () => {
      this.fullScreen = null;
      this.place(v);
    });
  }

  /** Keep links, pop-ups and custom-scheme redirects of a page in the right place. */
  private guardWindow(wc: WebContents, v: View, openHere: (url: string) => void): void {
    this.guardAddress(wc, v.ref.id);
    const usual = wc.session.getUserAgent();
    /** Pages that need the app's real identity are loaded again with it. */
    const reveal = (url: string) => {
      if (!needsRealIdentity(url) || wc.getUserAgent() === app.userAgentFallback) return false;
      wc.setUserAgent(app.userAgentFallback);
      wc.loadURL(url).catch(() => undefined);
      return true;
    };
    wc.on('will-navigate', (details) => {
      if (details.url.startsWith('https://') || details.url === 'about:blank') {
        if (reveal(details.url)) details.preventDefault();
        return;
      }
      details.preventDefault();
      if (canOpenExternally(details.url)) void shell.openExternal(details.url);
    });
    wc.on('will-redirect', (details) => {
      if (details.isMainFrame && reveal(details.url)) details.preventDefault();
    });
    wc.on('did-navigate', (_e, url) => {
      if (!needsRealIdentity(url) && wc.getUserAgent() !== usual) wc.setUserAgent(usual);
    });
    wc.setWindowOpenHandler(({ url, disposition }) => {
      switch (decideWindowOpen(v.ref, url, disposition)) {
        case 'same-view':
          openHere(url);
          return { action: 'deny' };
        case 'popup': {
          const options: BrowserWindowConstructorOptions = {
            parent: this.win,
            autoHideMenuBar: true,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: undefined },
          };
          return { action: 'allow', overrideBrowserWindowOptions: options };
        }
        case 'external':
          void shell.openExternal(url);
          return { action: 'deny' };
        default:
          return { action: 'deny' };
      }
    });
    wc.on('did-create-window', (child, { url: first }) => {
      child.removeMenu();
      attachContextMenu(child.webContents);
      this.guardWindow(child.webContents, v, (url) => {
        openHere(url);
        child.close();
      });
      if (needsRealIdentity(first) && child.webContents.getUserAgent() !== app.userAgentFallback) {
        child.webContents.setUserAgent(app.userAgentFallback);
        child.loadURL(first).catch(() => undefined);
      }
    });
  }

  /**
   * Calls look for the fastest route, and any page can ask for the addresses found on the way.
   * Keep the ones inside the user's network out, and with a proxy (its own or the default one)
   * the computer's own as well.
   */
  private guardAddress(wc: WebContents, accountId: string): void {
    wc.setWebRTCIPHandlingPolicy(this.proxies.uses(accountId) ? 'disable_non_proxied_udp' : 'default_public_interface_only');
  }

  private configureSession(ses: Session, ref: WebAccountRef): void {
    const { hosts } = webAppOf(ref)!;
    // Google's own apps share its sign-in rules, so they see the real identity throughout.
    const google = hosts.some((h) => h.endsWith('.google.com'));
    ses.setUserAgent(google ? app.userAgentFallback : browserUserAgent(app.userAgentFallback));
    this.watchWorkers(ses, ref.id);
    const fromApp = (url: string | undefined) => {
      try {
        const u = new URL(url ?? '');
        return u.protocol === 'https:' && hostMatches(u.hostname, hosts);
      } catch {
        return false;
      }
    };
    const mediaAllowed = (type: string) => this.store.data.mediaAllowed[ref.id]?.includes(type) ?? false;
    ses.setPermissionCheckHandler((_wc, permission, origin, details) => {
      if (!fromApp(origin)) return false;
      if (permission === 'speaker-selection') return mediaAllowed('audio');
      if (permission !== 'media') return ALWAYS_ALLOWED.has(permission);
      // Only a request for the names of cameras and microphones has this origin. Those stay hidden until the user allows one.
      if (details.securityOrigin) return mediaAllowed(details.mediaType ?? '');
      // "Ask me" is not a possible answer. After a "no", apps would not offer calls; after this, the request below still asks.
      return true;
    });
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      if (!fromApp(details.requestingUrl)) return callback(false);
      if (ALWAYS_ALLOWED.has(permission) || permission === 'speaker-selection') return callback(true);
      if (permission !== 'media') return callback(false);
      const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [];
      this.askForMedia(ref.id, types).then(callback, () => callback(false));
    });
  }

  /** Listen to the app's service workers, where some apps raise their alerts. */
  private watchWorkers(ses: Session, accountId: string): void {
    if (this.workers.has(accountId)) return;
    const known = new Map<number, Electron.ServiceWorkerMain>();
    this.workers.set(accountId, known);
    if (!ses.getPreloadScripts().some((s) => s.type === 'service-worker')) {
      ses.registerPreloadScript({ type: 'service-worker', filePath: this.workerPreload });
    }
    ses.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
      if (runningStatus === 'stopped') {
        known.delete(versionId);
        return;
      }
      const worker = ses.serviceWorkers.getWorkerFromVersionID(versionId);
      if (!worker || known.get(versionId) === worker) return;
      known.set(versionId, worker);
      const owner = () => {
        const v = this.views.get(accountId);
        return v && isAppPage(v.ref, worker.scope) ? v : undefined;
      };
      worker.ipc.removeAllListeners();
      worker.ipc.on('web:worker-notification', (_event, alert: unknown) => {
        const v = owner();
        if (v) this.workerAlert(v, worker.scope, alert);
      });
      worker.ipc.on('web:worker-badge', (_event, count: unknown) => {
        const v = owner();
        if (v) this.badge(v, count);
      });
    });
  }

  private workerAlert(v: View, scope: string, raw: unknown): void {
    const a = raw as Partial<Record<keyof WorkerAlert, unknown>> | null;
    if (typeof a?.title !== 'string' || !isAppPage(v.ref, scope)) return;
    const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');
    const alert: WorkerAlert = {
      title: text(a.title, 200),
      body: text(a.body, 4000),
      tag: text(a.tag, 200),
      data: typeof a.data === 'string' && a.data.length <= 20_000 ? a.data : 'null',
    };
    const id = `worker-${++this.alertSequence}`;
    v.workerAlerts.set(id, { scope, alert });
    if (v.workerAlerts.size > KEEP_ALERTS) v.workerAlerts.delete(v.workerAlerts.keys().next().value!);
    this.events.notification({ accountId: v.ref.id, notificationId: id, title: alert.title, body: alert.body });
  }

  private badge(v: View, count: unknown): void {
    v.badgeApi = true;
    const n = typeof count === 'number' && Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    this.setUnread(v, n, count === null);
  }

  private async askForMedia(accountId: string, types: Array<'video' | 'audio'>): Promise<boolean> {
    const wanted = types.length ? types : (['audio'] as const);
    const allowed = this.store.data.mediaAllowed[accountId] ?? [];
    if (wanted.every((t) => allowed.includes(t))) return true;
    const devices = wanted.map((t) => (t === 'video' ? 'camera' : 'microphone')).join(' and ');
    const name = this.views.get(accountId)?.ref.name ?? 'This account';
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'question',
      message: `Allow ${name} to use your ${devices}?`,
      detail: 'Needed for calls and voice messages.',
      buttons: ['Allow', "Don't allow"],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return false;
    this.store.data.mediaAllowed[accountId] = [...new Set([...allowed, ...wanted])];
    this.store.save();
    return true;
  }

  private destroy(id: string): void {
    const v = this.views.get(id);
    if (!v) return;
    this.views.delete(id);
    if (this.active === id) this.active = null;
    if (this.fullScreen === id) this.fullScreen = null;
    if (v.retryTimer) clearTimeout(v.retryTimer);
    if (v.unreadTimer) clearTimeout(v.unreadTimer);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(v.view);
    if (!v.view.webContents.isDestroyed()) v.view.webContents.close();
  }

  destroyAll(): void {
    for (const id of [...this.views.keys()]) this.destroy(id);
  }

  async forget(id: string): Promise<void> {
    if (!isAccountId(id)) return;
    this.destroy(id);
    const ses = session.fromPartition(`persist:${partitionName(id)}`);
    await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]);
    delete this.store.data.mediaAllowed[id];
    this.proxies.save(id, null);
    this.store.data.erase = [...new Set([...this.store.data.erase, id])];
    this.store.save();
  }

  /** Delete the folders of forgotten accounts. Only possible before their sessions are opened. */
  static eraseForgotten(store: DesktopState): void {
    const left = store.data.erase.filter((id) => {
      if (!isAccountId(id)) return false;
      const dir = path.join(app.getPath('userData'), 'Partitions', partitionName(id));
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        return false;
      } catch {
        return true;
      }
    });
    if (left.length !== store.data.erase.length) {
      store.data.erase = left;
      store.save();
    }
  }

  // ---- Loading ------------------------------------------------------------------

  private load(v: View, url = webAppOf(v.ref)!.url): void {
    v.started = true;
    if (v.retryTimer) clearTimeout(v.retryTimer);
    v.retryTimer = null;
    this.patch(v, { status: 'loading', error: null });
    const wc = v.view.webContents;
    // Nothing may load before the proxy is in place.
    this.proxies.apply(wc.session, v.ref.id).then(
      () => {
        // Failures arrive through did-fail-load.
        if (this.views.get(v.ref.id) === v) wc.loadURL(url).catch(() => undefined);
      },
      (err: Error) => {
        if (this.views.get(v.ref.id) === v) this.fail(v, err.message);
      },
    );
  }

  /** Change the proxy of an account and start its page again through it. Answers with what is wrong, or null. */
  async setProxy(id: string, proxy: unknown): Promise<string | null> {
    if (!isAccountId(id)) return 'This account does not exist.';
    const problem = this.proxies.save(id, proxy);
    const v = this.views.get(id);
    if (problem || !v) return problem;
    await this.reconnect(v);
    return null;
  }

  /**
   * Change the default proxy and start the page of every account without a proxy of its own
   * again, through the new one. Answers with what is wrong, or null.
   */
  /** Which address a running account's pages connect from. Null when it is not running here. */
  async checkAddress(accountId: unknown): Promise<AddressCheck | null> {
    const v = isAccountId(accountId) ? this.views.get(accountId) : undefined;
    return v ? this.proxies.checkAccount(v.view.webContents.session, v.ref.id) : null;
  }

  async setDefaultProxy(proxy: unknown): Promise<string | null> {
    const problem = this.proxies.saveDefault(proxy);
    if (problem) return problem;
    // One after the other, like at the start, and each only once its proxy is in place.
    for (const v of [...this.views.values()]) {
      if (!this.proxies.hasOwn(v.ref.id) && this.views.get(v.ref.id) === v) await this.reconnect(v);
    }
    return null;
  }

  /** Open an account's page again through the proxy it should use now. */
  private async reconnect(v: View): Promise<void> {
    const id = v.ref.id;
    const wc = v.view.webContents;
    this.guardAddress(wc, id);
    this.patch(v, { proxy: this.proxies.source(id) });
    if (v.retryTimer) clearTimeout(v.retryTimer);
    if (!v.started) return;
    // Leave the page first, so that nothing it still has open reaches the app from the old address.
    this.patch(v, { status: 'loading', error: null });
    await wc.loadURL('about:blank').catch(() => undefined);
    await wc.session.clearAuthCache();
    await this.proxies.apply(wc.session, id).catch(() => undefined);
    await wc.session.closeAllConnections();
    v.retries = 0;
    if (this.views.get(id) === v) this.load(v);
  }

  private fail(v: View, message: string): void {
    this.patch(v, { status: 'error', error: message });
    const delay = RETRY_MS[Math.min(v.retries++, RETRY_MS.length - 1)]!;
    if (v.retryTimer) clearTimeout(v.retryTimer);
    v.retryTimer = setTimeout(() => {
      if (this.views.get(v.ref.id) === v) this.load(v);
    }, delay);
  }

  command(id: string, command: WebCommand): void {
    const v = this.views.get(id);
    if (!v) return;
    const { navigationHistory } = v.view.webContents;
    if (command === 'back') navigationHistory.goBack();
    else if (command === 'forward') navigationHistory.goForward();
    else if (command === 'home' || v.state.status === 'error') this.load(v);
    else v.view.webContents.reload();
  }

  // ---- On screen ------------------------------------------------------------------

  show(id: string, rect: ViewBounds): void {
    const v = this.views.get(id);
    if (!v || ![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)) return;
    // The workspace measures in CSS pixels, which its own zoom level scales.
    const zoom = this.win.webContents.getZoomFactor();
    this.bounds = {
      x: Math.round(rect.x * zoom),
      y: Math.round(rect.y * zoom),
      width: Math.max(0, Math.round(rect.width * zoom)),
      height: Math.max(0, Math.round(rect.height * zoom)),
    };
    if (!v.started) this.load(v);
    const switched = this.active !== id;
    if (switched) this.hide();
    this.place(v);
    if (!switched) return;
    this.active = id;
    this.applyVisibility(v);
    this.applyQuiet(v);
  }

  /** The page covers the workspace only when there is something to see; until then the workspace shows progress or an error. */
  private applyVisibility(v: View): void {
    const visible = this.active === v.ref.id && v.state.status === 'ready';
    if (visible === v.view.getVisible()) return;
    const hadFocus = v.view.webContents.isFocused();
    v.view.setVisible(visible);
    if (visible && this.win.isFocused()) v.view.webContents.focus();
    if (!visible && hadFocus) this.win.webContents.focus();
  }

  private place(v: View): void {
    if (this.fullScreen === v.ref.id) {
      const [width = 0, height = 0] = this.win.getContentSize();
      v.view.setBounds({ x: 0, y: 0, width, height });
    } else {
      v.view.setBounds(this.bounds);
    }
  }

  hide(): void {
    const v = this.active ? this.views.get(this.active) : undefined;
    this.active = null;
    if (!v) return;
    this.applyVisibility(v);
    this.applyQuiet(v);
  }

  async snapshot(id: string): Promise<string | null> {
    const v = this.views.get(id);
    if (!v || this.active !== id || v.state.status !== 'ready') return null;
    const image = await v.view.webContents.capturePage().catch(() => null);
    return image && !image.isEmpty() ? `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}` : null;
  }

  get activeAccount(): string | null {
    return this.active;
  }

  /** The page that keyboard commands such as zoom and reload act on. */
  get activeContents(): WebContents | null {
    return (this.active && this.views.get(this.active)?.view.webContents) || null;
  }

  reloadActive(): boolean {
    if (!this.active) return false;
    this.command(this.active, 'reload');
    return true;
  }

  openNotification(accountId: string, notificationId: string): void {
    const v = this.views.get(accountId);
    if (!v) return;
    const fromWorker = v.workerAlerts.get(notificationId);
    if (!fromWorker) {
      v.view.webContents.send('web:notification-click', notificationId);
      return;
    }
    // The worker may have gone to sleep since it raised the alert.
    v.view.webContents.session.serviceWorkers
      .startWorkerForScope(fromWorker.scope)
      .then((worker) => {
        const task = worker.startTask();
        worker.send('web:worker-click', fromWorker.alert);
        setTimeout(() => task.end(), 10_000);
      })
      .catch(() => undefined);
  }

  setQuiet(quiet: boolean): void {
    this.quiet = quiet;
    for (const v of this.views.values()) this.applyQuiet(v);
  }

  private applyQuiet(v: View): void {
    v.view.webContents.setAudioMuted(this.quiet && this.active !== v.ref.id);
  }

  // ---- State -------------------------------------------------------------------------

  private setUnread(v: View, unread: number, attention: boolean): void {
    if (v.unreadTimer) clearTimeout(v.unreadTimer);
    v.unreadTimer = null;
    if (unread > 0 || attention) {
      this.patch(v, { unread, attention });
      return;
    }
    // Until an app has shown a count, zero may only mean that it does not report one.
    if (v.state.unread === null) return;
    v.unreadTimer = setTimeout(() => this.patch(v, { unread: 0, attention: false }), UNREAD_SETTLE_MS);
  }

  private patch(v: View, patch: Partial<WebViewState>): void {
    const next = { ...v.state, ...patch };
    const changed = (Object.keys(patch) as Array<keyof WebViewState>).some((k) => v.state[k] !== next[k]);
    v.state = next;
    if ('status' in patch) this.applyVisibility(v);
    if (changed && this.views.get(v.ref.id) === v) this.events.state(next);
  }
}
