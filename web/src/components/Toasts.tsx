import { AlertCircle, MessageCircle, X } from 'lucide-react';
import { useApp } from '../store';

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  const openChat = useApp((s) => s.openChat);

  return (
    <div className="pointer-events-none fixed top-3 right-3 left-3 z-50 flex flex-col items-end gap-2 sm:left-auto sm:w-80" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`animate-slide-up pointer-events-auto flex w-full cursor-pointer gap-3 rounded-lg border bg-raised p-3 shadow-lg ${
            t.kind === 'error' ? 'border-danger/40' : 'border-line'
          }`}
          onClick={() => {
            if (t.chatId) openChat(t.chatId);
            dismiss(t.id);
          }}
        >
          {t.kind === 'error' ? (
            <AlertCircle className="mt-0.5 shrink-0 text-red-500" size={18} />
          ) : (
            <MessageCircle className="mt-0.5 shrink-0 text-accent-text" size={18} />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-ink">{t.title}</div>
            {t.body && <div className="line-clamp-3 text-sm whitespace-pre-line text-ink-soft">{t.body}</div>}
          </div>
          <button
            className="shrink-0 self-start rounded p-0.5 text-ink-faint hover:bg-muted"
            onClick={(e) => {
              e.stopPropagation();
              dismiss(t.id);
            }}
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
