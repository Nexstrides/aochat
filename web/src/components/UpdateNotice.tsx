import type { UpdateView } from '@aochat/shared';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { desktop } from '../lib/desktop';
import { Modal } from './Modal';

const primary = 'flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40';
const secondary = 'rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover disabled:opacity-40';
const quiet = 'rounded-lg px-3 py-1.5 text-sm font-medium text-ink-muted hover:bg-hover hover:text-ink disabled:opacity-40';

/** What the desktop app knows about updates, kept current. Null outside the desktop app. */
export function useUpdates(): UpdateView | null {
  const [view, setView] = useState<UpdateView | null>(null);
  useEffect(() => {
    if (!desktop) return;
    const off = desktop.on('update-state', setView);
    void desktop.updates.view().then(setView);
    return off;
  }, []);
  return view;
}

/** What is new in a version, from CHANGELOG.md. */
export function ReleaseNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-soft">
      {notes.map((note, i) => (
        <li key={i}>{note}</li>
      ))}
    </ul>
  );
}

/** The download's progress, then the restart. */
export function UpdateProgress({ view }: { view: UpdateView }) {
  if (view.installing) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-ink-soft">
        <Loader2 size={14} className="animate-spin" /> Restarting into AOChat {view.available?.version}…
      </p>
    );
  }
  if (view.downloading === null) return null;
  return (
    <div role="status">
      <div className="mb-1 flex justify-between text-xs text-ink-muted">
        <span>Downloading AOChat {view.available?.version}…</span>
        <span>{view.downloading}%</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-accent transition-all" style={{ width: `${view.downloading}%` }} />
      </div>
    </div>
  );
}

/** Update now, which then shows where it is. */
export function UpdateButton({ view }: { view: UpdateView }) {
  const working = view.downloading !== null || view.installing;
  return (
    <button onClick={() => void desktop!.updates.install()} disabled={working} className={primary}>
      {working && <Loader2 size={14} className="animate-spin" />}
      {view.error ? 'Try again' : 'Update now'}
    </button>
  );
}

/**
 * "AOChat 0.7.0 is available", with what is new and the choice: Update now, Later or Skip this version.
 * It shows when AOChat finds a newer version, and stays while that one downloads.
 */
export function UpdateNotice() {
  const view = useUpdates();
  // Closed while it downloads: the download goes on, and AOChat restarts when it is done.
  const [hidden, setHidden] = useState<string | null>(null);
  const working = Boolean(view && (view.downloading !== null || view.installing));
  const version = view?.available?.version;
  if (!view || !version || hidden === version || !(view.notice || working)) return null;

  const close = () => {
    if (working) setHidden(version);
    else void desktop!.updates.later();
  };
  return (
    <Modal title={`AOChat ${version} is available`} onClose={close}>
      <div className="space-y-4">
        <p className="text-sm text-ink-soft">
          You have AOChat {view.current}. To update, AOChat downloads the new version, checks it against its checksum and restarts into it. Your accounts, sign-ins and settings stay as they are.
        </p>
        {view.available!.notes.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-semibold text-ink">What’s new</h3>
            <ReleaseNotes notes={view.available!.notes} />
          </div>
        )}
        <UpdateProgress view={view} />
        {view.error && (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {view.error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {!working && (
            <>
              <button onClick={() => void desktop!.updates.skip()} className={`${quiet} mr-auto`}>
                Skip this version
              </button>
              <button onClick={close} className={secondary}>
                Later
              </button>
            </>
          )}
          <UpdateButton view={view} />
        </div>
      </div>
    </Modal>
  );
}
