import type { ChatDTO } from '@aochat/shared';
import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  CheckCheck,
  Megaphone,
  MoreHorizontal,
  Pin,
  PinOff,
  Search,
  Settings2,
  Users,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { urls } from '../lib/api';
import { desktop } from '../lib/desktop';
import { listTime } from '../lib/format';
import { selectVisibleChats, useApp, type ChatFilter } from '../store';
import { Avatar } from './Avatar';
import { PlatformGlyph, PLATFORM_META } from './PlatformIcon';
import { Menu, type MenuItem } from './ui';

const FILTERS: Array<{ id: ChatFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'archived', label: 'Archived' },
];

export const CHAT_SEARCH_ID = 'chat-search';

function chatMenuItems(chat: ChatDTO): MenuItem[] {
  const { updateChat, markRead } = useApp.getState();
  const items: MenuItem[] = [];
  if (chat.unreadCount > 0) items.push({ label: 'Mark as read', icon: <CheckCheck size={16} />, onSelect: () => markRead(chat.id) });
  items.push(
    {
      label: chat.pinned ? 'Unpin' : 'Pin to top',
      icon: chat.pinned ? <PinOff size={16} /> : <Pin size={16} />,
      onSelect: () => void updateChat(chat.id, { pinned: !chat.pinned }),
    },
    {
      label: chat.muted ? 'Unmute' : 'Mute notifications',
      icon: chat.muted ? <Bell size={16} /> : <BellOff size={16} />,
      onSelect: () => void updateChat(chat.id, { muted: !chat.muted }),
    },
    {
      label: chat.archived ? 'Unarchive' : 'Archive',
      icon: chat.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />,
      onSelect: () => void updateChat(chat.id, { archived: !chat.archived }),
    },
  );
  return items;
}

function ChatRow({
  chat,
  active,
  accountLabel,
  compact,
  onMenu,
}: {
  chat: ChatDTO;
  active: boolean;
  accountLabel?: string;
  compact: boolean;
  onMenu: (chat: ChatDTO, x: number, y: number) => void;
}) {
  const openChat = useApp((s) => s.openChat);
  const showSender = chat.lastMessageSender && (chat.type === 'group' || chat.lastMessageSender === 'You');
  return (
    <div
      className={`group relative flex items-center transition ${active ? 'bg-accent-soft' : 'hover:bg-hover'}`}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(chat, e.clientX, e.clientY);
      }}
    >
      {active && <span className="absolute inset-y-1 left-0 w-1 rounded-r bg-accent" aria-hidden />}
      <button
        onClick={() => openChat(chat.id)}
        aria-current={active ? 'true' : undefined}
        className={`flex min-w-0 flex-1 items-center gap-3 px-3 text-left ${compact ? 'py-1.5' : 'py-2.5'}`}
      >
        <Avatar name={chat.title} src={chat.hasAvatar ? urls.chatAvatar(chat.id) : null} platform={chat.platform} size={compact ? 36 : 46} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {chat.type === 'group' && <Users size={13} className="shrink-0 text-ink-faint" />}
            {chat.type === 'channel' && <Megaphone size={13} className="shrink-0 text-ink-faint" />}
            <span className={`truncate text-sm text-ink ${chat.unreadCount > 0 ? 'font-bold' : 'font-semibold'}`}>{chat.title}</span>
            {chat.muted && <BellOff size={12} className="shrink-0 text-ink-faint" aria-label="Muted" />}
            <span className={`ml-auto shrink-0 text-xs ${chat.unreadCount > 0 && !chat.muted ? 'font-semibold text-accent-text' : 'text-ink-faint'}`}>
              {listTime(chat.lastMessageAt)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2">
            <span className={`truncate text-sm ${chat.unreadCount > 0 ? 'text-ink-soft' : 'text-ink-muted'}`}>
              {showSender && <span className="text-ink-soft">{chat.lastMessageSender}: </span>}
              {chat.lastMessagePreview || <span className="italic">No messages</span>}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {chat.pinned && <Pin size={12} className="text-ink-faint" aria-label="Pinned" />}
              {chat.unreadCount > 0 && (
                <span
                  className={`min-w-5 rounded-full px-1.5 text-center text-[11px] leading-5 font-semibold text-white ${
                    chat.muted ? 'bg-slate-400 dark:bg-slate-600' : 'bg-accent'
                  }`}
                >
                  {chat.unreadCount > 999 ? '999+' : chat.unreadCount}
                </span>
              )}
            </span>
          </div>
          {accountLabel && !compact && <div className="mt-0.5 truncate text-[11px] text-ink-faint">{accountLabel}</div>}
        </div>
      </button>
      <button
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu(chat, r.left, r.bottom + 4);
        }}
        className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-md bg-surface p-1 text-ink-muted shadow-sm group-hover:block hover:text-ink focus:block"
        aria-label={`Actions for ${chat.title}`}
        title="More actions"
      >
        <MoreHorizontal size={16} />
      </button>
    </div>
  );
}

export function ChatList({ className = 'w-[340px]' }: { className?: string }) {
  const chatMap = useApp((s) => s.chats);
  const accounts = useApp((s) => s.accounts);
  const scope = useApp((s) => s.scope);
  const filter = useApp((s) => s.filter);
  const search = useApp((s) => s.search);
  const activeChatId = useApp((s) => s.activeChatId);
  const compact = useApp((s) => s.settings.density === 'compact');
  const setFilter = useApp((s) => s.setFilter);
  const setSearch = useApp((s) => s.setSearch);
  const setDialog = useApp((s) => s.setDialog);
  const [menu, setMenu] = useState<{ chat: ChatDTO; x: number; y: number } | null>(null);

  const chats = useMemo(
    () => selectVisibleChats({ chats: chatMap, accounts, scope, filter, search }),
    [chatMap, accounts, scope, filter, search],
  );
  const account = scope === 'all' ? null : accounts.find((a) => a.id === scope);
  const multiAccount = accounts.length > 1 && scope === 'all';
  const accountNames = useMemo(() => new Map(accounts.map((a) => [a.id, a.displayName])), [accounts]);
  const unreadInView = chats.reduce((n, c) => n + (c.muted ? 0 : c.unreadCount), 0);

  return (
    <section className={`flex shrink-0 flex-col border-r border-line bg-surface ${className}`} aria-label="Chats">
      <header className="px-4 pt-4 pb-2">
        <div className="flex items-center gap-2">
          {account && (
            <span className="text-ink-faint" title={PLATFORM_META[account.platform].name}>
              <PlatformGlyph platform={account.platform} size={18} />
            </span>
          )}
          <h1 className="min-w-0 flex-1 truncate text-lg font-bold text-ink">{account ? account.displayName : 'All chats'}</h1>
          {unreadInView > 0 && <span className="text-xs font-medium text-ink-muted">{unreadInView} unread</span>}
          {account && (
            <button
              className="rounded-md p-1 text-ink-muted hover:bg-muted"
              onClick={() => setDialog({ type: 'account', accountId: account.id })}
              aria-label="Account settings"
              title="Account settings"
            >
              <Settings2 size={18} />
            </button>
          )}
        </div>
        {account && account.status !== 'connected' && (
          <div className="mt-2 rounded-md bg-warn-soft px-2 py-1.5 text-xs text-warn">
            {account.status === 'connecting' ? 'Connecting…' : (account.statusMessage ?? `Status: ${account.status}`)}
          </div>
        )}
        <div className="relative mt-3">
          <Search size={16} className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-faint" />
          <input
            id={CHAT_SEARCH_ID}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearch('');
                e.currentTarget.blur();
              }
            }}
            placeholder="Search chats"
            aria-label="Search chats"
            className="w-full rounded-lg bg-muted py-2 pr-8 pl-9 text-sm text-ink outline-none placeholder:text-ink-faint focus:ring-2 focus:ring-accent"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-ink-faint hover:text-ink"
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="mt-3 flex gap-1" role="tablist" aria-label="Filter chats">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                filter === f.id ? 'bg-accent text-white' : 'bg-muted text-ink-soft hover:bg-muted-strong'
              }`}
            >
              {f.id === 'archived' && <Archive size={12} className="-mt-0.5 mr-1 inline" />}
              {f.label}
            </button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {chats.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-ink-muted">
            {accounts.length === 0
              ? 'Connect an account to see your chats here.'
              : search
                ? 'No chats match your search.'
                : filter === 'unread'
                  ? 'You are all caught up. 🎉'
                  : filter === 'archived'
                    ? 'Nothing archived.'
                    : desktop && accounts.every((a) => a.kind === 'web')
                      ? 'New messages from all your accounts appear here as they arrive. Open an account on the left to see its existing chats.'
                      : 'No chats yet. They appear here as soon as the account syncs.'}
          </div>
        ) : (
          chats.map((c) => (
            <ChatRow
              key={c.id}
              chat={c}
              active={c.id === activeChatId}
              compact={compact}
              accountLabel={multiAccount ? accountNames.get(c.accountId) : undefined}
              onMenu={(chat, x, y) => setMenu({ chat, x, y })}
            />
          ))
        )}
      </div>
      {menu && <Menu x={menu.x} y={menu.y} items={chatMenuItems(menu.chat)} onClose={() => setMenu(null)} />}
    </section>
  );
}
