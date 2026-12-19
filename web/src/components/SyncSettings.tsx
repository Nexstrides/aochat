import { syncPasswordProblem, type SyncResult, type SyncView } from '@aochat/shared';
import { Check, Copy, Loader2 } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { desktop } from '../lib/desktop';
import { formatBytes } from '../lib/format';

const field =
  'mt-1 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/30';
const label = 'block text-sm font-medium text-ink-soft';
const primary = 'flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40';
const secondary = 'rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover disabled:opacity-40';
const danger = 'rounded-lg px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger-soft disabled:opacity-40';

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const host = (url: string) => url.replace(/^https?:\/\//, '');

const STEPS = { packing: 'Packing', uploading: 'Uploading', downloading: 'Downloading', unpacking: 'Unpacking' } as const;

function Alert({ tone = 'danger', children }: { tone?: 'danger' | 'info'; children: ReactNode }) {
  return (
    <p role={tone === 'danger' ? 'alert' : 'status'} className={`rounded-lg px-3 py-2 text-sm ${tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-ink'}`}>
      {children}
    </p>
  );
}

/** Runs a sync action, with its busy state and its error. */
function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (name: string, fn: () => Promise<SyncResult>): Promise<SyncResult | null> => {
    setBusy(name);
    setError(null);
    try {
      const result = await fn();
      if (!result.ok) setError(result.error);
      return result;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, act };
}

/** Moving this computer's accounts to another one through the end-to-end encrypted sync server. */
export function SyncSettings() {
  const [view, setView] = useState<SyncView | null>(null);

  useEffect(() => {
    if (!desktop) return;
    const off = desktop.on('sync-state', setView);
    void desktop.sync.view().then((v) => {
      setView(v);
      if (v.account) void desktop!.sync.refresh().then(setView);
    });
    return off;
  }, []);

  if (!desktop || !view) return null;
  if (!view.available) return <Alert>Sync needs the system’s key store to keep its keys safe, and it is not available on this computer.</Alert>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-soft">
        Move your accounts to another computer: upload them here, then sign in to sync on the other computer and restore them. Your sign-ins, the AOChat workspace
        and your proxies are encrypted on this computer with your sync password before they leave it. The sync server cannot read them, and neither can we.
      </p>
      {view.movedTo && (
        <Notice onDismiss={() => void desktop!.sync.dismiss().then(setView)}>
          Your accounts moved to <strong>{view.movedTo.name}</strong> on {when(view.movedTo.at)}, so they were signed out here.
        </Notice>
      )}
      {view.restored && (
        <Notice onDismiss={() => void desktop!.sync.dismiss().then(setView)}>
          Your accounts were restored here from <strong>{view.restored.from}</strong> on {when(view.restored.at)}. Some apps may ask you to confirm this computer.
        </Notice>
      )}
      {view.problem && <Alert>{view.problem}</Alert>}
      {view.account ? <SignedIn view={view} /> : <SignedOut view={view} />}
      <p className="text-xs text-ink-muted">
        The sync server keeps your email, the encrypted package, the names of your computers, and a log of sign-ins and transfers with their IP addresses, which is
        deleted after 90 days. Its admins see that log, never what you synced.
      </p>
    </div>
  );
}

function Notice({ children, onDismiss }: { children: ReactNode; onDismiss: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg bg-accent-soft px-3 py-2 text-sm text-ink">
      <p>{children}</p>
      <button onClick={onDismiss} className="shrink-0 text-xs font-medium text-ink-muted hover:text-ink">
        Dismiss
      </button>
    </div>
  );
}

// ---- Signed out -----------------------------------------------------------------------

function SignedOut({ view }: { view: SyncView }) {
  const [mode, setMode] = useState<'signin' | 'signup' | 'recover'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const { busy, error, setError, act } = useAction();

  if (recoveryCode) return <RecoveryCode code={recoveryCode} onDone={() => setRecoveryCode(null)} />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode !== 'signin') {
      if (password !== repeat) return setError('The two passwords are not the same.');
      const problem = syncPasswordProblem(password);
      if (problem) return setError(problem);
    }
    const result =
      mode === 'signin'
        ? await act('submit', () => desktop!.sync.signIn(email, password))
        : mode === 'signup'
          ? await act('submit', () => desktop!.sync.signUp(email, password))
          : await act('submit', () => desktop!.sync.recover(email, code, password));
    if (result?.ok) {
      setPassword('');
      setRepeat('');
      setCode('');
      if (result.recoveryCode) setRecoveryCode(result.recoveryCode);
    }
  };

  const tab = (id: typeof mode, text: string) => (
    <button
      type="button"
      onClick={() => {
        setMode(id);
        setError(null);
      }}
      className={`rounded-md px-3 py-1 text-sm font-medium ${mode === id ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}
    >
      {text}
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="inline-flex gap-1 rounded-lg bg-muted p-1">
        {tab('signin', 'Sign in')}
        {tab('signup', 'Create a sync account')}
        {tab('recover', 'Forgot password')}
      </div>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <label className={label}>
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required className={field} />
        </label>
        {mode === 'recover' && (
          <label className={label}>
            Recovery code
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} required className={`${field} font-mono`} />
          </label>
        )}
        <div className={mode === 'signin' ? '' : 'grid grid-cols-2 gap-3'}>
          <label className={label}>
            {mode === 'signin' ? 'Sync password' : 'New sync password'}
            <input
              type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className={field}
            />
          </label>
          {mode !== 'signin' && (
            <label className={label}>
              Repeat it
              <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required className={field} />
            </label>
          )}
        </div>
        {mode !== 'signin' && (
          <p className="text-xs text-ink-muted">
            At least 12 characters with three of: lowercase, capitals, digits, symbols. Or a passphrase of 20 characters or more. It protects every sign-in you
            sync, so use one you use nowhere else.
          </p>
        )}
        {mode === 'signup' && <p className="text-xs text-ink-muted">Making the keys takes a few seconds.</p>}
        {error && <Alert>{error}</Alert>}
        <button type="submit" disabled={busy !== null || !email || !password} className={primary}>
          {busy && <Loader2 size={14} className="animate-spin" />}
          {mode === 'signin' ? 'Sign in to sync' : mode === 'signup' ? 'Create the sync account' : 'Set the new password'}
        </button>
      </form>
      <ServerAddress view={view} />
    </div>
  );
}

function ServerAddress({ view }: { view: SyncView }) {
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState(view.server);
  const { busy, error, act } = useAction();
  if (!editing) {
    return (
      <p className="text-xs text-ink-muted">
        Sync server: {host(view.server)}{' '}
        <button onClick={() => setEditing(true)} className="font-medium text-accent-text hover:underline">
          Change
        </button>
      </p>
    );
  }
  const save = async (value: string | null) => {
    const result = await act('save', () => desktop!.sync.setServer(value));
    if (result?.ok) setEditing(false);
  };
  return (
    <div className="space-y-2">
      <label className={label}>
        Sync server
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={view.defaultServer} className={field} />
      </label>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <button onClick={() => void save(address)} disabled={busy !== null} className={secondary}>
          Save
        </button>
        <button onClick={() => void save(null)} disabled={busy !== null} className={secondary}>
          Use the default
        </button>
        <button onClick={() => setEditing(false)} className="rounded-lg px-3 py-1.5 text-sm hover:bg-hover">
          Cancel
        </button>
      </div>
    </div>
  );
}

function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold text-ink">Your recovery code</h3>
      <p className="text-sm text-ink-soft">
        If you forget your sync password, this code lets you set a new one. Write it down or keep it in a password manager. It is shown only now.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded-lg border border-line-strong bg-muted px-3 py-2 text-center font-mono text-sm tracking-wide text-ink select-all">{code}</code>
        <button
          onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}
          className={secondary}
          aria-label="Copy the recovery code"
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
        </button>
      </div>
      <Alert>
        Your synced accounts are encrypted with your password. If you lose both the password and this code, nobody can decrypt them, not even us: you would sign in to
        each app again.
      </Alert>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I saved my recovery code
      </label>
      <button onClick={onDone} disabled={!saved} className={primary}>
        Continue
      </button>
    </div>
  );
}

// ---- Signed in -------------------------------------------------------------------------

function SignedIn({ view }: { view: SyncView }) {
  const { busy, error, setError, act } = useAction();
  const [confirm, setConfirm] = useState<'upload' | 'restore' | null>(null);
  const [panel, setPanel] = useState<'password' | 'delete' | null>(null);
  const remote = view.remote;
  const pkg = remote?.package ?? null;
  const active = remote?.active ?? null;
  const here = !active || active.id === view.device.id;
  const working = busy !== null || view.progress !== null;

  const run = async (name: string, fn: () => Promise<SyncResult>) => {
    setConfirm(null);
    await act(name, fn);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-sm text-ink">
          Signed in to sync as <strong className="break-all">{view.account!.email}</strong>
          <span className="block text-xs text-ink-muted">Sync server: {host(view.server)}</span>
        </p>
        <button onClick={() => void run('signout', () => desktop!.sync.signOut())} disabled={working} className={`${secondary} shrink-0`}>
          Sign out of sync
        </button>
      </div>

      <div className="space-y-1 rounded-lg border border-line p-3 text-sm">
        {!remote && <p className="text-ink-muted">The sync server has not answered yet.</p>}
        {remote && (
          <>
            <p className="text-ink">
              {here ? (
                <>
                  Your accounts are on <strong>this computer</strong> ({view.device.name}).
                </>
              ) : (
                <>
                  Your accounts are on <strong>{active!.name}</strong>.
                </>
              )}
            </p>
            <p className="text-ink-muted">
              {pkg ? `Last upload: ${when(pkg.uploadedAt)} from ${pkg.device.name}, ${formatBytes(pkg.size)}.` : 'Nothing has been uploaded yet.'}
            </p>
          </>
        )}
      </div>

      {view.progress && (
        <div>
          <div className="mb-1 flex justify-between text-xs text-ink-muted">
            <span>{STEPS[view.progress.step]}…</span>
            <span>{view.progress.total ? `${Math.floor((view.progress.done / view.progress.total) * 100)}%` : ''}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-accent transition-all" style={{ width: `${view.progress.total ? (view.progress.done / view.progress.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      {confirm === 'upload' && (
        <Confirm
          action="Restart and upload"
          onYes={() => void run('upload', () => desktop!.sync.upload())}
          onNo={() => setConfirm(null)}
        >
          AOChat restarts to pack your accounts, then uploads them. Keep it open until the upload is done. You can then restore them on another computer.
        </Confirm>
      )}
      {confirm === 'restore' && pkg && (
        <Confirm action="Restore and restart" onYes={() => void run('restore', () => desktop!.sync.restore())} onNo={() => setConfirm(null)}>
          This replaces the accounts on this computer with those uploaded from <strong>{pkg.device.name}</strong> on {when(pkg.uploadedAt)}. AOChat downloads them,
          then restarts to put them in place.{' '}
          {active && active.id !== view.device.id && (
            <>
              <strong>{active.name}</strong> signs them out the next time AOChat runs there and can reach the sync server.
            </>
          )}{' '}
          Some apps may ask you to confirm this computer.
        </Confirm>
      )}

      {!confirm && (
        <div className="flex flex-wrap gap-2">
          {here && (
            <button onClick={() => setConfirm('upload')} disabled={working || !remote} className={primary}>
              {busy === 'upload' && <Loader2 size={14} className="animate-spin" />} Upload my accounts
            </button>
          )}
          {view.outbox && here && (
            <button onClick={() => void run('retry', () => desktop!.sync.retryUpload())} disabled={working} className={secondary}>
              Try the upload again
            </button>
          )}
          {pkg && !(here && view.holding === pkg.sha256) && (
            <button onClick={() => setConfirm('restore')} disabled={working} className={here ? secondary : primary}>
              {busy === 'restore' && <Loader2 size={14} className="animate-spin" />} Restore on this computer
            </button>
          )}
          <button onClick={() => void act('refresh', () => desktop!.sync.refresh().then(() => ({ ok: true as const })))} disabled={working} className={secondary}>
            Check again
          </button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}

      <div className="flex gap-2 border-t border-line pt-3">
        <button
          onClick={() => {
            setPanel(panel === 'password' ? null : 'password');
            setError(null);
          }}
          className={secondary}
        >
          Change sync password
        </button>
        <button
          onClick={() => {
            setPanel(panel === 'delete' ? null : 'delete');
            setError(null);
          }}
          className={danger}
        >
          Delete synced data
        </button>
      </div>
      {panel === 'password' && <ChangePassword onDone={() => setPanel(null)} />}
      {panel === 'delete' && <DeleteData onDone={() => setPanel(null)} />}
    </div>
  );
}

function Confirm({ children, action, onYes, onNo }: { children: ReactNode; action: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="space-y-3 rounded-lg border border-accent bg-accent-soft p-3 text-sm text-ink">
      <p>{children}</p>
      <div className="flex gap-2">
        <button onClick={onYes} className={primary}>
          {action}
        </button>
        <button onClick={onNo} className="rounded-lg px-3 py-1.5 text-sm hover:bg-hover">
          Cancel
        </button>
      </div>
    </div>
  );
}

function ChangePassword({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, setError, act } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== repeat) return setError('The two passwords are not the same.');
    const problem = syncPasswordProblem(next);
    if (problem) return setError(problem);
    const result = await act('save', () => desktop!.sync.changePassword(current, next));
    if (result?.ok) setDone(true);
  };
  if (done) {
    return (
      <div className="space-y-2">
        <Alert tone="info">Your sync password is changed. Your other computers are signed out of sync and need the new password.</Alert>
        <button onClick={onDone} className={secondary}>
          Close
        </button>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <label className={label}>
        Current sync password
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required className={field} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className={label}>
          New sync password
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required className={field} />
        </label>
        <label className={label}>
          Repeat it
          <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required className={field} />
        </label>
      </div>
      <p className="text-xs text-ink-muted">Your recovery code keeps working.</p>
      {error && <Alert>{error}</Alert>}
      <button type="submit" disabled={busy !== null || !current || !next} className={primary}>
        {busy && <Loader2 size={14} className="animate-spin" />} Change the password
      </button>
    </form>
  );
}

function DeleteData({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const { busy, error, act } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const result = await act('delete', () => desktop!.sync.deleteData(password));
    if (result?.ok) onDone();
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <p className="text-sm text-ink-soft">
        This deletes your sync account and everything you uploaded from the sync server, for good. The accounts on this computer stay as they are. The activity log
        entries about your account are deleted after 90 days.
      </p>
      <label className={label}>
        Sync password
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className={field} />
      </label>
      {error && <Alert>{error}</Alert>}
      <button type="submit" disabled={busy !== null || !password} className="flex items-center gap-2 rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
        {busy && <Loader2 size={14} className="animate-spin" />} Delete my synced data
      </button>
    </form>
  );
}
