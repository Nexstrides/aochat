import type { ApiPlatform, LoginStep, Platform, PlatformInfo } from '@aochat/shared';
import { CheckCircle2, ChevronLeft, ChevronRight, Loader2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { desktop } from '../lib/desktop';
import { useApp } from '../store';
import { Modal } from './Modal';
import { PlatformBadge } from './PlatformIcon';
import { describeProxy, EMPTY_PROXY, ProxyFields, readDraft, useDefaultProxy, type ProxyDraft } from './ProxySettings';
import { DesktopHint } from './WebAccountView';
import { WebAppPicker } from './WebAppPicker';

function HelpText({ text, className = 'mt-1 text-xs text-ink-muted' }: { text: string; className?: string }) {
  // Turn bare URLs into links; trailing punctuation stays outside the link.
  const parts = text.split(/(https?:\/\/[^\s,]+[^\s,.)])/g);
  return (
    <p className={className}>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="text-accent-text underline">
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </p>
  );
}

function StepForm({ step, busy, onSubmit }: { step: Extract<LoginStep, { kind: 'form' }>; busy: boolean; onSubmit: (v: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(step.fields.map((f) => [f.name, f.defaultValue ?? ''])),
  );
  const firstRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useEffect(() => firstRef.current?.focus(), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(values);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <h3 className="font-semibold text-ink">{step.title}</h3>
        {step.description && <HelpText text={step.description} className="mt-1 text-sm break-words text-ink-soft" />}
      </div>
      {step.error && <div className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{step.error}</div>}
      {step.fields.map((f, i) => (
        <label key={f.name} className="block">
          <span className="text-sm font-medium text-ink-soft">{f.label}</span>
          {f.type === 'textarea' ? (
            <textarea
              ref={i === 0 ? (el) => { firstRef.current = el; } : undefined}
              value={values[f.name] ?? ''}
              required={f.required}
              placeholder={f.placeholder}
              onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
              rows={3}
            />
          ) : (
            <input
              ref={i === 0 ? (el) => { firstRef.current = el; } : undefined}
              type={f.type === 'number' ? 'text' : f.type}
              inputMode={f.type === 'number' ? 'numeric' : undefined}
              autoComplete={f.type === 'password' ? 'off' : f.type === 'tel' ? 'tel' : 'off'}
              value={values[f.name] ?? ''}
              required={f.required}
              placeholder={f.placeholder}
              onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
            />
          )}
          {f.help && <HelpText text={f.help} />}
        </label>
      ))}
      <button
        type="submit"
        disabled={busy}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-60"
      >
        {busy && <Loader2 size={16} className="animate-spin" />}
        {step.submitLabel ?? 'Continue'}
      </button>
    </form>
  );
}

function PlatformPicker({
  platforms,
  intro,
  describe,
  onPick,
}: {
  platforms: PlatformInfo[];
  intro: string;
  describe: (p: PlatformInfo) => string;
  onPick: (p: ApiPlatform) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink-soft">{intro}</p>
      {platforms.map((p) => (
        <button
          key={p.id}
          disabled={!p.available}
          onClick={() => onPick(p.id)}
          className="flex w-full items-center gap-3 rounded-lg border border-line p-3 text-left transition hover:border-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-line disabled:hover:bg-transparent"
        >
          <PlatformBadge platform={p.id} size={36} />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-ink">{p.name}</div>
            <div className="text-xs text-ink-muted">{p.available ? describe(p) : p.unavailableReason}</div>
          </div>
        </button>
      ))}
    </div>
  );
}

export function AddAccountDialog({ initialPlatform }: { initialPlatform?: Platform }) {
  const platforms = useApp((s) => s.platforms);
  const login = useApp((s) => s.login);
  const setLogin = useApp((s) => s.setLogin);
  const setDialog = useApp((s) => s.setDialog);
  const setScope = useApp((s) => s.setScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const addWebAccount = useApp((s) => s.addWebAccount);
  /** Set before the app is picked, so that its sign-in page already opens through the proxy. */
  const [proxy, setProxy] = useState<ProxyDraft | null>(null);
  const [defaultProxy] = useDefaultProxy();
  /** In the desktop app people sign in on the app's own page; connecting through its API is for advanced use. */
  const [viaApi, setViaApi] = useState(!desktop || Boolean(initialPlatform));
  const loginRef = useRef(login);
  loginRef.current = login;
  const started = useRef(false);

  const begin = async (platform: Platform) => {
    setBusy(true);
    setError(null);
    try {
      setLogin(await api.beginLogin(platform));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    // Guard against React StrictMode running this effect twice in development.
    if (initialPlatform && !started.current) {
      started.current = true;
      void begin(initialPlatform);
    }
    return () => {
      // Abandoned sign-ins are cancelled so the server can release resources.
      const current = loginRef.current;
      if (current && current.step.kind !== 'done' && current.step.kind !== 'failed') {
        void api.cancelLogin(current.loginId).catch(() => undefined);
      }
      setLogin(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (values: Record<string, string>) => {
    if (!login) return;
    setBusy(true);
    setError(null);
    try {
      setLogin(await api.submitLogin(login.loginId, values));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    if (login && login.step.kind !== 'done') void api.cancelLogin(login.loginId).catch(() => undefined);
    setLogin(null);
    setError(null);
  };

  const close = () => setDialog(null);
  const platformName = login ? (platforms.find((p) => p.id === login.platform)?.name ?? login.platform) : '';
  const step = login?.step;

  return (
    <Modal title={login ? `Connect ${platformName}` : 'Add an account'} onClose={close} width={!login && !viaApi ? 'max-w-xl' : undefined}>
      {login && step?.kind !== 'done' && (
        <button onClick={back} className="mb-3 flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
          <ChevronLeft size={16} /> Choose another app
        </button>
      )}
      {error && <div className="mb-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{error}</div>}
      {!login && !busy && !viaApi && (
        <>
          <div className="mb-4 rounded-lg border border-line px-3 py-2.5">
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-sm font-medium text-ink">{defaultProxy ? 'Connect through its own proxy' : 'Connect through a proxy'}</span>
                <span className="block text-xs text-ink-muted">
                  {defaultProxy
                    ? `Otherwise it connects through the default proxy, ${describeProxy(defaultProxy)}.`
                    : 'For this account only. The app never sees the address of your own connection.'}
                </span>
              </span>
              <input type="checkbox" checked={proxy !== null} onChange={(e) => setProxy(e.target.checked ? EMPTY_PROXY : null)} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
            </label>
            {proxy && (
              <div className="mt-3">
                <ProxyFields draft={proxy} onChange={setProxy} />
              </div>
            )}
          </div>
          <WebAppPicker
            onPick={(app) => {
              const settings = proxy && readDraft(proxy);
              if (proxy && !settings) return setError('Enter the address and port of the proxy first, such as proxy.example.com:8080.');
              setBusy(true);
              setError(null);
              void addWebAccount(app, settings).then((message) => {
                // Without an error the new account has opened and this dialog is gone.
                if (!message) return;
                setError(message);
                setBusy(false);
              });
            }}
          />
          <button onClick={() => setViaApi(true)} className="mt-4 flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
            Advanced: connect through the app's API <ChevronRight size={15} />
          </button>
        </>
      )}
      {!login && !busy && viaApi && (
        <>
          {desktop && (
            <button onClick={() => setViaApi(false)} className="mb-3 flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
              <ChevronLeft size={16} /> Back to normal sign-in
            </button>
          )}
          <PlatformPicker
            platforms={platforms}
            intro={
              desktop
                ? 'Connects without opening the app itself. Full chat history appears in the AOChat inbox and you reply from there. Some apps need keys or tokens.'
                : 'Choose the app you want to connect.'
            }
            describe={(p) => p.description}
            onPick={(p) => void begin(p)}
          />
          <DesktopHint />
        </>
      )}
      {!login && busy && (
        <div className="flex justify-center py-8 text-ink-faint">
          <Loader2 className="animate-spin" />
        </div>
      )}
      {step?.kind === 'form' && (
        <StepForm key={`${step.title}|${step.error ?? ''}|${step.fields.map((f) => f.name).join()}`} step={step} busy={busy} onSubmit={(v) => void submit(v)} />
      )}
      {step?.kind === 'qr' && (
        <div className="space-y-3 text-center">
          <h3 className="font-semibold text-ink">{step.title}</h3>
          {step.description && <p className="text-sm text-ink-soft">{step.description}</p>}
          {step.error && <div className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{step.error}</div>}
          <img src={step.qrDataUrl} alt="Login QR code" className="mx-auto h-64 w-64 rounded-lg border border-line" />
          <p className="flex items-center justify-center gap-2 text-xs text-ink-muted">
            <Loader2 size={14} className="animate-spin" /> Waiting for you to scan…
          </p>
        </div>
      )}
      {step?.kind === 'progress' && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <Loader2 className="animate-spin text-accent-text" />
          <div className="font-medium text-ink">{step.title}</div>
          {step.description && <p className="text-sm text-ink-soft">{step.description}</p>}
        </div>
      )}
      {step?.kind === 'done' && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <CheckCircle2 size={40} className="text-emerald-500" />
          <div className="font-semibold text-ink">Account connected</div>
          <p className="text-sm text-ink-soft">Your chats are syncing and will appear in a moment.</p>
          <button
            onClick={() => {
              setScope(step.accountId);
              close();
            }}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-strong"
          >
            Open chats
          </button>
        </div>
      )}
      {step?.kind === 'failed' && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <XCircle size={40} className="text-red-500" />
          <div className="font-semibold text-ink">Could not connect</div>
          <p className="text-sm text-ink-soft">{step.error}</p>
          <button onClick={() => void begin(login!.platform)} className="rounded-lg border border-line-strong px-4 py-2 text-sm font-medium hover:bg-hover">
            Try again
          </button>
        </div>
      )}
    </Modal>
  );
}
