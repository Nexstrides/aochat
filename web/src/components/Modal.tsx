import { X } from 'lucide-react';
import { useLayoutEffect, type ReactNode } from 'react';
import { useOverlay } from '../lib/desktop';
import { stopEscape } from './ui';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: string;
}

export function Modal({ title, onClose, children, width = 'max-w-md' }: Props) {
  useOverlay();
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Let an open menu or picker inside the dialog close first.
      if (e.defaultPrevented) return;
      stopEscape(e);
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div
      className="animate-fade-in fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className={`animate-slide-up flex max-h-[92vh] w-full flex-col ${width} rounded-t-2xl border border-line bg-raised shadow-2xl sm:rounded-xl`}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          <button onClick={onClose} className="rounded p-1 text-ink-muted hover:bg-muted" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
