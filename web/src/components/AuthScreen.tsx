import type { AuthConfigDTO, UserDTO } from '@aochat/shared';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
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

export function AuthScreen({ onSignedIn }: { onSignedIn: (user: UserDTO) => void }) {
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

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-accent-soft via-surface to-canvas p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <img src="/favicon.svg" alt="" width={64} height={64} className="rounded-2xl shadow-lg shadow-accent/30" draggable={false} />
          <h1 className="mt-4 text-2xl font-bold text-ink">
            {mode === 'signup' ? (firstRun ? 'Set up your workspace' : 'Create your account') : 'Welcome back'}
          </h1>
          <p className="mt-1 text-sm text-ink-soft">
            {mode === 'signin'
              ? 'Sign in to your AOChat workspace.'
              : desktop
                ? 'Your AOChat account is kept on this computer and protects your chats from other people who use it.'
                : firstRun
                  ? 'You are the first user. Any chats already connected on this server will move into your workspace.'
                  : 'One inbox for Telegram, WhatsApp, Discord and Slack.'}
          </p>
        </div>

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

        <p className="mt-4 text-center text-sm text-ink-soft">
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
