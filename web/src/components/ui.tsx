import { ExternalLink, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { desktop, useOverlay } from '../lib/desktop';

/**
 * Overlays handle Escape in the capture phase and stop it there, so closing a
 * menu or lightbox never also triggers the global "close chat" shortcut.
 */
export function stopEscape(e: KeyboardEvent): void {
  e.stopPropagation();
  e.preventDefault();
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    mq.addEventListener('change', onChange);
    onChange();
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** True on phone-sized screens, where the app shows one pane at a time. */
export function useNarrow(): boolean {
  return useMediaQuery('(max-width: 767px)');
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

/** A small popover menu at a screen position, closed by outside clicks, Escape or user scrolling. */
export function Menu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useOverlay();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
    });
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopEscape(e);
        onClose();
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const buttons = [...(ref.current?.querySelectorAll('button') ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'ArrowDown' ? (i + 1) % buttons.length : (i - 1 + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    // Close when the user scrolls, but not when the app scrolls a list itself (new messages arriving).
    const onWheel = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('resize', onClose);
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchmove', onWheel, { passive: true });
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchmove', onWheel);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      style={pos}
      className="animate-fade-in fixed z-50 min-w-44 overflow-hidden rounded-lg border border-line bg-raised py-1 shadow-lg"
    >
      {items.map((item) => (
        <button
          key={item.label}
          role="menuitem"
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm outline-none hover:bg-muted focus:bg-muted ${
            item.danger ? 'text-danger' : 'text-ink'
          }`}
        >
          <span className="text-ink-muted">{item.icon}</span>
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

export function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useOverlay();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      stopEscape(e);
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <div
      className="animate-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
      onClick={onClose}
      role="dialog"
      aria-label={alt}
    >
      <img src={src} alt={alt} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" onClick={(e) => e.stopPropagation()} />
      <div className="absolute top-4 right-4 flex gap-2">
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
          title="Open original"
        >
          <ExternalLink size={18} />
        </a>
        <button onClick={onClose} className="rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Close">
          <X size={18} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

const EMOJI = [
  '😀', '😂', '🥲', '😊', '😍', '😘', '😎', '🤔', '😅', '😭', '😡', '😴',
  '👍', '👎', '👏', '🙏', '💪', '👌', '🤝', '👋', '🙌', '✌️', '🤞', '👀',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🔥', '✨', '🎉', '🎂', '💯', '✅',
  '❌', '⚠️', '📌', '📎', '📅', '☕', '🍕', '🚀', '💡', '🐛', '🙈', '🤷',
];

export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      stopEscape(e);
      onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      className="animate-slide-up absolute bottom-full left-0 z-30 mb-2 grid w-72 grid-cols-8 gap-0.5 rounded-xl border border-line bg-raised p-2 shadow-lg"
      role="listbox"
      aria-label="Emoji"
    >
      {EMOJI.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => onPick(e)}
          className="rounded-md p-1 text-xl leading-none hover:bg-muted"
          aria-label={`Insert ${e}`}
        >
          {e}
        </button>
      ))}
    </div>
  );
}

export const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['Ctrl', 'K'], label: 'Search chats and commands' },
  { keys: ['Alt', '↑'], label: 'Previous chat' },
  { keys: ['Alt', '↓'], label: 'Next chat' },
  { keys: ['Alt', 'Shift', '↓'], label: 'Next unread chat' },
  { keys: ['/'], label: 'Search the chat list' },
  { keys: ['Ctrl', '↑ / ↓'], label: 'Move the focused account up or down the sidebar' },
  { keys: ['Esc'], label: 'Close chat, reply, dialog or Settings' },
  { keys: ['Enter'], label: 'Send message' },
  { keys: ['Shift', 'Enter'], label: 'New line' },
  { keys: ['?'], label: 'Show keyboard shortcuts' },
  // These also work while a chat app's own page has the keyboard.
  ...(desktop
    ? [
        { keys: ['Ctrl', 'Shift', 'Space'], label: 'Search AOChat from anywhere' },
        { keys: ['Ctrl', '1'], label: 'All chats' },
        { keys: ['Ctrl', '2–9'], label: 'Go to an account' },
        { keys: ['Ctrl', 'R'], label: 'Reload the open app' },
        { keys: ['Ctrl', '+ / −'], label: 'Zoom the open app' },
      ]
    : []),
];

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-line-strong bg-muted px-1.5 py-0.5 font-sans text-[11px] font-medium text-ink-soft">
      {children}
    </kbd>
  );
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-muted p-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${
            value === o.value ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
          }`}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A setting that is on or off. */
export function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={`flex items-center justify-between gap-4 py-2.5 ${disabled ? 'opacity-50' : ''}`}>
      <div>
        <div className="text-sm font-medium text-ink">{label}</div>
        {hint && <div className="text-xs text-ink-muted">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition ${checked ? 'bg-accent' : 'bg-muted-strong'}`}
      >
        <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition ${checked ? 'translate-x-5' : ''}`} />
      </button>
    </label>
  );
}
