import type { AccountDTO, SidebarSize } from '@aochat/shared';
import { Inbox, Plus, Search, Settings, Users } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { desktop } from '../lib/desktop';
import { accountUnread, totalUnread, useApp, type Unread } from '../store';
import { AccountIcon } from './AccountIcon';
import { Avatar } from './Avatar';

/** Working accounts show no dot, so the icon stays clear and a dot always means something. */
const STATUS_DOT: Record<AccountDTO['status'], string | null> = {
  connected: null,
  connecting: 'bg-amber-400 animate-pulse',
  disconnected: 'bg-slate-400',
  auth_required: 'bg-red-500',
  error: 'bg-red-500',
};

/** Pixel sizes of the sidebar for each setting. */
const SIZES: Record<SidebarSize, { rail: number; button: number; icon: number; glyph: number }> = {
  small: { rail: 56, button: 36, icon: 30, glyph: 18 },
  medium: { rail: 64, button: 42, icon: 36, glyph: 20 },
  large: { rail: 76, button: 50, icon: 44, glyph: 23 },
};

function Badge({ unread: { count: n, attention } }: { unread: Unread }) {
  if (n <= 0) {
    return attention ? <span className="absolute -top-0.5 -right-0.5 h-3 w-3 rounded-full bg-red-500 ring-2 ring-rail" aria-label="Unread messages" /> : null;
  }
  return (
    <span className="pointer-events-none absolute -top-1.5 -right-2 min-w-[18px] rounded-full bg-red-500 px-1 text-center text-[10px] leading-[18px] font-semibold text-white ring-2 ring-rail">
      {n > 99 ? '99+' : n}
    </span>
  );
}

function RailButton({ active, label, size, onClick, children }: { active: boolean; label: string; size: number; onClick: () => void; children: ReactNode }) {
  return (
    <button
      title={label}
      aria-label={label}
      onClick={onClick}
      style={{ width: size, height: size }}
      className={`relative flex shrink-0 items-center justify-center rounded-xl transition ${active ? 'bg-accent text-white' : 'text-slate-300 hover:bg-white/10'}`}
    >
      {children}
    </button>
  );
}

export function AccountRail({ onPalette }: { onPalette: () => void }) {
  const accounts = useApp((s) => s.accounts);
  const chats = useApp((s) => s.chats);
  const webStates = useApp((s) => s.webStates);
  const scope = useApp((s) => s.scope);
  const view = useApp((s) => s.view);
  const setScope = useApp((s) => s.setScope);
  const setView = useApp((s) => s.setView);
  const setDialog = useApp((s) => s.setDialog);
  const user = useApp((s) => s.user);
  const px = SIZES[useApp((s) => s.settings.sidebarSize)] ?? SIZES.small;
  const unreadState = { chats, webStates, scope, view, accounts };

  /** Accounts that would look identical (same app, same logo) are numbered. */
  const numbers = useMemo(() => {
    const out = new Map<string, string>();
    for (const a of accounts) {
      const twins = accounts.filter((b) => b.platform === a.platform && b.icon.type === 'app' && a.icon.type === 'app');
      if (twins.length > 1) out.set(a.id, String(twins.indexOf(a) + 1));
    }
    return out;
  }, [accounts]);

  /** Browser-based accounts run in the desktop shell, which knows how they are doing. */
  const statusOf = (a: AccountDTO): { dot: string | null; text: string | null } => {
    if (a.kind !== 'web') return { dot: STATUS_DOT[a.status], text: a.statusMessage };
    if (!a.enabled) return { dot: STATUS_DOT.disconnected, text: 'Turned off' };
    if (!desktop) return { dot: STATUS_DOT.disconnected, text: 'Runs in the desktop app' };
    const web = webStates[a.id];
    if (web?.status === 'error') return { dot: STATUS_DOT.error, text: web.error };
    return { dot: web?.status === 'ready' ? STATUS_DOT.connected : STATUS_DOT.connecting, text: null };
  };

  return (
    <nav style={{ width: px.rail }} className="flex shrink-0 flex-col items-center gap-1.5 bg-rail py-3" aria-label="Accounts and navigation">
      <RailButton active={view === 'chats' && scope === 'all'} label="All chats" size={px.button} onClick={() => setScope('all')}>
        <Inbox size={px.glyph} />
        <Badge unread={totalUnread(unreadState)} />
      </RailButton>
      <div className="my-1 h-px w-7 shrink-0 bg-white/15" />
      {/* Spans the whole sidebar so rings and badges around the icons are never cut off. */}
      <div data-testid="rail-accounts" className="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-2.5 overflow-x-hidden overflow-y-auto py-1.5">
        {accounts.map((a) => {
          const status = statusOf(a);
          const active = view === 'chats' && scope === a.id;
          return (
            <div key={a.id} className="relative shrink-0">
              <button
                title={`${a.displayName}${status.text ? ` — ${status.text}` : ''}\nRight-click for settings`}
                aria-label={a.displayName}
                aria-current={active ? 'true' : undefined}
                onClick={() => setScope(a.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setDialog({ type: 'account', accountId: a.id });
                }}
                className={`relative block rounded-full transition ${
                  active ? 'ring-2 ring-white ring-offset-2 ring-offset-rail' : 'hover:ring-2 hover:ring-white/40 hover:ring-offset-2 hover:ring-offset-rail'
                } ${a.enabled ? '' : 'opacity-40'}`}
              >
                <AccountIcon account={a} size={px.icon} label={numbers.get(a.id)} />
                {status.dot && <span className={`absolute -bottom-1 -left-1 h-2.5 w-2.5 rounded-full ring-2 ring-rail ${status.dot}`} />}
              </button>
              <Badge unread={accountUnread(unreadState, a)} />
            </div>
          );
        })}
        <RailButton active={false} label="Add account" size={px.button} onClick={() => setDialog({ type: 'addAccount' })}>
          <Plus size={px.glyph} />
        </RailButton>
      </div>
      <div className="my-1 h-px w-7 shrink-0 bg-white/15" />
      <RailButton active={false} label="Search (Ctrl+K)" size={px.button} onClick={onPalette}>
        <Search size={px.glyph} />
      </RailButton>
      <RailButton active={view === 'contacts'} label="Contacts" size={px.button} onClick={() => setView('contacts')}>
        <Users size={px.glyph} />
      </RailButton>
      <RailButton active={false} label="Settings" size={px.button} onClick={() => setDialog({ type: 'settings' })}>
        <Settings size={px.glyph} />
      </RailButton>
      {user && (
        <button
          title={`${user.name} (${user.email})`}
          aria-label="Your profile"
          onClick={() => setDialog({ type: 'profile' })}
          className="mt-1 shrink-0 rounded-full hover:ring-2 hover:ring-white/40"
        >
          <Avatar name={user.name} size={px.icon} />
        </button>
      )}
    </nav>
  );
}
