import type { AuthConfigDTO, PinProfileDTO, UserDTO } from '@aochat/shared';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authApi } from '../lib/api';
import { desktop } from '../lib/desktop';

type Mode = 'signin' | 'signup';

function PasswordInput({
  value,
  onChange,
  autoComplete,
  id,
  describedBy,
}: {
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  id: string;
  describedBy?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative mt-1">
      <input
        id={id}
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        aria-describedby={describedBy}
        required
        className="w-full rounded-lg border border-line-strong px-3 py-2.5 pr-10 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-ink-faint hover:text-ink"
        aria-label={show ? 'Hide password' : 'Show password'}
      >
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

/** Sign in with a PIN. Several people on one computer first pick their name. */
function PinForm({ profiles, onSignedIn, onBlocked, onUsePassword }: { profiles: PinProfileDTO[]; onSignedIn: (user: UserDTO) => void; onBlocked: (profiles: PinProfileDTO[]) => void; onUsePassword: () => void }) {
  const [userId, setUserId] = useState(profiles[0]!.userId);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn((await authApi.pinLogin({ userId, pin })).user);
    } catch (err) {
      setPin('');
      setError((err as Error).message);
      setBusy(false);
      const now = await authApi.pins().catch(() => null);
      if (now?.find((p) => p.userId === userId)?.blocked) onBlocked(now);
    }
  };
  useEffect(() => {
    if (!busy) inputRef.current?.focus();
  }, [busy, userId]);

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-sm">
      {profiles.length > 1 && (
        <div className="flex flex-wrap justify-center gap-2" role="radiogroup" aria-label="Who is signing in">
          {profiles.map((p) => (
            <button
              key={p.userId}
              type="button"
              role="radio"
              aria-checked={p.userId === userId}
              onClick={() => {
                setUserId(p.userId);
                setPin('');
                setError(null);
              }}
              className={`max-w-full truncate rounded-full border px-3 py-1.5 text-sm font-medium ${p.userId === userId ? 'border-accent bg-accent-soft text-accent-text' : 'border-line-strong text-ink-soft hover:bg-hover'}`}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      <label className="block text-center text-sm font-medium text-ink-soft">
        PIN
        <input
          ref={inputRef}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          disabled={busy}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
          className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2.5 text-center text-xl tracking-[0.4em] outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
        />
      </label>
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || pin.length < 4}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-60"
      >
        {busy && <Loader2 size={16} className="animate-spin" />} Sign in
      </button>
      <button type="button" onClick={onUsePassword} className="w-full text-center text-sm font-medium text-accent-text hover:underline">
        Use email and password
      </button>
    </form>
  );
}

export function AuthScreen({ onSignedIn }: { onSignedIn: (user: UserDTO) => void }) {
  /** People with a PIN on this computer; null until that is known. */
  const [profiles, setProfiles] = useState<PinProfileDTO[] | null>(desktop ? null : []);
  const [usePin, setUsePin] = useState(true);
  const [config, setConfig] = useState<AuthConfigDTO | null>(null);
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    authApi
      .config()
      .then((c) => {
        setConfig(c);
        // The very first visitor creates the owner account.
        if (!c.hasUsers && c.signupAllowed) setMode('signup');
      })
      .catch(() => setConfig({ signup: 'open', signupAllowed: true, hasUsers: true }));
    if (desktop) authApi.pins().then(setProfiles, () => setProfiles([]));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = mode === 'signup' ? await authApi.signup({ name, email, password }) : await authApi.login({ email, password });
      onSignedIn(res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  const canSignUp = config?.signupAllowed ?? true;
  const firstRun = config && !config.hasUsers;
  const withPin = (profiles ?? []).filter((p) => !p.blocked);
  const pinScreen = usePin && withPin.length > 0;
  if (!profiles) return null;

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-accent-soft via-surface to-canvas p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <img src="/favicon.svg" alt="" width={64} height={64} className="rounded-2xl shadow-lg shadow-accent/30" draggable={false} />
          <h1 className="mt-4 text-2xl font-bold text-ink">
            {pinScreen && withPin.length === 1
              ? `Welcome back, ${withPin[0]!.name}`
              : mode === 'signin' || pinScreen
                ? 'Welcome back'
                : firstRun
                  ? 'Set up your workspace'
                  : 'Create your account'}
          </h1>
          <p className="mt-1 text-sm text-ink-soft">
            {pinScreen
              ? 'Enter your PIN to open AOChat.'
              : mode === 'signin'
                ? 'Sign in to your AOChat workspace.'
                : desktop
                  ? 'Your AOChat account is kept on this computer and protects your chats from other people who use it.'
                  : firstRun
                    ? 'You are the first user. Any chats already connected on this server will move into your workspace.'
                    : 'One inbox for Telegram, WhatsApp, Discord and Slack.'}
          </p>
        </div>

        {pinScreen ? (
          <PinForm
            profiles={withPin}
            onSignedIn={onSignedIn}
            onBlocked={(now) => {
              setProfiles(now);
              setUsePin(false);
              setError('Too many wrong PINs. Please sign in with your password.');
            }}
            onUsePassword={() => setUsePin(false)}
          />
        ) : (
          <form onSubmit={submit} className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-sm">
            {error && (
              <div role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
                {error}
              </div>
            )}
            {mode === 'signup' && (
              <label className="block" htmlFor="auth-name">
                <span className="text-sm font-medium text-ink-soft">Name</span>
                <input
                  id="auth-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  required
                  className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
                />
              </label>
            )}
            <label className="block" htmlFor="auth-email">
              <span className="text-sm font-medium text-ink-soft">Email</span>
              <input
                id="auth-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
                className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
              />
            </label>
            <div>
              <label className="text-sm font-medium text-ink-soft" htmlFor="auth-password">
                Password
              </label>
              <PasswordInput
                id="auth-password"
                value={password}
                onChange={setPassword}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                describedBy={mode === 'signup' ? 'auth-password-hint' : undefined}
              />
              {mode === 'signup' && (
                <p id="auth-password-hint" className="mt-1 text-xs text-ink-muted">
                  At least 8 characters.
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-60"
            >
              {busy && <Loader2 size={16} className="animate-spin" />}
              {mode === 'signup' ? 'Create account' : 'Sign in'}
            </button>
          </form>
        )}

        {!pinScreen && withPin.length > 0 && (
          <p className="mt-4 text-center text-sm">
            <button onClick={() => setUsePin(true)} className="font-semibold text-accent-text hover:underline">
              Sign in with your PIN
            </button>
          </p>
        )}
        <p className={`mt-4 text-center text-sm text-ink-soft ${pinScreen ? 'hidden' : ''}`}>
          {mode === 'signin' ? (
            canSignUp ? (
              <>
                New here?{' '}
                <button onClick={() => switchMode('signup')} className="font-semibold text-accent-text hover:underline">
                  Create an account
                </button>
              </>
            ) : (
              'Sign-up is closed on this server.'
            )
          ) : (
            <>
              Already have an account?{' '}
              <button onClick={() => switchMode('signin')} className="font-semibold text-accent-text hover:underline">
                Sign in
              </button>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
