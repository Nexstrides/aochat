import type { PinProfileDTO } from '@aochat/shared';
import { Loader2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { authApi } from '../lib/api';
import { useApp } from '../store';
import { Toggle } from './ui';

const field =
  'mt-1 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/30';
const label = 'block text-sm font-medium text-ink-soft';
const digits = (text: string) => text.replace(/\D/g, '').slice(0, 12);

/** Signing in to AOChat with a PIN in place of the email and password. */
export function PinSettings() {
  const userId = useApp((s) => s.user!.id);
  const reportError = useApp((s) => s.reportError);
  const toast = useApp((s) => s.toast);
  const [profiles, setProfiles] = useState<PinProfileDTO[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    authApi.pins().then(setProfiles, reportError);
  }, [reportError]);

  if (!profiles) return null;
  const mine = profiles.find((p) => p.userId === userId);

  const stopEditing = () => {
    setEditing(false);
    setPassword('');
    setPin('');
    setRepeat('');
    setError(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (pin !== repeat) return setError('The two PINs are not the same.');
    setBusy(true);
    setError(null);
    try {
      setProfiles(await authApi.setPin({ password, pin }));
      stopEditing();
      toast({ kind: 'info', title: 'PIN saved', body: 'Use it the next time you sign in to AOChat.' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="text-sm text-ink-soft">Sign in to AOChat with a PIN instead of your email and password. It works only on this computer, and your password keeps working.</p>

      {mine && !editing && (
        <>
          <div className="mt-2 border-b border-line">
            <Toggle
              label="Ask for the PIN every time AOChat starts"
              hint="Messages arrive once you have entered it."
              checked={mine.atStart}
              onChange={(atStart) => void authApi.updatePin({ atStart }).then(setProfiles, reportError)}
            />
          </div>
          <div className="mt-4 flex items-center gap-2">
            <button onClick={() => setEditing(true)} className="rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover">
              Change PIN
            </button>
            <button onClick={() => void authApi.removePin().then(setProfiles, reportError)} className="rounded-lg px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger-soft">
              Remove PIN
            </button>
          </div>
        </>
      )}

      {(!mine || editing) && (
        <form onSubmit={(e) => void save(e)} className="mt-4 space-y-3">
          <label className={label}>
            Your AOChat password
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className={field} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className={label}>
              New PIN
              <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(digits(e.target.value))} placeholder="4 to 12 digits" required className={field} />
            </label>
            <label className={label}>
              Repeat PIN
              <input type="password" inputMode="numeric" autoComplete="off" value={repeat} onChange={(e) => setRepeat(digits(e.target.value))} required className={field} />
            </label>
          </div>
          <p className="text-xs text-ink-muted">After five wrong PINs in a row, AOChat asks for your password.</p>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy || !password || pin.length < 4 || !repeat}
              className="flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40"
            >
              {busy && <Loader2 size={14} className="animate-spin" />} {mine ? 'Save new PIN' : 'Set PIN'}
            </button>
            {editing && (
              <button type="button" onClick={stopEditing} className="rounded-lg px-3 py-2 text-sm hover:bg-hover">
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
