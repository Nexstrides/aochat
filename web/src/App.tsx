import { WEB_APPS } from '@aochat/shared';
import { Keyboard, Loader2, MessagesSquare, Search, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AccountDialog } from './components/AccountDialog';
import { AccountRail } from './components/AccountRail';
import { AddAccountDialog } from './components/AddAccountDialog';
import { AuthScreen } from './components/AuthScreen';
import { CHAT_SEARCH_ID, ChatList } from './components/ChatList';
import { ChatView } from './components/ChatView';
import { CommandPalette } from './components/CommandPalette';
import { ContactsView } from './components/ContactsView';
import { PlatformBadge } from './components/PlatformIcon';
import { ProfileDialog } from './components/ProfileDialog';
import { SettingsPage } from './components/SettingsPage';
import { Toasts } from './components/Toasts';
import { UpdateNotice } from './components/UpdateNotice';
import { DesktopHint, WebAccountView } from './components/WebAccountView';
import { Kbd, useNarrow } from './components/ui';
import { authApi, setUnauthorizedHandler } from './lib/api';
import { desktop } from './lib/desktop';
import { applyTheme, watchSystemTheme } from './lib/theme';
import { useDesktop } from './lib/useDesktop';
import { selectVisibleChats, totalUnread, useApp, webAppOnScreen } from './store';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

function Onboarding() {
  const platforms = useApp((s) => s.platforms);
  const user = useApp((s) => s.user);
  const setDialog = useApp((s) => s.setDialog);
  const addWebAccount = useApp((s) => s.addWebAccount);
  const reportError = useApp((s) => s.reportError);
  const real = platforms.filter((p) => p.id !== 'demo');
  const demo = platforms.find((p) => p.id === 'demo');
  return (
    <section className="flex flex-1 flex-col items-center justify-center overflow-y-auto bg-canvas p-6 text-center">
      <img src="/favicon.svg" alt="" width={64} height={64} className="rounded-2xl shadow-lg shadow-accent/30" draggable={false} />
      <h2 className="mt-4 text-2xl font-bold text-ink">Welcome{user ? `, ${user.name.split(' ')[0]}` : ''}</h2>
      <p className="mt-1 max-w-md text-sm text-ink-soft">
        {desktop
          ? 'Choose an app and sign in on its own page, just like in a browser. You can add as many accounts of each app as you like.'
          : 'Bring every chat app into one inbox. Connect your first account. You can add as many accounts of each app as you like.'}
      </p>
      <div className="mt-6 grid w-full max-w-lg gap-3 sm:grid-cols-2">
        {real.map((p) => (
          <button
            key={p.id}
            disabled={!p.available}
            onClick={() => (desktop && WEB_APPS[p.id] ? void addWebAccount({ platform: p.id }).then((error) => error && reportError(new Error(error))) : setDialog({ type: 'addAccount', platform: p.id }))}
            className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-accent hover:shadow-md disabled:opacity-50"
          >
            <PlatformBadge platform={p.id} size={40} />
            <div className="min-w-0">
              <div className="font-semibold text-ink">{p.name}</div>
              <div className="line-clamp-2 text-xs text-ink-muted">{!p.available ? p.unavailableReason : (desktop && WEB_APPS[p.id]?.signIn) || p.description}</div>
            </div>
          </button>
        ))}
      </div>
      {desktop && (
        <button onClick={() => setDialog({ type: 'addAccount' })} className="mt-4 text-sm font-medium text-accent-text hover:underline">
          More chat and mail apps
        </button>
      )}
      {demo?.available && (
        <button onClick={() => setDialog({ type: 'addAccount', platform: 'demo' })} className="mt-4 text-sm font-medium text-accent-text hover:underline">
          Or try it with a demo account
        </button>
      )}
      <div className="w-full max-w-lg">
        <DesktopHint />
      </div>
    </section>
  );
}

function NoChatSelected({ onPalette }: { onPalette: () => void }) {
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-3 bg-canvas p-8 text-center">
      <MessagesSquare size={48} className="text-accent/40" />
      <p className="text-sm text-ink-muted">Select a chat to start messaging</p>
      <button onClick={onPalette} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink-soft hover:bg-hover">
        <Search size={14} /> Jump to a chat <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
        <Kbd>K</Kbd>
      </button>
    </section>
  );
}

function useDocumentTitle() {
  const n = useApp((s) => totalUnread(s).count);
  useEffect(() => {
    document.title = n > 0 ? `(${n}) AOChat` : 'AOChat';
  }, [n]);
}

/** Apply the theme and accent from the user's settings, following the OS when set to system. */
function useTheme() {
  const theme = useApp((s) => s.settings.theme);
  const accent = useApp((s) => s.settings.accent);
  useEffect(() => {
    desktop?.setTheme(theme);
    applyTheme(theme, accent);
    if (theme !== 'system') return;
    return watchSystemTheme(() => applyTheme(theme, accent));
  }, [theme, accent]);
}

/** Mark the open chat as read when the user comes back to the tab. */
function useReadOnFocus() {
  useEffect(() => {
    const onFocus = () => {
      const { activeChatId, chats, view, markRead } = useApp.getState();
      if (document.visibilityState === 'visible' && view === 'chats' && !webAppOnScreen() && activeChatId && (chats[activeChatId]?.unreadCount ?? 0) > 0) {
        markRead(activeChatId);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable));
}

/** Global keyboard shortcuts. */
function useShortcuts(openPalette: () => void, openShortcuts: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openPalette();
        return;
      }
      if (s.dialog) return;
      if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        // Browser-based accounts open as a whole page, so stepping through chats skips them.
        const web = new Set(s.accounts.filter((a) => a.kind === 'web').map((a) => a.id));
        const list = selectVisibleChats(s).filter((c) => !web.has(c.accountId));
        if (!list.length) return;
        const idx = list.findIndex((c) => c.id === s.activeChatId);
        if (e.shiftKey) {
          // Next unread chat after the current one, wrapping around.
          const ordered = [...list.slice(idx + 1), ...list.slice(0, idx + 1)];
          const next = ordered.find((c) => c.unreadCount > 0 && c.id !== s.activeChatId);
          if (next) s.openChat(next.id);
          return;
        }
        const next = e.key === 'ArrowDown' ? list[Math.min(idx + 1, list.length - 1)] : list[Math.max(idx - 1, 0)];
        if (next) s.openChat(next.id);
        return;
      }
      if (isTyping(e.target)) return;
      if (e.key === '/') {
        e.preventDefault();
        s.setView('chats');
        requestAnimationFrame(() => document.getElementById(CHAT_SEARCH_ID)?.focus());
      } else if (e.key === '?') {
        e.preventDefault();
        openShortcuts();
      } else if (e.key === 'Escape' && !e.defaultPrevented && s.activeChatId) {
        s.openChat(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openPalette, openShortcuts]);
}

export function App() {
  const user = useApp((s) => s.user);
  const setUser = useApp((s) => s.setUser);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    // Any 401 means the session is gone: drop back to the sign-in screen.
    setUnauthorizedHandler(() => {
      if (useApp.getState().user) useApp.getState().sessionEnded();
    });
    authApi
      .session()
      .then((r) => setUser(r.user))
      .catch(() => undefined)
      .finally(() => setChecked(true));
    return () => setUnauthorizedHandler(null);
  }, [setUser]);

  if (!checked) {
    return (
      <div className="flex h-full items-center justify-center text-ink-faint">
        <Loader2 className="animate-spin" />
      </div>
    );
  }
  if (!user) return <AuthScreen onSignedIn={setUser} />;
  return <Workspace key={user.id} />;
}

function Workspace() {
  const ready = useApp((s) => s.ready);
  const online = useApp((s) => s.online);
  const view = useApp((s) => s.view);
  const accounts = useApp((s) => s.accounts);
  const webAccount = useApp((s) => (s.view === 'chats' ? s.accounts.find((a) => a.id === s.scope && a.kind === 'web') : undefined));
  const activeChat = useApp((s) => (s.activeChatId ? s.chats[s.activeChatId] : undefined));
  const openChat = useApp((s) => s.openChat);
  const dialog = useApp((s) => s.dialog);
  const setDialog = useApp((s) => s.setDialog);
  const settingsOpen = dialog?.type === 'settings';
  const narrow = useNarrow();
  const [error, setError] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);

  const openPalette = useCallback(() => setPalette(true), []);
  const openShortcuts = useCallback(() => setDialog({ type: 'settings', section: 'shortcuts' }), [setDialog]);

  useDocumentTitle();
  useTheme();
  useReadOnFocus();
  useShortcuts(openPalette, openShortcuts);
  useDesktop(openPalette);

  useEffect(() => {
    useApp
      .getState()
      .init()
      .catch((err: Error) => setError(err.message));
    return () => useApp.getState().teardown();
  }, []);

  const dialogs = useMemo(
    () => (
      <>
        {dialog?.type === 'addAccount' && <AddAccountDialog initialPlatform={dialog.platform} />}
        {dialog?.type === 'account' && (
          <AccountDialog
            accountId={dialog.accountId}
            onSignInAgain={() => {
              const account = useApp.getState().accounts.find((a) => a.id === dialog.accountId);
              setDialog({ type: 'addAccount', platform: account?.platform });
            }}
          />
        )}
        {dialog?.type === 'profile' && <ProfileDialog />}
      </>
    ),
    [dialog, setDialog],
  );

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <WifiOff size={40} className="text-ink-faint" />
        <div className="font-semibold text-ink">Cannot reach the AOChat server</div>
        <div className="text-sm text-ink-soft">{error}</div>
        <button onClick={() => location.reload()} className="rounded-lg border border-line-strong px-4 py-2 text-sm text-ink hover:bg-surface">
          Retry
        </button>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="flex h-full" aria-label="Loading workspace">
        <div className="w-14 bg-rail" />
        <div className="hidden w-[340px] space-y-3 border-r border-line bg-surface p-4 md:block">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="h-11 w-11 animate-pulse rounded-full bg-muted-strong" />
              <div className="flex-1 space-y-2">
                <div className="h-3 w-2/3 animate-pulse rounded bg-muted-strong" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
              </div>
            </div>
          ))}
        </div>
        <div className="flex-1 bg-canvas" />
      </div>
    );
  }

  // Phones show one pane at a time: the list, or the open chat full screen.
  const showRail = !narrow || webAccount || (view === 'chats' ? !activeChat : !contactOpen);
  let main;
  if (view === 'contacts') {
    main = <ContactsView narrow={narrow} onDetailChange={setContactOpen} />;
  } else if (webAccount) {
    main = <WebAccountView key={webAccount.id} account={webAccount} />;
  } else if (narrow) {
    main = activeChat ? <ChatView key={activeChat.id} chat={activeChat} onBack={() => openChat(null)} /> : <ChatList className="w-full min-w-0 flex-1 border-r-0" />;
  } else {
    main = (
      <>
        <ChatList />
        {activeChat ? <ChatView key={activeChat.id} chat={activeChat} /> : accounts.length === 0 ? <Onboarding /> : <NoChatSelected onPalette={openPalette} />}
      </>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {!online && (
        <div role="status" className="bg-warn-soft py-1 text-center text-xs font-medium text-warn">
          Connection to the server lost. Reconnecting…
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        {/* Settings covers the chats without closing them, so they are just as they were afterwards. */}
        <div className="flex min-w-0 flex-1" inert={settingsOpen}>
          {showRail && <AccountRail onPalette={openPalette} />}
          {narrow && view === 'chats' && !activeChat && accounts.length === 0 ? <Onboarding /> : main}
        </div>
        {dialog?.type === 'settings' && <SettingsPage section={dialog.section} />}
      </div>
      {dialogs}
      {palette && <CommandPalette onClose={() => setPalette(false)} onShortcuts={openShortcuts} />}
      <Toasts />
      <UpdateNotice />
      <span className="sr-only">
        <Keyboard /> Press {isMac ? 'Command' : 'Control'} K to search
      </span>
    </div>
  );
}
