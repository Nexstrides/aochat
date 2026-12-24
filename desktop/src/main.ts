import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import path from 'node:path';
import { DEFAULT_PROXY_ID } from '@aochat/shared';
import type { DesktopAction, DesktopEvents, DesktopNotification, DesktopSettings, ViewBounds, WebAccountRef, WebCommand } from '@aochat/shared';
import { attachContextMenu } from './contextMenu';
import { buildMenu } from './menu';
import { canOpenExternally, isAccountId } from './policy';
import { AccountProxies } from './proxies';
import { workspaceSecret } from './secret';
import { LocalServer } from './server';
import { DesktopState } from './state';
import { AccountSync } from './sync/service';
import { AppUpdates } from './updates';
import { WebViews } from './webViews';

/** server/, web/ and assets/ sit next to the packaged app, or next to this file after a local build. */
const RESOURCES = app.isPackaged ? process.resourcesPath : __dirname;
const asset = (name: string) => path.join(RESOURCES, 'assets', name);
/** Hot-reloading web client, for development only. */
const DEV_URL = app.isPackaged ? undefined : process.env.AOCHAT_DEV_URL;
const START_HIDDEN = process.argv.includes('--hidden');

app.setName('AOChat');
app.setAppUserModelId('app.aochat.desktop');
// Local builds keep their data apart from an installed copy.
if (process.env.AOCHAT_USER_DATA) app.setPath('userData', path.resolve(process.env.AOCHAT_USER_DATA));
else app.setPath('userData', path.join(app.getPath('appData'), app.isPackaged ? 'AOChat' : 'AOChat Dev'));

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let views: WebViews | null = null;
let proxies: AccountProxies;
let server: LocalServer | null = null;
let state: DesktopState;
let sync: AccountSync;
let updates: AppUpdates;
let origin = '';
let quitting = false;
/** Kept referenced, otherwise a clicked notification may already be garbage collected. */
const notifications = new Set<Notification>();

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function emit<K extends keyof DesktopEvents>(event: K, payload: DesktopEvents[K]): void {
  if (win && !win.isDestroyed()) win.webContents.send(`desktop:${event}`, payload);
}

function act(action: DesktopAction): void {
  showWindow();
  // Give the workspace the keyboard; a web app may have had it.
  win?.webContents.focus();
  emit('action', action);
}

function createWindow(): BrowserWindow {
  const saved = state.data.window;
  // Ignore a saved position on a screen that is no longer connected.
  const visible =
    saved.x !== undefined &&
    saved.y !== undefined &&
    screen.getAllDisplays().some(({ workArea: a }) => saved.x! < a.x + a.width - 80 && saved.x! + saved.width > a.x + 80 && saved.y! >= a.y - 10 && saved.y! < a.y + a.height - 80);
  const w = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    ...(visible ? { x: saved.x, y: saved.y } : {}),
    minWidth: 420,
    minHeight: 480,
    show: false,
    title: 'AOChat',
    icon: asset('icon.png'),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1020' : '#f6f7fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: [`--aochat-version=${app.getVersion()}`],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (saved.maximized) w.maximize();
  w.once('ready-to-show', () => {
    if (!START_HIDDEN) w.show();
  });

  const saveBounds = () => {
    if (w.isDestroyed() || w.isMinimized()) return;
    state.data.window = { ...w.getNormalBounds(), maximized: w.isMaximized() };
    state.save();
  };
  let saveTimer: NodeJS.Timeout | undefined;
  const saveSoon = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBounds, 500);
  };
  w.on('resize', saveSoon);
  w.on('move', saveSoon);
  w.on('close', (event) => {
    saveBounds();
    if (quitting || !state.data.settings.closeToTray) {
      views?.destroyAll();
      return;
    }
    event.preventDefault();
    if (w.isFullScreen()) w.setFullScreen(false);
    w.hide();
    if (!state.data.trayHintShown) {
      state.data.trayHintShown = true;
      state.save();
      void notify({ title: 'AOChat is still running', body: 'You will keep getting messages. Right-click the tray icon to quit.' });
    }
  });
  w.on('closed', () => {
    win = null;
    views = null;
    if (!quitting) app.quit();
  });

  // The workspace window only ever shows the workspace.
  const own = (url: string) => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  };
  w.webContents.on('will-navigate', (details) => {
    if (own(details.url)) return;
    details.preventDefault();
    if (canOpenExternally(details.url)) void shell.openExternal(details.url);
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (own(url)) {
      // Photos and files from the workspace need its session, so they open in a plain window.
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true, additionalArguments: [] } } };
    }
    if (canOpenExternally(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('did-create-window', (child) => child.removeMenu());
  attachContextMenu(w.webContents);
  return w;
}

/** Resolves once the operating system has shown or refused the notification. */
function notify(n: DesktopNotification): Promise<{ shown: boolean; error: string | null }> {
  if (!Notification.isSupported()) return Promise.resolve({ shown: false, error: 'Notifications are not available on this computer.' });
  const notification = new Notification({ title: n.title, body: n.body, silent: true, icon: asset('icon.png') });
  notifications.add(notification);
  const release = () => notifications.delete(notification);
  notification.on('click', () => {
    release();
    if (n.chatId) act({ type: 'open-chat', chatId: n.chatId });
    else if (n.accountId) act({ type: 'open-account', accountId: n.accountId });
    else showWindow();
  });
  notification.on('close', release);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ shown: false, error: null }), 5000);
    notification.on('show', () => {
      clearTimeout(timer);
      resolve({ shown: true, error: null });
    });
    notification.on('failed', (_event, error) => {
      release();
      clearTimeout(timer);
      console.error(`Notification failed: ${error}`);
      resolve({ shown: false, error });
    });
    notification.show();
  });
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(asset('tray.png')));
  tray.setToolTip('AOChat');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open AOChat', click: showWindow },
      { label: 'Settings', click: () => act({ type: 'settings' }) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', showWindow);
}

function applyLoginItem(settings: DesktopSettings): void {
  // A local build would register the bare Electron program, so leave the system alone.
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: ['--hidden'] });
}

/** Listen for messages from the workspace page, and only from there. */
function registerIpc(): void {
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    Boolean(win) && event.sender === win!.webContents && event.senderFrame?.parent === null && new URL(event.senderFrame.url).origin === origin;
  const on = <A extends unknown[]>(channel: string, fn: (...args: A) => void) =>
    ipcMain.on(channel, (event, ...args) => {
      if (trusted(event)) fn(...(args as A));
    });
  const handle = <A extends unknown[]>(channel: string, fn: (...args: A) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error('Not allowed');
      return fn(...(args as A));
    });

  handle('desktop:web-sync', (accounts: WebAccountRef[]) => views?.sync(Array.isArray(accounts) ? accounts : []) ?? []);
  on('desktop:web-show', (id: string, bounds: ViewBounds) => views?.show(id, bounds));
  on('desktop:web-hide', () => views?.hide());
  handle('desktop:web-snapshot', (id: string) => views?.snapshot(id) ?? null);
  on('desktop:web-command', (id: string, command: WebCommand) => views?.command(id, command));
  handle('desktop:web-forget', (id: string) => views?.forget(id));
  on('desktop:web-open-notification', (id: string, notificationId: string) => views?.openNotification(id, String(notificationId)));
  handle('desktop:proxies', () => proxies.list());
  handle('desktop:set-proxy', (id: string, proxy: unknown) => views?.setProxy(id, proxy) ?? null);
  handle('desktop:default-proxy', () => proxies.defaultInfo());
  handle('desktop:set-default-proxy', (proxy: unknown) => views?.setDefaultProxy(proxy) ?? null);
  handle('desktop:check-address', (id: unknown) => views?.checkAddress(id) ?? null);
  handle('desktop:check-proxy', (proxy: unknown, id: string | null) => proxies.check(proxy, id === DEFAULT_PROXY_ID || isAccountId(id) ? id : null));
  on('desktop:web-quiet', (quiet: boolean) => views?.setQuiet(Boolean(quiet)));

  on('desktop:notify', (n: DesktopNotification) => {
    const accountId = n?.accountId ? String(n.accountId) : undefined;
    if (accountId && win?.isFocused() && views?.activeAccount === accountId) return;
    void notify({ title: String(n?.title ?? ''), body: String(n?.body ?? ''), chatId: n?.chatId ? String(n.chatId) : undefined, accountId });
  });
  handle('desktop:test-notification', () => notify({ title: 'Notifications work', body: 'New messages will appear like this.' }));
  on('desktop:badge', (badge: { count: number; attention: boolean; icon: string | null }) => {
    const unread = badge.count > 0 || badge.attention;
    const label = badge.count > 0 ? `AOChat (${badge.count} unread)` : 'AOChat';
    tray?.setToolTip(label);
    tray?.setImage(nativeImage.createFromPath(asset(unread ? 'tray-unread.png' : 'tray.png')));
    if (process.platform === 'win32') {
      const icon = unread && badge.icon?.startsWith('data:image/png;base64,') ? nativeImage.createFromDataURL(badge.icon) : null;
      win?.setOverlayIcon(icon, unread ? label : '');
    } else {
      app.setBadgeCount(badge.count);
    }
  });
  on('desktop:theme', (theme: string) => {
    // Also sets the title bar, and the theme the web apps follow.
    if (theme === 'system' || theme === 'light' || theme === 'dark') nativeTheme.themeSource = theme;
  });
  handle('desktop:sync-view', () => sync.view());
  handle('desktop:sync-refresh', () => sync.refresh());
  handle('desktop:sync-set-server', (address: unknown) => sync.setServer(address));
  handle('desktop:sync-sign-up', (email: unknown, password: unknown) => sync.signUp(email, password));
  handle('desktop:sync-sign-in', (email: unknown, password: unknown) => sync.signIn(email, password));
  handle('desktop:sync-recover', (email: unknown, code: unknown, password: unknown) => sync.recover(email, code, password));
  handle('desktop:sync-change-password', (current: unknown, next: unknown) => sync.changePassword(current, next));
  handle('desktop:sync-upload', () => sync.upload());
  handle('desktop:sync-retry-upload', () => sync.retryUpload());
  handle('desktop:sync-restore', () => sync.restore());
  handle('desktop:sync-sign-out', () => sync.signOut());
  handle('desktop:sync-delete', (password: unknown) => sync.deleteData(password));
  handle('desktop:sync-dismiss', () => sync.dismiss());
  handle('desktop:update-view', () => updates.view());
  handle('desktop:update-check', () => updates.check());
  handle('desktop:update-install', () => updates.install());
  handle('desktop:update-later', () => updates.later());
  handle('desktop:update-skip', () => updates.skip());
  handle('desktop:get-settings', () => state.data.settings);
  handle('desktop:set-settings', (patch: Partial<DesktopSettings>) => {
    const { settings } = state.data;
    if (typeof patch?.closeToTray === 'boolean') settings.closeToTray = patch.closeToTray;
    if (typeof patch?.openAtLogin === 'boolean') {
      settings.openAtLogin = patch.openAtLogin;
      applyLoginItem(settings);
    }
    state.save();
    return settings;
  });
}

async function start(): Promise<void> {
  state = new DesktopState(app.getPath('userData'));
  proxies = new AccountProxies(state);
  sync = new AccountSync({
    store: state,
    proxies,
    userData: app.getPath('userData'),
    emit: (view) => emit('sync-state', view),
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
  });
  updates = new AppUpdates(state, (view) => emit('update-state', view));
  // An upload, a restore or a move of the accounts finishes here, before anything opens their files.
  await sync.maintenance();
  WebViews.eraseForgotten(state);

  if (DEV_URL) {
    origin = new URL(DEV_URL).origin;
  } else {
    server = new LocalServer({
      resources: RESOURCES,
      userData: app.getPath('userData'),
      secret: (dataDir) => workspaceSecret(dataDir, safeStorage),
      onCrash: (restarting) => {
        if (!restarting && !quitting) dialog.showErrorBox('AOChat', 'The AOChat server keeps stopping. Please restart the app.');
      },
    });
    await server.start();
    origin = server.origin;
    const { shellToken } = server;
    // Only the workspace window uses this session. Chat apps have sessions of their own and never get the token.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${origin}/api/auth/*`] }, ({ requestHeaders }, callback) => {
      callback({ requestHeaders: { ...requestHeaders, 'X-AOChat-Shell': shellToken } });
    });
  }

  // The workspace itself needs notifications only for its own alerts; everything else is off.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(details.requestingUrl.startsWith(`${origin}/`) && ['notifications', 'fullscreen', 'clipboard-sanitized-write'].includes(permission));
  });

  registerIpc();
  win = createWindow();
  sync.started();
  views = new WebViews(win, state, proxies, path.join(__dirname, 'webPreload.cjs'), path.join(__dirname, 'workerPreload.cjs'), {
    state: (s) => emit('web-state', s),
    notification: (n) => emit('web-notification', n),
  });
  buildMenu({
    act,
    reload: () => {
      if (!views?.reloadActive()) win?.webContents.reload();
    },
    target: () => views?.activeContents ?? win!.webContents,
    quit: () => app.quit(),
  });
  createTray();
  await loadWorkspace(win);
  updates.start();
  if (sync.notice) {
    const { title, detail } = sync.notice;
    sync.notice = null;
    void dialog.showMessageBox(win, { type: 'info', title: 'AOChat', message: title, detail });
  }
}

async function loadWorkspace(w: BrowserWindow): Promise<void> {
  const url = `${DEV_URL ? new URL(DEV_URL).origin : origin}/`;
  for (let attempt = 0; ; attempt++) {
    try {
      await w.loadURL(url);
      return;
    } catch (err) {
      // In development the web client may still be starting.
      if (!DEV_URL || attempt > 60 || w.isDestroyed()) throw err;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  // The window decides when the app ends (see its close handler).
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
  });
  let stopped = false;
  app.on('will-quit', (event) => {
    if (stopped || !server) return;
    event.preventDefault();
    void server.stop().finally(() => {
      stopped = true;
      app.quit();
    });
  });
  app
    .whenReady()
    .then(start)
    .catch((err: Error) => {
      dialog.showErrorBox('AOChat could not start', `${err.message}\n\nDetails: ${path.join(app.getPath('userData'), 'logs', 'server.log')}`);
      app.exit(1);
    });
}
