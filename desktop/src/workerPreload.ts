/**
 * Runs inside each chat app's service worker. Apps such as Telegram raise
 * their alerts there rather than in the page, where Electron would drop them
 * and leave questions about them unanswered.
 * Like webPreload.ts, it only replaces notification and badge functions.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { WorkerAlert } from './webViews';

interface Hooks {
  notify(alert: WorkerAlert): void;
  badge(count: number | null): void;
  onClick(listener: (alert: WorkerAlert) => void): void;
}

/** Serialised into the worker, so it must not use anything from outside its own body. */
function install(hooks: Hooks): void {
  const scope = globalThis as unknown as EventTarget & {
    ServiceWorkerRegistration: { prototype: { showNotification: unknown; getNotifications: unknown } };
    WindowClient?: { prototype: { focus: unknown } };
    ExtendableEvent: typeof Event;
    navigator: { setAppBadge?: unknown; clearAppBadge?: unknown };
  };
  const text = (value: unknown) => (value === undefined || value === null ? '' : String(value));

  /** Alerts raised since the worker started. Apps look through them to avoid repeats and to close read ones. */
  const KEEP = 100;
  const shown = new Map<string, { tag: string }>();
  let sequence = 0;
  const describe = (title: string, body: string, tag: string, data: unknown) => {
    const key = tag || `untagged-${sequence++}`;
    const note = { title, body, tag, data, icon: '', badge: '', silent: null, actions: [], timestamp: Date.now(), close: () => void shown.delete(key) };
    return { key, note };
  };

  scope.ServiceWorkerRegistration.prototype.getNotifications = (filter?: { tag?: string }) =>
    Promise.resolve([...shown.values()].filter((n) => !filter?.tag || n.tag === filter.tag));
  scope.ServiceWorkerRegistration.prototype.showNotification = (title: string, options: NotificationOptions = {}) => {
    const { key, note } = describe(text(title), text(options.body), text(options.tag), options.data ?? null);
    shown.delete(key);
    shown.set(key, note);
    if (shown.size > KEEP) shown.delete(shown.keys().next().value!);
    let data = 'null';
    try {
      data = JSON.stringify(options.data ?? null);
    } catch {
      // Data that cannot be stored only matters for clicks.
    }
    hooks.notify({ title: note.title, body: note.body, tag: note.tag, data });
    return Promise.resolve();
  };
  // The shell already brings the window and the account to the front.
  if (scope.WindowClient) {
    scope.WindowClient.prototype.focus = function (this: unknown) {
      return Promise.resolve(this);
    };
  }
  scope.navigator.setAppBadge = (count?: number) => {
    hooks.badge(count === undefined ? null : Number(count));
    return Promise.resolve();
  };
  scope.navigator.clearAppBadge = () => {
    hooks.badge(0);
    return Promise.resolve();
  };

  hooks.onClick((alert) => {
    const event = new scope.ExtendableEvent('notificationclick', { cancelable: true });
    Object.defineProperties(event, {
      notification: { value: describe(alert.title, alert.body, alert.tag, JSON.parse(alert.data) as unknown).note },
      action: { value: '' },
      reply: { value: null },
      waitUntil: { value: (work: unknown) => void Promise.resolve(work).catch(() => undefined) },
    });
    scope.dispatchEvent(event);
  });
}

const hooks: Hooks = {
  notify: (alert) => ipcRenderer.send('web:worker-notification', alert),
  badge: (count) => ipcRenderer.send('web:worker-badge', count),
  onClick: (listener) => {
    ipcRenderer.on('web:worker-click', (_event, alert: WorkerAlert) => listener(alert));
  },
};

contextBridge.executeInMainWorld({ func: install, args: [hooks] });
