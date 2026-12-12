import { app, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron';
import type { DesktopAction } from '@aochat/shared';

export interface MenuHandlers {
  act(action: DesktopAction): void;
  reload(): void;
  /** The page that zoom applies to. */
  target(): WebContents;
  quit(): void;
}

const ZOOM_STEP = 0.5;

/** The menu also carries the shortcuts, which work while a chat app's page has the keyboard. */
export function buildMenu(h: MenuHandlers): void {
  const isMac = process.platform === 'darwin';
  const zoom = (delta: number | null) => () => {
    const wc = h.target();
    wc.setZoomLevel(delta === null ? 0 : Math.max(-3, Math.min(4, wc.getZoomLevel() + delta)));
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'Add account…', click: () => h.act({ type: 'add-account' }) },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => h.act({ type: 'settings' }) },
        { type: 'separator' },
        { role: 'close', label: 'Close window' },
        ...(isMac ? [] : [{ label: 'Quit AOChat', accelerator: 'Ctrl+Q', click: h.quit }]),
      ],
    },
    { role: 'editMenu' },
    {
      label: '&View',
      submenu: [
        { label: 'Reload page', accelerator: 'CmdOrCtrl+R', click: h.reload },
        { type: 'separator' },
        { label: 'Zoom in', accelerator: 'CmdOrCtrl+Plus', click: zoom(ZOOM_STEP) },
        { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', click: zoom(ZOOM_STEP), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: zoom(-ZOOM_STEP) },
        { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: zoom(null) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged
          ? []
          : [{ label: 'Developer tools', accelerator: 'CmdOrCtrl+Shift+I', click: () => h.target().toggleDevTools() }]),
      ],
    },
    {
      label: '&Go',
      submenu: [
        { label: 'Search AOChat…', accelerator: 'CmdOrCtrl+Shift+Space', click: () => h.act({ type: 'palette' }) },
        { type: 'separator' },
        { label: 'All chats', accelerator: 'CmdOrCtrl+1', click: () => h.act({ type: 'all-chats' }) },
        ...Array.from({ length: 8 }, (_, i) => ({
          label: `Account ${i + 1}`,
          accelerator: `CmdOrCtrl+${i + 2}`,
          click: () => h.act({ type: 'account', index: i }),
        })),
      ],
    },
    ...(isMac ? [{ role: 'windowMenu' as const }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
