import type { AccountDTO, AddressCheck, ConnectionRoute } from '@aochat/shared';
import { Loader2, RefreshCw, ShieldAlert, ShieldCheck, ShieldX, Shield } from 'lucide-react';
import type { ReactNode } from 'react';
import { useApp } from '../store';
import { AccountIcon } from './AccountIcon';
import { countryName } from './ProxySettings';

type Tone = 'safe' | 'warn' | 'bad' | 'muted';

export interface AddressStatus {
  tone: Tone;
  label: string;
  detail: string;
}

const VIA: Record<ConnectionRoute, string> = {
  account: 'its own proxy',
  default: 'the default proxy',
  direct: 'the normal connection of this computer',
};

const where = (check: AddressCheck) => [check.ip, countryName(check.country)].filter(Boolean).join(', ');

/**
 * What the last check says about an account, in plain words. Addresses seen from accounts that
 * connect directly are this computer's own, so a proxy that shows one of them hides nothing.
 */
export function addressStatus(account: AccountDTO, via: ConnectionRoute, check: AddressCheck | null, ownAddresses: ReadonlySet<string>): AddressStatus {
  if (!account.enabled) return { tone: 'muted', label: 'Turned off', detail: 'It has no connection, so there is nothing to check.' };
  if (!check) return { tone: 'muted', label: 'Not checked', detail: `Connects through ${VIA[via]}.` };
  if (check.via !== via) return { tone: 'muted', label: 'Check again', detail: `Its connection changed since the last check. It now connects through ${VIA[via]}.` };
  if (check.ip && check.via === 'direct') {
    return { tone: 'warn', label: 'Not hidden', detail: `No proxy: apps see the address of this computer's connection, ${where(check)}.` };
  }
  if (check.ip && ownAddresses.has(check.ip)) {
    return { tone: 'warn', label: 'Same as your own address', detail: `Connects through ${VIA[check.via]}, but apps see the same address as accounts without a proxy: ${where(check)}.` };
  }
  if (check.ip) return { tone: 'safe', label: check.via === 'account' ? 'Hidden by its own proxy' : 'Hidden by the default proxy', detail: `Apps see ${where(check)}.` };
  if (check.proxyDown) return { tone: 'bad', label: 'Proxy not working', detail: `${check.error ?? ''} The app stays offline and never uses your own address.`.trim() };
  return { tone: 'muted', label: 'Check failed', detail: check.error ?? 'The check gave no answer.' };
}

const TONES: Record<Tone, { icon: ReactNode; text: string }> = {
  safe: { icon: <ShieldCheck size={16} />, text: 'text-emerald-600 dark:text-emerald-400' },
  warn: { icon: <ShieldAlert size={16} />, text: 'text-amber-600 dark:text-amber-400' },
  bad: { icon: <ShieldX size={16} />, text: 'text-red-600 dark:text-red-400' },
  muted: { icon: <Shield size={16} />, text: 'text-ink-muted' },
};

/** "at 14:05", or with the date when it was not today. */
function checkedAt(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `Checked at ${time}` : `Checked ${d.toLocaleDateString()} at ${time}`;
}

/** Each account's route, its last check, and the addresses this computer showed without a proxy. */
function useAddresses() {
  const accounts = useApp((s) => s.accounts);
  const webStates = useApp((s) => s.webStates);
  const addresses = useApp((s) => s.addresses);
  const own = new Set(
    Object.values(addresses)
      .map((a) => a.check)
      .filter((c): c is AddressCheck => Boolean(c?.ip && c.via === 'direct'))
      .map((c) => c.ip!),
  );
  const entry = (a: AccountDTO) => {
    const via: ConnectionRoute = webStates[a.id]?.proxy ?? 'direct';
    const found = addresses[a.id];
    return { via, check: found?.check ?? null, checking: found?.checking ?? false, status: addressStatus(a, via, found?.check ?? null, own) };
  };
  return { accounts: accounts.filter((a) => a.kind === 'web'), entry };
}

function Status({ status, check }: { status: AddressStatus; check: AddressCheck | null }) {
  const tone = TONES[status.tone];
  return (
    <div className="min-w-0">
      <div className={`flex items-center gap-1.5 text-sm font-medium ${tone.text}`}>
        <span aria-hidden>{tone.icon}</span>
        {status.label}
      </div>
      <div className="text-xs text-ink-muted">
        {status.detail}
        {check && ` ${checkedAt(check.at)}.`}
      </div>
    </div>
  );
}

const checkButton = 'flex shrink-0 items-center gap-1.5 rounded-lg border border-line-strong px-2.5 py-1.5 text-sm text-ink hover:bg-hover disabled:opacity-40';

/** The address check of one account, for its settings. */
export function AccountAddress({ accountId }: { accountId: string }) {
  const { accounts, entry } = useAddresses();
  const checkAddress = useApp((s) => s.checkAddress);
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return null;
  const { check, checking, status } = entry(account);
  return (
    <section aria-label="Address" className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
      <div className="min-w-0" aria-live="polite">
        <div className="text-sm font-medium text-ink">Address apps see</div>
        <Status status={status} check={check} />
      </div>
      <button onClick={() => void checkAddress(account.id)} disabled={checking || !account.enabled} className={checkButton}>
        {checking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Check address
      </button>
    </section>
  );
}

/** Every browser-based account with the address it connects from, for Settings → Proxy. */
export function AppAddresses() {
  const { accounts, entry } = useAddresses();
  const checkAddress = useApp((s) => s.checkAddress);
  const checkAll = useApp((s) => s.checkAllAddresses);
  const anyChecking = accounts.some((a) => entry(a).checking);
  return (
    <section aria-labelledby="app-addresses" className="mt-6">
      <div className="flex items-center justify-between gap-3">
        <h3 id="app-addresses" className="text-sm font-semibold text-ink">
          Address each app uses
        </h3>
        <button onClick={() => void checkAll()} disabled={anyChecking || !accounts.some((a) => a.enabled)} className={checkButton}>
          {anyChecking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Check all
        </button>
      </div>
      <p className="mt-1 text-xs text-ink-muted">
        Each check opens cloudflare.com/cdn-cgi/trace through the app&apos;s own connection, without its cookies, and shows the address and country it sees. With a proxy, nothing is sent
        unless the proxy is in place.
      </p>
      {accounts.length === 0 ? (
        <p className="mt-3 text-sm text-ink-muted">No accounts that sign in on the app&apos;s own page yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line" aria-live="polite">
          {accounts.map((a) => {
            const { check, checking, status } = entry(a);
            return (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                <AccountIcon account={a} size={28} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-ink">{a.displayName}</div>
                  <Status status={status} check={check} />
                </div>
                <button
                  onClick={() => void checkAddress(a.id)}
                  disabled={checking || !a.enabled}
                  aria-label={`Check the address of ${a.displayName}`}
                  className={checkButton}
                >
                  {checking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Check
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-xs text-ink-muted">Accounts connected through an app&apos;s API are not listed: they use the normal connection of this computer.</p>
    </section>
  );
}
