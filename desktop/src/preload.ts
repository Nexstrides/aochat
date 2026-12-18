/** Exposes the desktop features to the AOChat workspace page, and to nothing else. */
import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, DesktopEvents } from '@aochat/shared';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';

const EVENTS: Array<keyof DesktopEvents> = ['web-state', 'web-notification', 'action'];

const bridge: DesktopBridge = {
  version: arg('aochat-version'),
  platform: process.platform,
  web: {
    sync: (accounts) => ipcRenderer.invoke('desktop:web-sync', accounts),
    show: (accountId, bounds) => ipcRenderer.send('desktop:web-show', accountId, bounds),
    hide: () => ipcRenderer.send('desktop:web-hide'),
    snapshot: (accountId) => ipcRenderer.invoke('desktop:web-snapshot', accountId),
    command: (accountId, command) => ipcRenderer.send('desktop:web-command', accountId, command),
    forget: (accountId) => ipcRenderer.invoke('desktop:web-forget', accountId),
    openNotification: (accountId, id) => ipcRenderer.send('desktop:web-open-notification', accountId, id),
    proxies: () => ipcRenderer.invoke('desktop:proxies'),
    setProxy: (accountId, proxy) => ipcRenderer.invoke('desktop:set-proxy', accountId, proxy),
    defaultProxy: () => ipcRenderer.invoke('desktop:default-proxy'),
    setDefaultProxy: (proxy) => ipcRenderer.invoke('desktop:set-default-proxy', proxy),
    checkProxy: (proxy, savedFor) => ipcRenderer.invoke('desktop:check-proxy', proxy, savedFor),
    checkAddress: (accountId) => ipcRenderer.invoke('desktop:check-address', accountId),
    setQuiet: (quiet) => ipcRenderer.send('desktop:web-quiet', quiet),
  },
  notify: (notification) => ipcRenderer.send('desktop:notify', notification),
  testNotification: () => ipcRenderer.invoke('desktop:test-notification'),
  setBadge: (badge) => ipcRenderer.send('desktop:badge', badge),
  setTheme: (theme) => ipcRenderer.send('desktop:theme', theme),
  getSettings: () => ipcRenderer.invoke('desktop:get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('desktop:set-settings', patch),
  on: (event, listener) => {
    if (!EVENTS.includes(event)) throw new Error(`Unknown event ${String(event)}`);
    const handler = (_e: unknown, ...args: unknown[]) => listener(args[0] as never);
    ipcRenderer.on(`desktop:${event}`, handler);
    return () => ipcRenderer.removeListener(`desktop:${event}`, handler);
  },
};

contextBridge.exposeInMainWorld('aochatDesktop', bridge);
