/**
 * Runs inside each chat app's page. It only replaces the page's notification
 * and badge functions, so alerts reach the workspace instead of the system,
 * and turns on Discord's alerts, which its web version leaves off.
 * Nothing else on the page is read or changed.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { WorkerAlert } from './webViews';

interface Hooks {
  notify(payload: { id: string; title: string; body: string }): void;
  /** An alert whose click belongs to the app's service worker. */
  notifyForWorker(scope: string, alert: WorkerAlert): void;
  badge(count: number | null): void;
  onClick(listener: (id: string) => void): void;
}

/** Serialised into the page, so it must not use anything from outside its own body. */
function install(hooks: Hooks): void {
  const KEEP = 100;
  const shown = new Map<string, AppNotification>();
  let sequence = 0;

  class AppNotification extends EventTarget {
    static get permission() {
      return 'granted';
    }
    static get maxActions() {
      return 0;
    }
    static requestPermission(callback?: (permission: string) => void) {
      callback?.('granted');
      return Promise.resolve('granted');
    }

    readonly title: string;
    readonly body: string;
    readonly tag: string;
    readonly icon: string;
    readonly data: unknown;
    readonly silent: boolean | null;
    readonly timestamp = Date.now();
    onclick: ((event: Event) => unknown) | null = null;
    onclose: ((event: Event) => unknown) | null = null;
    onerror: ((event: Event) => unknown) | null = null;
    onshow: ((event: Event) => unknown) | null = null;

    constructor(title: string, options: NotificationOptions = {}) {
      super();
      this.title = String(title);
      this.body = options.body === undefined || options.body === null ? '' : String(options.body);
      this.tag = String(options.tag ?? '');
      this.icon = String(options.icon ?? '');
      this.data = options.data ?? null;
      this.silent = options.silent ?? null;
      const id = `${Date.now().toString(36)}-${sequence++}`;
      shown.set(id, this);
      if (shown.size > KEEP) shown.delete(shown.keys().next().value!);
      hooks.notify({ id, title: this.title, body: this.body });
      setTimeout(() => this.emit('show'), 0);
    }

    emit(type: 'click' | 'close' | 'show') {
      const event = new Event(type, { cancelable: true });
      const handler = this[`on${type}`];
      if (typeof handler === 'function') handler.call(this, event);
      this.dispatchEvent(event);
    }

    close() {
      this.emit('close');
    }
  }

  Object.defineProperty(window, 'Notification', { value: AppNotification, configurable: true, writable: true });
  if ('ServiceWorkerRegistration' in window) {
    // Electron never answers this, which would leave the app waiting.
    ServiceWorkerRegistration.prototype.getNotifications = () => Promise.resolve([]);
    ServiceWorkerRegistration.prototype.showNotification = async function (title: string, options: NotificationOptions = {}) {
      let data = 'null';
      try {
        data = JSON.stringify(options.data ?? null);
      } catch {
        // Data that cannot be stored only matters for clicks.
      }
      hooks.notifyForWorker(this.scope, { title: String(title), body: String(options.body ?? ''), tag: String(options.tag ?? ''), data });
    };
  }
  const nav = navigator as Navigator & { setAppBadge?: unknown; clearAppBadge?: unknown };
  nav.setAppBadge = (count?: number) => {
    hooks.badge(count === undefined ? null : Number(count));
    return Promise.resolve();
  };
  nav.clearAppBadge = () => {
    hooks.badge(0);
    return Promise.resolve();
  };
  hooks.onClick((id) => shown.get(id)?.emit('click'));
}

const hooks: Hooks = {
  notify: (payload) => ipcRenderer.send('web:notification', payload),
  notifyForWorker: (scope, alert) => ipcRenderer.send('web:notification-for-worker', scope, alert),
  badge: (count) => ipcRenderer.send('web:badge', count),
  onClick: (listener) => {
    ipcRenderer.on('web:notification-click', (_event, id: string) => listener(id));
  },
};

contextBridge.executeInMainWorld({ func: install, args: [hooks] });

/**
 * Discord's web version starts with desktop notifications off and stores the
 * choice in the page. Switch it on once; if the user turns it off later, it stays off.
 */
function enableDiscordAlerts(): void {
  const done = 'aochat:alerts-enabled';
  try {
    if (location.hostname !== 'discord.com' || localStorage.getItem(done)) return;
    const saved = JSON.parse(localStorage.getItem('notifications') ?? 'null') as { _state?: object; _version?: number } | null;
    localStorage.setItem('notifications', JSON.stringify({ _version: 0, ...saved, _state: { ...saved?._state, desktopType: 'ALL' } }));
    localStorage.setItem(done, '1');
  } catch {
    // Storage is blocked or Discord changed its format; the switch in Discord's settings still works.
  }
}
enableDiscordAlerts();
