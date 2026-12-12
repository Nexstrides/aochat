import { mediaLabel, type ChatDTO, type MessageDTO } from '@aochat/shared';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  FileText,
  Loader2,
  MapPin,
  MessageSquare,
  Pin,
  PinOff,
  Reply,
  Send,
  Smile,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { urls } from '../lib/api';
import { dayHeading, formatBytes, linkify, messageTime, sameDay } from '../lib/format';
import { useApp } from '../store';
import { Avatar } from './Avatar';
import { PlatformGlyph } from './PlatformIcon';
import { EmojiPicker, Lightbox } from './ui';

const GROUP_GAP_MS = 5 * 60 * 1000;

function RichText({ text }: { text: string }) {
  return (
    <>
      {linkify(text).map((part, i) =>
        part.href ? (
          <a key={i} href={part.href} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">
            {part.text}
          </a>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function MediaBlock({ message, outgoing, onZoom }: { message: MessageDTO; outgoing: boolean; onZoom: (src: string) => void }) {
  const media = message.media!;
  const src = urls.media(message.chatId, message.id);
  const mime = media.mime ?? '';
  const chip = (icon: ReactNode, label: string, extra?: ReactNode) => (
    <div className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${outgoing ? 'bg-white/15' : 'bg-muted'}`}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {extra}
    </div>
  );

  if (media.downloadable && !message.id.startsWith('pending-')) {
    if (media.kind === 'photo' || (media.kind === 'sticker' && /^image\/(webp|png)$/.test(mime))) {
      return (
        <button type="button" onClick={() => media.kind === 'photo' && onZoom(src)} className="block cursor-zoom-in">
          <img
            src={src}
            alt={mediaLabel(media)}
            loading="lazy"
            className={`rounded-lg object-contain ${media.kind === 'sticker' ? 'max-h-40' : 'max-h-80 max-w-full'}`}
          />
        </button>
      );
    }
    if (media.kind === 'gif' || (media.kind === 'sticker' && mime === 'video/webm')) {
      return <video src={src} autoPlay loop muted playsInline className="max-h-72 rounded-lg" />;
    }
    if (media.kind === 'video') return <video src={src} controls preload="metadata" className="max-h-80 max-w-full rounded-lg" />;
    if (media.kind === 'voice' || media.kind === 'audio') return <audio src={src} controls preload="none" className="w-64 max-w-full" />;
    if (media.kind === 'file' || media.kind === 'sticker') {
      return chip(
        <FileText size={18} />,
        media.name ?? 'File',
        <a href={src} download={media.name ?? undefined} className="flex shrink-0 items-center gap-1 text-xs opacity-80 hover:opacity-100">
          {formatBytes(media.size)} <Download size={14} />
        </a>,
      );
    }
  }
  if (media.kind === 'location') return chip(<MapPin size={18} />, media.name ?? 'Location');
  return chip(<FileText size={18} />, mediaLabel(media));
}

function StatusIcon({ message, onRetry }: { message: MessageDTO; onRetry: () => void }) {
  switch (message.status) {
    case 'pending':
      return <Clock size={13} aria-label="Sending" />;
    case 'failed':
      return (
        <button onClick={onRetry} className="flex items-center gap-1 font-medium text-white underline" title="Retry">
          <AlertCircle size={13} /> Retry
        </button>
      );
    case 'read':
      return <CheckCheck size={14} aria-label="Read" />;
    default:
      return <Check size={14} aria-label="Sent" />;
  }
}

function BubbleActions({ onReply, onCopy, side }: { onReply: () => void; onCopy?: () => void; side: 'left' | 'right' }) {
  return (
    <div className={`flex items-center self-center opacity-0 transition group-hover:opacity-100 focus-within:opacity-100 ${side === 'left' ? 'mr-1' : 'ml-1'}`}>
      <button onClick={onReply} className="rounded-md p-1 text-ink-faint hover:bg-muted-strong hover:text-ink" title="Reply" aria-label="Reply">
        <Reply size={14} />
      </button>
      {onCopy && (
        <button onClick={onCopy} className="rounded-md p-1 text-ink-faint hover:bg-muted-strong hover:text-ink" title="Copy text" aria-label="Copy text">
          <Copy size={14} />
        </button>
      )}
    </div>
  );
}

function Bubble({
  message,
  chat,
  showSender,
  compact,
  onReply,
  onRetry,
  onCopy,
  onZoom,
}: {
  message: MessageDTO;
  chat: ChatDTO;
  showSender: boolean;
  compact: boolean;
  onReply: () => void;
  onRetry: () => void;
  onCopy: () => void;
  onZoom: (src: string) => void;
}) {
  if (message.kind === 'service') {
    return (
      <div className="my-2 flex justify-center">
        <span className="rounded-full bg-muted-strong/80 px-3 py-1 text-xs text-ink-soft">{message.text}</span>
      </div>
    );
  }
  const out = message.outgoing;
  const gap = showSender ? (compact ? 'mt-1.5' : 'mt-2.5') : 'mt-0.5';
  const actions = <BubbleActions onReply={onReply} onCopy={message.text ? onCopy : undefined} side={out ? 'left' : 'right'} />;
  return (
    <div className={`group flex ${out ? 'justify-end' : 'justify-start'} ${gap}`}>
      {out && actions}
      <div
        className={`max-w-[min(75%,36rem)] rounded-2xl shadow-sm ${compact ? 'px-2.5 py-1' : 'px-3 py-1.5'} ${
          out ? 'rounded-br-md bg-accent text-white' : 'rounded-bl-md bg-bubble-in text-ink'
        } ${message.status === 'failed' ? 'opacity-70' : ''}`}
      >
        {showSender && !out && chat.type !== 'private' && message.senderName && (
          <div className="mb-0.5 text-xs font-semibold text-accent-text">{message.senderName}</div>
        )}
        {message.replyTo && (
          <div className={`mb-1 border-l-2 pl-2 text-xs ${out ? 'border-white/60 text-white/85' : 'border-accent text-ink-muted'}`}>
            <div className="font-semibold">{message.replyTo.senderName ?? 'Reply'}</div>
            <div className="line-clamp-2">{message.replyTo.text ?? 'Original message'}</div>
          </div>
        )}
        {message.media && (
          <div className="mb-1">
            <MediaBlock message={message} outgoing={out} onZoom={onZoom} />
          </div>
        )}
        {message.text && (
          <div className="text-[15px] leading-snug break-words whitespace-pre-wrap">
            <RichText text={message.text} />
          </div>
        )}
        <div className={`mt-0.5 flex items-center justify-end gap-1 text-[11px] ${out ? 'text-white/70' : 'text-ink-faint'}`}>
          {message.editedAt && <span>edited</span>}
          <time dateTime={new Date(message.timestamp).toISOString()}>{messageTime(message.timestamp)}</time>
          {out && <StatusIcon message={message} onRetry={onRetry} />}
        </div>
      </div>
      {!out && actions}
    </div>
  );
}

function Composer({ chat, disabledReason }: { chat: ChatDTO; disabledReason: string | null }) {
  const draft = useApp((s) => s.drafts[chat.id] ?? '');
  const replyTo = useApp((s) => s.replyTo[chat.id] ?? null);
  const setDraft = useApp((s) => s.setDraft);
  const setReplyTo = useApp((s) => s.setReplyTo);
  const send = useApp((s) => s.send);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [emoji, setEmoji] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  useEffect(() => {
    // Phones would pop the keyboard over the conversation, so only autofocus with a fine pointer.
    if (window.matchMedia('(pointer: fine)').matches) ref.current?.focus();
  }, [chat.id, replyTo]);

  if (disabledReason) {
    return <div className="border-t border-line bg-surface px-4 py-3 text-center text-sm text-ink-muted">{disabledReason}</div>;
  }

  const submit = () => {
    if (!draft.trim()) return;
    void send(chat.id, draft);
    setEmoji(false);
  };

  const insert = (text: string) => {
    const el = ref.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    setDraft(chat.id, draft.slice(0, start) + text + draft.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };

  return (
    <div className="border-t border-line bg-surface px-3 py-3 sm:px-4">
      {replyTo && (
        <div className="animate-slide-up mb-2 flex items-start gap-2 rounded-lg border-l-4 border-accent bg-muted px-3 py-1.5">
          <div className="min-w-0 flex-1 text-sm">
            <div className="font-semibold text-accent-text">Replying to {replyTo.outgoing ? 'yourself' : (replyTo.senderName ?? 'message')}</div>
            <div className="truncate text-ink-soft">{replyTo.text || (replyTo.media ? mediaLabel(replyTo.media) : '')}</div>
          </div>
          <button onClick={() => setReplyTo(chat.id, null)} className="rounded p-0.5 text-ink-faint hover:bg-muted-strong" aria-label="Cancel reply">
            <X size={16} />
          </button>
        </div>
      )}
      <div className="relative flex items-end gap-2">
        {emoji && <EmojiPicker onPick={insert} onClose={() => setEmoji(false)} />}
        <button
          type="button"
          onClick={() => setEmoji((v) => !v)}
          className={`flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl text-ink-muted transition hover:bg-muted hover:text-ink ${emoji ? 'bg-muted text-ink' : ''}`}
          aria-label="Insert emoji"
          aria-expanded={emoji}
        >
          <Smile size={20} />
        </button>
        <textarea
          ref={ref}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(chat.id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
            if (e.key === 'Escape' && replyTo) {
              e.stopPropagation();
              setReplyTo(chat.id, null);
            }
          }}
          placeholder="Write a message…"
          aria-label={`Message ${chat.title}`}
          className="max-h-[200px] min-h-[42px] flex-1 resize-none rounded-xl bg-muted px-4 py-2.5 text-[15px] text-ink outline-none placeholder:text-ink-faint focus:ring-2 focus:ring-accent"
        />
        <button
          onClick={submit}
          disabled={!draft.trim()}
          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl bg-accent text-white transition hover:bg-accent-strong disabled:opacity-40"
          aria-label="Send"
        >
          <Send size={18} />
        </button>
      </div>
    </div>
  );
}

export function ChatView({ chat, onBack }: { chat: ChatDTO; onBack?: () => void }) {
  const state = useApp((s) => s.messages[chat.id]);
  const account = useApp((s) => s.accounts.find((a) => a.id === chat.accountId));
  const compact = useApp((s) => s.settings.density === 'compact');
  const loadMessages = useApp((s) => s.loadMessages);
  const updateChat = useApp((s) => s.updateChat);
  const setReplyTo = useApp((s) => s.setReplyTo);
  const retry = useApp((s) => s.retry);
  const toast = useApp((s) => s.toast);
  const scroller = useRef<HTMLDivElement>(null);
  const items = state?.items ?? [];
  const firstId = items[0]?.id;
  const lastId = items.at(-1)?.id;
  const prevFirst = useRef<{ id?: string; height: number }>({ height: 0 });
  const stickToBottom = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [missed, setMissed] = useState(0);
  const [zoom, setZoom] = useState<string | null>(null);

  // Remember how many messages were unread when the chat opened, to draw the "new messages" divider.
  const [initialUnread] = useState(() => useApp.getState().openedUnread);
  const [dividerId, setDividerId] = useState<string | null>(null);
  const placedDivider = useRef(false);

  useEffect(() => {
    if (placedDivider.current || !state?.loaded || !items.length) return;
    placedDivider.current = true;
    if (initialUnread <= 0) return;
    let remaining = initialUnread;
    for (let i = items.length - 1; i >= 0; i--) {
      if (!items[i]!.outgoing && items[i]!.kind !== 'service') remaining--;
      if (remaining === 0) {
        setDividerId(items[i]!.id);
        break;
      }
    }
  }, [state?.loaded, items, initialUnread]);

  // Keep the reading position when older messages are prepended, otherwise follow new ones.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (prevFirst.current.id && firstId !== prevFirst.current.id && prevFirst.current.height) {
      el.scrollTop += el.scrollHeight - prevFirst.current.height;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirst.current = { id: firstId, height: el.scrollHeight };
  }, [firstId, lastId, items.length]);

  // Jump to the first unread message once the divider is placed.
  useLayoutEffect(() => {
    if (!dividerId) return;
    const el = scroller.current?.querySelector(`[data-divider]`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      stickToBottom.current = false;
    }
  }, [dividerId]);

  // Count messages that arrive while the reader is scrolled up.
  const lastSeen = useRef(lastId);
  useEffect(() => {
    if (lastId === lastSeen.current) return;
    const last = items.at(-1);
    if (!stickToBottom.current && last && !last.outgoing) setMissed((n) => n + 1);
    if (last?.outgoing) {
      // Sending always brings you to the latest message.
      stickToBottom.current = true;
      scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    }
    lastSeen.current = lastId;
  }, [lastId, items]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    stickToBottom.current = bottom;
    setAtBottom(bottom);
    if (bottom) setMissed(0);
    prevFirst.current.height = el.scrollHeight;
    if (el.scrollTop < 200 && state?.hasMore && !state.loading) void loadMessages(chat.id, true);
  };

  const jumpToLatest = () => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setMissed(0);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ kind: 'info', title: 'Copied to clipboard' });
    } catch {
      toast({ kind: 'error', title: 'Could not copy', body: 'The browser blocked clipboard access.' });
    }
  };

  const disabledReason = !chat.canSend
    ? 'You can only read this chat.'
    : account && account.status !== 'connected'
      ? `${account.displayName} is ${account.status === 'connecting' ? 'connecting…' : 'offline'}. Sending is unavailable.`
      : null;

  const kind = chat.type === 'private' ? 'Direct message' : chat.type === 'bot' ? 'Bot' : chat.type === 'channel' ? 'Channel' : 'Group';

  return (
    <section className="relative flex min-w-0 flex-1 flex-col bg-canvas" aria-label={`Conversation with ${chat.title}`}>
      <header className="flex items-center gap-3 border-b border-line bg-surface px-3 py-2.5 sm:px-4">
        {onBack && (
          <button onClick={onBack} className="-ml-1 rounded-md p-1.5 text-ink-muted hover:bg-muted" aria-label="Back to chats">
            <ArrowLeft size={20} />
          </button>
        )}
        <Avatar name={chat.title} src={chat.hasAvatar ? urls.chatAvatar(chat.id) : null} platform={chat.platform} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-ink">{chat.title}</div>
          <div className="flex items-center gap-1.5 truncate text-xs text-ink-muted">
            <span>{kind}</span>
            {account && (
              <>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1">
                  <PlatformGlyph platform={account.platform} size={11} />
                  {account.displayName}
                </span>
              </>
            )}
            {state?.source === 'cache' && <span className="rounded bg-warn-soft px-1.5 text-warn">saved copy</span>}
          </div>
        </div>
        <div className="flex items-center gap-0.5 text-ink-muted">
          <button className="rounded-md p-2 hover:bg-muted" title={chat.pinned ? 'Unpin' : 'Pin'} aria-label={chat.pinned ? 'Unpin' : 'Pin'} onClick={() => updateChat(chat.id, { pinned: !chat.pinned })}>
            {chat.pinned ? <PinOff size={18} /> : <Pin size={18} />}
          </button>
          <button className="rounded-md p-2 hover:bg-muted" title={chat.muted ? 'Unmute' : 'Mute'} aria-label={chat.muted ? 'Unmute' : 'Mute'} onClick={() => updateChat(chat.id, { muted: !chat.muted })}>
            {chat.muted ? <Bell size={18} /> : <BellOff size={18} />}
          </button>
          <button
            className="rounded-md p-2 hover:bg-muted"
            title={chat.archived ? 'Unarchive' : 'Archive'}
            aria-label={chat.archived ? 'Unarchive' : 'Archive'}
            onClick={() => updateChat(chat.id, { archived: !chat.archived })}
          >
            {chat.archived ? <ArchiveRestore size={18} /> : <Archive size={18} />}
          </button>
        </div>
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6" role="log" aria-live="polite">
        {state?.loading && items.length > 0 && (
          <div className="flex justify-center py-2 text-ink-faint">
            <Loader2 className="animate-spin" size={18} />
          </div>
        )}
        {!state?.hasMore && items.length > 0 && <div className="py-3 text-center text-xs text-ink-faint">Beginning of the conversation</div>}
        {items.length === 0 && state?.loading && (
          <div className="space-y-3 py-4" aria-label="Loading messages">
            {[60, 40, 72, 30, 55].map((w, i) => (
              <div key={i} className={`flex ${i % 2 ? 'justify-end' : 'justify-start'}`}>
                <div className="h-9 animate-pulse rounded-2xl bg-muted-strong" style={{ width: `${w}%` }} />
              </div>
            ))}
          </div>
        )}
        {items.length === 0 && state?.loaded && !state.loading && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-ink-faint">
            <MessageSquare size={32} />
            <span className="text-sm">No messages yet. Say hello!</span>
          </div>
        )}
        {state?.error && (
          <div className="my-2 rounded-md bg-danger-soft px-3 py-2 text-center text-sm text-danger">
            {state.error}{' '}
            <button className="underline" onClick={() => void loadMessages(chat.id)}>
              Try again
            </button>
          </div>
        )}
        {items.map((m, i) => {
          const prev = items[i - 1];
          const newDay = !prev || !sameDay(prev.timestamp, m.timestamp);
          const divider = m.id === dividerId;
          const showSender =
            newDay ||
            divider ||
            !prev ||
            prev.kind === 'service' ||
            prev.outgoing !== m.outgoing ||
            prev.senderId !== m.senderId ||
            m.timestamp - prev.timestamp > GROUP_GAP_MS;
          return (
            <div key={m.id}>
              {newDay && (
                <div className="sticky top-0 z-10 my-3 flex justify-center">
                  <span className="rounded-full bg-surface/90 px-3 py-1 text-xs font-medium text-ink-muted shadow-sm backdrop-blur">
                    {dayHeading(m.timestamp)}
                  </span>
                </div>
              )}
              {divider && (
                <div data-divider className="my-3 flex items-center gap-3 text-xs font-semibold text-accent-text">
                  <span className="h-px flex-1 bg-accent/40" />
                  {initialUnread} new message{initialUnread === 1 ? '' : 's'}
                  <span className="h-px flex-1 bg-accent/40" />
                </div>
              )}
              <Bubble
                message={m}
                chat={chat}
                compact={compact}
                showSender={showSender}
                onReply={() => setReplyTo(chat.id, m)}
                onRetry={() => void retry(chat.id, m.id)}
                onCopy={() => void copy(m.text)}
                onZoom={setZoom}
              />
            </div>
          );
        })}
      </div>

      {!atBottom && items.length > 0 && (
        <button
          onClick={jumpToLatest}
          className="animate-slide-up absolute right-5 bottom-24 flex items-center gap-1.5 rounded-full border border-line bg-raised px-3 py-2 text-sm font-medium text-ink shadow-lg hover:bg-hover"
          aria-label="Jump to latest messages"
        >
          <ArrowDown size={16} />
          {missed > 0 ? `${missed} new` : 'Latest'}
        </button>
      )}

      <Composer chat={chat} disabledReason={disabledReason} />
      {zoom && <Lightbox src={zoom} alt="Photo" onClose={() => setZoom(null)} />}
    </section>
  );
}
