import { DEFAULT_PROXY_ID, parseProxy, PROXY_TYPES, type ProxyInfo, type ProxySettings, type ProxyType } from '@aochat/shared';
import { Loader2, Route } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { desktop } from '../lib/desktop';
import { useApp } from '../store';

/** What is typed in the proxy fields, before it is checked. */
export interface ProxyDraft {
  type: ProxyType;
  address: string;
  username: string;
  password: string;
}

export const EMPTY_PROXY: ProxyDraft = { type: 'http', address: '', username: '', password: '' };

const fromInfo = (p: ProxyInfo): ProxyDraft => ({ type: p.type, address: `${p.host}:${p.port}`, username: p.username, password: '' });

/** "HTTP proxy.example.com:8080" */
export const describeProxy = (p: ProxyInfo) => `${PROXY_TYPES[p.type]} ${p.host}:${p.port}`;

/** The settings to use, or null while the address is not complete. An empty password keeps a saved one. */
export function readDraft(draft: ProxyDraft, hasSaved = false): ProxySettings | null {
  const parsed = parseProxy(draft.address, draft.type);
  if (!parsed) return null;
  if (parsed.username) return parsed;
  return { ...parsed, username: draft.username.trim(), password: draft.password || (hasSaved ? null : '') };
}

/** The English name of a two-letter country code. */
export const countryName = (code: string | null) => {
  try {
    return code && new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
  } catch {
    return code;
  }
};

const field =
  'mt-1 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/30';
const label = 'block text-sm font-medium text-ink-soft';

/** The proxy fields and the "Check proxy" button. A saved password comes from savedFor: an account's id, or DEFAULT_PROXY_ID. */
export function ProxyFields({ draft, onChange, savedFor = null, hasSaved = false }: { draft: ProxyDraft; onChange: (d: ProxyDraft) => void; savedFor?: string | null; hasSaved?: boolean }) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const settings = readDraft(draft, hasSaved);
  const change = (patch: Partial<ProxyDraft>) => {
    setResult(null);
    onChange({ ...draft, ...patch });
  };

  const check = async () => {
    setChecking(true);
    setResult(null);
    const r = await desktop!.web.checkProxy(settings!, savedFor).catch(() => ({ error: 'The check did not finish. Please try again.' }));
    setChecking(false);
    const place = r.error === undefined ? countryName(r.country) : null;
    setResult(r.error === undefined ? { ok: true, text: `It works. Apps will see the address ${r.ip}${place ? ` (${place})` : ''}.` } : { ok: false, text: r.error });
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[7rem_1fr] gap-3">
        <label className={label}>
          Type
          <select value={draft.type} disabled={checking} onChange={(e) => change({ type: e.target.value as ProxyType })} className={field}>
            {Object.entries(PROXY_TYPES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Address and port
          <input
            value={draft.address}
            disabled={checking}
            onChange={(e) => change({ address: e.target.value })}
            onPaste={(e) => {
              // Providers hand out one line with everything in it; put each part in its place.
              const p = parseProxy(e.clipboardData.getData('text'), draft.type);
              if (!p) return;
              e.preventDefault();
              change({ type: p.type, address: `${p.host}:${p.port}`, ...(p.username ? { username: p.username, password: p.password ?? '' } : {}) });
            }}
            placeholder="proxy.example.com:8080"
            spellCheck={false}
            autoComplete="off"
            className={field}
          />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className={label}>
          User name
          <input value={draft.username} disabled={checking} onChange={(e) => change({ username: e.target.value })} placeholder="If it needs one" spellCheck={false} autoComplete="off" className={field} />
        </label>
        <label className={label}>
          Password
          <input
            type="password"
            value={draft.password}
            disabled={checking}
            onChange={(e) => change({ password: e.target.value })}
            placeholder={hasSaved ? 'Saved' : ''}
            autoComplete="off"
            className={field}
          />
        </label>
      </div>
      <p className="text-xs text-ink-muted">
        Use a proxy you trust that keeps the same address. If the address changes often, apps may ask you to sign in again. Calls may not work through a proxy.
      </p>
      <button
        type="button"
        disabled={!settings || checking}
        onClick={() => void check()}
        className="flex items-center gap-2 rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover disabled:opacity-40"
      >
        {checking && <Loader2 size={14} className="animate-spin" />} Check proxy
      </button>
      {result && (
        <p role="status" className={`text-sm ${result.ok ? 'text-ink' : 'text-danger'}`}>
          {result.text}
        </p>
      )}
    </div>
  );
}

/** A saved proxy: one line on what is in use, and a form to change or remove it. */
function SavedProxy({
  title,
  status,
  saved,
  savedFor,
  startLabel,
  removeLabel,
  onSave,
}: {
  title: string;
  status: string;
  saved: ProxyInfo | null;
  savedFor: string;
  startLabel: string;
  removeLabel: string;
  onSave: (proxy: ProxySettings | null) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState<ProxyDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async (proxy: ProxySettings | null) => {
    setBusy(true);
    const problem = await onSave(proxy).catch(() => 'The proxy could not be saved. Please try again.');
    setBusy(false);
    setError(problem);
    if (!problem) setDraft(null);
  };
  const settings = draft && readDraft(draft, saved?.hasPassword);

  return (
    <section className="mt-4 rounded-lg border border-line px-3 py-2.5" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-ink">{title}</div>
          <div className="text-xs text-ink-muted">{status}</div>
        </div>
        {!draft && (
          <button
            onClick={() => setDraft(saved ? fromInfo(saved) : EMPTY_PROXY)}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover"
          >
            <Route size={14} /> {startLabel}
          </button>
        )}
      </div>
      {draft && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (settings) void apply(settings);
          }}
        >
          <ProxyFields draft={draft} onChange={setDraft} savedFor={savedFor} hasSaved={saved?.hasPassword} />
          {error && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {error}
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2 border-t border-line pt-3">
            {saved && (
              <button type="button" disabled={busy} onClick={() => void apply(null)} className="mr-auto rounded-lg px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger-soft">
                {removeLabel}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setDraft(null)} className="rounded-lg px-3 py-1.5 text-sm hover:bg-hover">
              Cancel
            </button>
            <button
              type="submit"
              disabled={!settings || busy}
              className="flex items-center gap-2 rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40"
            >
              {busy && <Loader2 size={14} className="animate-spin" />} Save proxy
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** The proxy every account without its own uses, or null. Null too while it is being read. */
export function useDefaultProxy(): [ProxyInfo | null, () => Promise<void>] {
  const [proxy, setProxy] = useState<ProxyInfo | null>(null);
  const reload = useCallback(async () => {
    if (desktop) setProxy(await desktop.web.defaultProxy().catch(() => null));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return [proxy, reload];
}

/** The proxy of one account, in its settings. */
export function AccountProxy({ accountId }: { accountId: string }) {
  const [saved, setSaved] = useState<ProxyInfo | null>(null);
  const [fallback, reloadDefault] = useDefaultProxy();

  const reload = useCallback(async () => {
    const all = await desktop!.web.proxies().catch(() => null);
    if (all) setSaved(all[accountId] ?? null);
  }, [accountId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <SavedProxy
      title="Proxy"
      status={
        saved
          ? `Connects only through ${describeProxy(saved)}.`
          : fallback
            ? `Connects only through the default proxy, ${describeProxy(fallback)}. Change it in Settings, under Proxy.`
            : 'Uses the normal connection of this computer.'
      }
      saved={saved}
      savedFor={accountId}
      startLabel={saved ? 'Change' : fallback ? 'Use its own proxy' : 'Use a proxy'}
      removeLabel={fallback ? 'Use the default proxy' : 'Stop using it'}
      onSave={async (proxy) => {
        const problem = await desktop!.web.setProxy(accountId, proxy);
        if (!problem) useApp.getState().forgetAddresses([accountId]);
        await Promise.all([reload(), reloadDefault()]);
        return problem;
      }}
    />
  );
}

/** The default proxy, in the app's settings. */
export function DefaultProxy() {
  const [saved, reload] = useDefaultProxy();
  return (
    <div>
      <p className="text-sm text-ink-soft">
        Accounts you sign in to on the app&apos;s own page connect through this proxy, unless they have a proxy of their own in their settings. They connect only through it: if the proxy stops
        working, they show an error and do not fall back to your own connection.
      </p>
      <SavedProxy
        title="Default proxy"
        status={saved ? `Accounts without their own proxy connect only through ${describeProxy(saved)}.` : 'Not set. Accounts without their own proxy use the normal connection of this computer.'}
        saved={saved}
        savedFor={DEFAULT_PROXY_ID}
        startLabel={saved ? 'Change' : 'Set a default proxy'}
        removeLabel="Stop using it"
        onSave={async (proxy) => {
          const problem = await desktop!.web.setDefaultProxy(proxy);
          // Every account without its own proxy may connect differently now.
          if (!problem) useApp.getState().forgetAddresses();
          await reload();
          return problem;
        }}
      />
      <p className="mt-3 text-xs text-ink-muted">
        Saving it opens those accounts again through the new proxy. Accounts connected through an app&apos;s API do not use it, and links that open in your normal browser do not either.
      </p>
    </div>
  );
}
