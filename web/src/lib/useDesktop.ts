import type { WebAccountRef } from '@aochat/shared';
import { useEffect, useMemo } from 'react';
import { badgeIcon, desktop } from './desktop';
import { isDnd } from './notify';
import { totalUnread, useApp } from '../store';

/** Connects the signed-in workspace to the desktop shell. Does nothing in a browser. */
export function useDesktop(openPalette: () => void): void {
  const ready = useApp((s) => s.ready);
  const accounts = useApp((s) => s.accounts);
  const notifications = useApp((s) => s.settings.notifications);
  const count = useApp((s) => totalUnread(s).count);
  const attention = useApp((s) => totalUnread(s).attention);

  useEffect(() => {
    if (!desktop) return;
    const bridge = desktop;
    // After a reload the shell may still be showing a page from before.
    bridge.web.hide();
    const off = [
      bridge.on('web-state', (state) => useApp.getState().setWebState(state)),
      bridge.on('web-notification', (n) => void useApp.getState().receiveWebNotification(n)),
      bridge.on('action', (action) => {
        const s = useApp.getState();
        switch (action.type) {
          case 'open-chat':
            s.setDialog(null);
            s.openChat(action.chatId);
            break;
          case 'open-account':
            s.setDialog(null);
            if (s.accounts.some((a) => a.id === action.accountId)) s.setScope(action.accountId);
            break;
          case 'palette':
            openPalette();
            break;
          case 'all-chats':
            s.setScope('all');
            break;
          case 'account': {
            const account = s.accounts[action.index];
            if (account) s.setScope(account.id);
            break;
          }
          case 'add-account':
            s.setDialog({ type: 'addAccount' });
            break;
          case 'settings':
            s.setDialog({ type: 'settings' });
            break;
        }
      }),
    ];
    return () => {
      for (const fn of off) fn();
      // Signed out: the next person must not see or hear these accounts.
      bridge.web.hide();
      void bridge.web.sync([]);
      bridge.setBadge({ count: 0, attention: false, icon: null });
    };
  }, [openPalette]);

  // Run exactly the enabled browser-based accounts.
  const refs = useMemo(
    () => JSON.stringify(accounts.filter((a) => a.kind === 'web' && a.enabled).map((a) => ({ id: a.id, platform: a.platform, name: a.displayName, webUrl: a.webUrl }))),
    [accounts],
  );
  useEffect(() => {
    if (!desktop || !ready) return;
    void desktop.web.sync(JSON.parse(refs) as WebAccountRef[]).then((states) => useApp.getState().replaceWebStates(states));
  }, [ready, refs]);

  useEffect(() => {
    desktop?.setBadge({ count, attention, icon: count > 0 || attention ? badgeIcon(count) : null });
  }, [count, attention]);

  // Accounts in the background stay silent whenever the workspace would.
  useEffect(() => {
    if (!desktop) return;
    const bridge = desktop;
    const apply = () => bridge.web.setQuiet(!notifications.enabled || !notifications.sound || isDnd(notifications));
    apply();
    if (!isDnd(notifications)) return;
    const timer = window.setTimeout(apply, Math.min(notifications.dndUntil! - Date.now() + 500, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [notifications]);
}
