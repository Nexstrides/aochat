import type { SessionDTO } from '@aochat/shared';
import { Laptop, Loader2, LogOut, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { authApi } from '../lib/api';
import { desktop } from '../lib/desktop';
import { listTime } from '../lib/format';
import { useApp } from '../store';
import { Modal } from './Modal';

function describeAgent(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

const inputClass =
  'mt-1 w-full rounded-lg border border-line-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30';

export function ProfileDialog() {
  const user = useApp((s) => s.user)!;
  const setUser = useApp((s) => s.setUser);
  const setDialog = useApp((s) => s.setDialog);
  const signOut = useApp((s) => s.signOut);
  const sessionEnded = useApp((s) => s.sessionEnded);
  const toast = useApp((s) => s.toast);
  const reportError = useApp((s) => s.reportError);

  const [name, setName] = useState(user.name);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sessions, setSessions] = useState<SessionDTO[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');

  const loadSessions = () => authApi.sessions().then(setSessions).catch(() => undefined);
  useEffect(() => {
    void loadSessions();
  }, []);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(null);
    }
  };

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    void run('name', async () => {
      setUser((await authApi.updateProfile({ name })).user);
      toast({ kind: 'info', title: 'Name updated' });
    });
  };

  const changePassword = (e: FormEvent) => {
    e.preventDefault();
    void run('password', async () => {
      await authApi.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      toast({ kind: 'info', title: 'Password changed', body: 'Other devices were signed out.' });
      await loadSessions();
    });
  };

  const others = sessions.filter((s) => !s.current);

  return (
    <Modal title="Your profile" onClose={() => setDialog(null)} width="max-w-lg">
      <div className="text-sm text-ink-muted">Signed in as {user.email}</div>

      <form onSubmit={saveName} className="mt-4">
        <label className="block">
          <span className="text-sm font-medium text-ink-soft">Name</span>
          <div className="flex gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} required maxLength={80} />
            <button
              type="submit"
              disabled={busy !== null || !name.trim() || name === user.name}
              className="mt-1 rounded-lg bg-accent px-3 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40"
            >
              Save
            </button>
          </div>
        </label>
      </form>

      <h3 className="mt-6 text-xs font-semibold tracking-wide text-ink-muted uppercase">Change password</h3>
      <form onSubmit={changePassword} className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm text-ink-soft">Current password</span>
          <input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputClass} required />
        </label>
        <label className="block">
          <span className="text-sm text-ink-soft">New password</span>
          <input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputClass} required />
        </label>
        <button
          type="submit"
          disabled={busy !== null}
          className="flex items-center justify-center gap-2 rounded-lg border border-line-strong py-2 text-sm font-medium hover:bg-hover disabled:opacity-50 sm:col-span-2"
        >
          {busy === 'password' && <Loader2 size={14} className="animate-spin" />} Update password
        </button>
      </form>

      <h3 className="mt-6 text-xs font-semibold tracking-wide text-ink-muted uppercase">Signed-in devices</h3>
      <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center gap-3 px-3 py-2">
            <Laptop size={18} className="shrink-0 text-ink-faint" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-ink">
                {describeAgent(s.userAgent)} {s.current && <span className="ml-1 rounded bg-success-soft px-1.5 text-xs text-success">This device</span>}
              </div>
              <div className="text-xs text-ink-muted">
                Active {listTime(s.lastSeenAt)}
                {s.ip && ` · ${s.ip}`}
              </div>
            </div>
            {!s.current && (
              <button
                onClick={() => void run(`s-${s.id}`, async () => {
                  await authApi.revokeSession(s.id);
                  await loadSessions();
                })}
                className="text-xs font-medium text-danger hover:underline"
              >
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <button
          onClick={() => void run('others', async () => {
            const { revoked } = await authApi.revokeOtherSessions();
            toast({ kind: 'info', title: `Signed out ${revoked} other device(s)` });
            await loadSessions();
          })}
          className="mt-2 text-sm font-medium text-accent-text hover:underline"
        >
          Sign out all other devices
        </button>
      )}

      <div className="mt-6 flex items-center justify-between border-t border-line pt-4">
        <button
          onClick={() => void signOut()}
          className="flex items-center gap-2 rounded-lg border border-line-strong px-3 py-2 text-sm font-medium hover:bg-hover"
        >
          <LogOut size={16} /> Sign out
        </button>
        {!deleting && (
          <button onClick={() => setDeleting(true)} className="flex items-center gap-2 text-sm font-medium text-danger hover:text-danger">
            <Trash2 size={16} /> Delete account
          </button>
        )}
      </div>
      {deleting && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run('delete', async () => {
              const webAccounts = useApp.getState().accounts.filter((a) => a.kind === 'web');
              await authApi.deleteAccount(deletePassword);
              await Promise.allSettled(webAccounts.map((a) => desktop?.web.forget(a.id)));
              sessionEnded();
            });
          }}
          className="mt-3 rounded-lg bg-danger-soft p-3"
        >
          <p className="text-sm text-danger">
            This permanently deletes your AOChat account, disconnects every chat account and removes all cached messages, contacts and notes. Your chats on Telegram, WhatsApp, Discord and Slack are not affected.
          </p>
          <label className="mt-2 block">
            <span className="text-sm text-danger">Confirm with your password</span>
            <input type="password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} className={inputClass} required />
          </label>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setDeleting(false)} className="rounded-lg px-3 py-1.5 text-sm hover:bg-danger-soft">
              Cancel
            </button>
            <button type="submit" disabled={busy !== null} className="flex items-center gap-2 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60">
              {busy === 'delete' && <Loader2 size={14} className="animate-spin" />} Delete my account
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
