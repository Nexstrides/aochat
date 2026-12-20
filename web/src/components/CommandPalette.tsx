import { Inbox, Keyboard, LogOut, Moon, Plus, Search, Settings, ShieldCheck, Sun, User, Users } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { urls } from '../lib/api';
import { desktop, useOverlay } from '../lib/desktop';
import { useApp } from '../store';
import { AccountIcon } from './AccountIcon';
import { Avatar } from './Avatar';
import { Kbd, stopEscape } from './ui';

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  badge?: number;
  run: () => void;
}

/** Score how well a query matches text: prefix > word start > substring > subsequence. */
function score(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  if (t.startsWith(q)) return 100;
  if (t.split(/[\s#·,]+/).some((w) => w.startsWith(q))) return 80;
  if (t.includes(q)) return 60;
  let i = 0;
  for (const ch of t) if (ch === q[i]) i++;
  return i === q.length ? 20 : 0;
}

export function CommandPalette({ onClose, onShortcuts }: { onClose: () => void; onShortcuts: () => void }) {
  const chats = useApp((s) => s.chats);
  const accounts = useApp((s) => s.accounts);
  const settings = useApp((s) => s.settings);
  useOverlay();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Before the first paint, so keys typed right after opening are not lost.
  useLayoutEffect(() => inputRef.current?.focus(), []);
  // Escape closes the palette wherever the keyboard focus is.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      stopEscape(e);
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const commands = useMemo<Command[]>(() => {
    const s = useApp.getState();
    const accountName = new Map(accounts.map((a) => [a.id, a.displayName]));
    const enabled = new Set(accounts.filter((a) => a.enabled).map((a) => a.id));
    const dark = document.documentElement.classList.contains('dark');

    const chatCommands: Command[] = Object.values(chats)
      .filter((c) => enabled.has(c.accountId))
      .map((c) => ({
        id: `chat:${c.id}`,
        label: c.title,
        hint: accountName.get(c.accountId),
        badge: c.unreadCount,
        icon: <Avatar name={c.title} src={c.hasAvatar ? urls.chatAvatar(c.id) : null} platform={c.platform} size={28} />,
        run: () => s.openChat(c.id),
      }));
    const accountCommands: Command[] = accounts.map((a) => ({
      id: `account:${a.id}`,
      label: `Go to ${a.displayName}`,
      hint: 'Account',
      icon: <AccountIcon account={a} size={28} />,
      run: () => s.setScope(a.id),
    }));
    const actions: Command[] = [
      { id: 'inbox', label: 'All chats', icon: <Inbox size={18} />, run: () => s.setScope('all') },
      { id: 'add', label: 'Add an account', icon: <Plus size={18} />, run: () => s.setDialog({ type: 'addAccount' }) },
      { id: 'contacts', label: 'Open contacts', icon: <Users size={18} />, run: () => s.setView('contacts') },
      {
        id: 'theme',
        label: dark ? 'Switch to light theme' : 'Switch to dark theme',
        icon: dark ? <Sun size={18} /> : <Moon size={18} />,
        run: () => void s.saveSettings({ ...settings, theme: dark ? 'light' : 'dark' }),
      },
      { id: 'settings', label: 'Settings', icon: <Settings size={18} />, run: () => s.setDialog({ type: 'settings' }) },
      ...(desktop && accounts.some((a) => a.kind === 'web' && a.enabled)
        ? [
            {
              id: 'addresses',
              label: 'Check the address of every app',
              icon: <ShieldCheck size={18} />,
              run: () => {
                s.setDialog({ type: 'settings', section: 'proxy' });
                void s.checkAllAddresses();
              },
            },
          ]
        : []),
      { id: 'profile', label: 'Your profile', icon: <User size={18} />, run: () => s.setDialog({ type: 'profile' }) },
      { id: 'shortcuts', label: 'Keyboard shortcuts', icon: <Keyboard size={18} />, run: onShortcuts },
      { id: 'signout', label: 'Sign out', icon: <LogOut size={18} />, run: () => void s.signOut() },
    ];

    const q = query.trim();
    if (!q) {
      // With no query: unread and recent chats first, then actions.
      const recent = [...chatCommands]
        .sort((a, b) => {
          const ca = chats[a.id.slice(5)]!;
          const cb = chats[b.id.slice(5)]!;
          return Number(cb.unreadCount > 0) - Number(ca.unreadCount > 0) || (cb.lastMessageAt ?? 0) - (ca.lastMessageAt ?? 0);
        })
        .slice(0, 6);
      return [...recent, ...actions];
    }
    return [...chatCommands, ...accountCommands, ...actions]
      .map((c) => {
        const base = score(c.label, q);
        // Unread chats win ties, but only among real matches.
        return { c, s: base > 0 ? base + (c.badge ? 1 : 0) : 0 };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 12)
      .map((x) => x.c);
  }, [chats, accounts, settings, query, onShortcuts]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const run = (cmd: Command | undefined) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return createPortal(
    <div
      className="animate-fade-in fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[12vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="dialog" aria-label="Command palette" className="w-full max-w-lg overflow-hidden rounded-xl border border-line bg-raised shadow-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={18} className="text-ink-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, commands.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(commands[index]);
              }
            }}
            placeholder="Search chats, accounts and commands…"
            aria-label="Search chats, accounts and commands"
            className="h-12 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-faint focus-visible:outline-none"
          />
          <Kbd>Esc</Kbd>
        </div>
        <div ref={listRef} className="max-h-[50vh] overflow-y-auto py-1" role="listbox">
          {commands.length === 0 && <div className="px-4 py-6 text-center text-sm text-ink-muted">Nothing matches “{query}”.</div>}
          {commands.map((c, i) => (
            <button
              key={c.id}
              data-index={i}
              role="option"
              aria-selected={i === index}
              onMouseMove={() => setIndex(i)}
              onClick={() => run(c)}
              className={`flex w-full items-center gap-3 px-4 py-2 text-left ${i === index ? 'bg-accent-soft' : ''}`}
            >
              <span className="flex w-7 shrink-0 justify-center text-ink-muted">{c.icon}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-ink">{c.label}</span>
              {c.hint && <span className="shrink-0 truncate text-xs text-ink-faint">{c.hint}</span>}
              {c.badge ? (
                <span className="min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] leading-5 font-semibold text-white">{c.badge}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
