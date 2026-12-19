import { hasProfilePicture, webAppOf, type AccountIcon as AccountIconValue } from '@aochat/shared';
import { ArrowDown, ArrowUp, ImagePlus, Loader2, LogIn, RefreshCw, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../lib/api';
import { desktop } from '../lib/desktop';
import { squareIcon } from '../lib/image';
import { useApp } from '../store';
import { AccountIcon } from './AccountIcon';
import { AccountAddress } from './AddressCheck';
import { Modal } from './Modal';
import { PLATFORM_META } from './PlatformIcon';
import { AccountProxy } from './ProxySettings';

const SWATCHES = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#64748b'];

const EMOJI = ['💼', '🏠', '👪', '❤️', '🎮', '🎓', '🛒', '✈️', '⚽', '🎵', '🚀', '⭐'];

const STATUS_TEXT = {
  connected: 'Connected',
  connecting: 'Connecting…',
  disconnected: 'Disconnected',
  auth_required: 'Sign-in required',
  error: 'Error',
} as const;

export function AccountDialog({ accountId, onSignInAgain }: { accountId: string; onSignInAgain: () => void }) {
  const account = useApp((s) => s.accounts.find((a) => a.id === accountId));
  const setDialog = useApp((s) => s.setDialog);
  const upsertAccount = useApp((s) => s.upsertAccount);
  const reportError = useApp((s) => s.reportError);
  const toast = useApp((s) => s.toast);
  const [name, setName] = useState(account?.displayName ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const webState = useApp((s) => s.webStates[accountId]);
  const place = useApp((s) => s.accounts.findIndex((a) => a.id === accountId));
  const count = useApp((s) => s.accounts.length);
  const moveAccount = useApp((s) => s.moveAccount);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!account) return null;
  const isWeb = account.kind === 'web';
  const appName = PLATFORM_META[account.platform].name;
  const webApp = account.kind === 'web' ? webAppOf(account) : undefined;
  const webStatus = !account.enabled
    ? 'Turned off'
    : !desktop
      ? 'Runs in the AOChat desktop app'
      : webState?.status === 'error'
        ? (webState.error ?? 'Could not open')
        : webState?.status === 'ready'
          ? 'Running'
          : 'Opening…';
  const close = () => setDialog(null);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(null);
    }
  };

  const save = (patch: { displayName?: string | null; color?: string | null; icon?: AccountIconValue; enabled?: boolean }) =>
    run('save', async () => upsertAccount(await api.updateAccount(account.id, patch)));

  return (
    <Modal title="Account settings" onClose={close}>
      <div className="flex items-center gap-3">
        <AccountIcon account={account} size={52} />
        <div className="min-w-0">
          <div className="truncate font-semibold text-ink">{account.profileName}</div>
          <div className="truncate text-sm text-ink-muted">
            {webApp?.name ?? appName}
            {account.username && ` · @${account.username}`}
          </div>
          <div className="text-xs text-ink-muted">
            {isWeb ? webStatus : STATUS_TEXT[account.status]}
            {!isWeb && account.statusMessage && ` — ${account.statusMessage}`}
          </div>
        </div>
      </div>

      {webApp?.alerts && <p className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-xs text-ink-soft">Not getting alerts? {webApp.alerts}</p>}

      <label className="mt-5 block">
        <span className="text-sm font-medium text-ink-soft">Label in this workspace</span>
        <div className="mt-1 flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={account.profileName}
            className="flex-1 rounded-lg border border-line-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
          />
          <button
            onClick={() => void save({ displayName: name.trim() || null })}
            disabled={busy !== null || name === account.displayName}
            className="rounded-lg bg-accent px-3 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40"
          >
            Save
          </button>
        </div>
      </label>

      <div className="mt-4">
        <span className="text-sm font-medium text-ink-soft">Icon</span>
        <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Icon">
          {(
            [
              ...(hasProfilePicture(account) ? [{ label: `Profile picture from ${appName}`, icon: { type: 'avatar' } }] : []),
              { label: `${appName} logo`, icon: { type: 'app' } },
              { label: 'Initials', icon: { type: 'initials' } },
              ...EMOJI.map((value) => ({ label: value, icon: { type: 'emoji', value } })),
              ...(account.icon.type === 'image' ? [{ label: 'Your picture', icon: account.icon }] : []),
            ] as Array<{ label: string; icon: AccountIconValue }>
          ).map(({ label, icon }) => {
            const selected = JSON.stringify(icon) === JSON.stringify(account.icon);
            return (
              <button
                key={label}
                title={label}
                aria-label={label}
                aria-pressed={selected}
                disabled={busy !== null}
                onClick={() => void save({ icon })}
                className={`rounded-full ${selected ? 'ring-2 ring-ink ring-offset-2 ring-offset-raised' : 'hover:opacity-80'}`}
              >
                {icon.type === 'emoji' ? (
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-lg leading-none">{icon.value}</span>
                ) : (
                  <AccountIcon account={{ ...account, icon }} size={32} />
                )}
              </button>
            );
          })}
          <button
            onClick={() => fileRef.current?.click()}
            disabled={busy !== null}
            className="flex h-8 items-center gap-1.5 rounded-full border border-line-strong px-3 text-xs font-medium text-ink-soft hover:bg-hover"
          >
            <ImagePlus size={14} /> Picture…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            aria-label="Choose a picture"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void run('save', async () => upsertAccount(await api.updateAccount(account.id, { icon: { type: 'image', value: await squareIcon(file) } })));
            }}
          />
        </div>
      </div>

      <div className="mt-4">
        <span className="text-sm font-medium text-ink-soft">Colour</span>
        <div className="mt-2 flex flex-wrap gap-2">
          {SWATCHES.map((c) => (
            <button
              key={c}
              onClick={() => void save({ color: c })}
              className={`h-7 w-7 rounded-full ${account.color === c ? 'ring-2 ring-ink ring-offset-2 ring-offset-raised' : ''}`}
              style={{ background: c }}
              aria-label={`Colour ${c}`}
            />
          ))}
          <button onClick={() => void save({ color: null })} className="rounded-full border border-line-strong px-2 text-xs text-ink-soft">
            Auto
          </button>
        </div>
      </div>

      <label className="mt-4 flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
        <div>
          <div className="text-sm font-medium text-ink">Enabled</div>
          <div className="text-xs text-ink-muted">
            {isWeb ? 'Turned-off accounts stay signed in but get no messages and use no memory.' : 'Disabled accounts stay signed in but stop syncing.'}
          </div>
        </div>
        <input
          type="checkbox"
          checked={account.enabled}
          onChange={(e) => void save({ enabled: e.target.checked })}
          className="h-5 w-5 accent-[var(--accent)]"
        />
      </label>

      {count > 1 && (
        <section aria-label="Place in the sidebar" className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
          <div>
            <div className="text-sm font-medium text-ink">Place in the sidebar</div>
            <div className="text-xs text-ink-muted" aria-live="polite">
              {place + 1} of {count}. You can also drag its icon.
            </div>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <button
              onClick={() => void moveAccount(account.id, place - 1)}
              disabled={place <= 0}
              className="flex items-center gap-1 rounded-lg border border-line-strong px-2.5 py-1.5 text-sm text-ink hover:bg-hover disabled:opacity-40"
            >
              <ArrowUp size={14} /> Move up
            </button>
            <button
              onClick={() => void moveAccount(account.id, place + 1)}
              disabled={place >= count - 1}
              className="flex items-center gap-1 rounded-lg border border-line-strong px-2.5 py-1.5 text-sm text-ink hover:bg-hover disabled:opacity-40"
            >
              <ArrowDown size={14} /> Move down
            </button>
          </div>
        </section>
      )}

      {isWeb && desktop && <AccountProxy accountId={account.id} />}
      {isWeb && desktop && <AccountAddress accountId={account.id} />}

      <div className={`mt-4 grid grid-cols-2 gap-2 ${isWeb ? 'hidden' : ''}`}>
        {account.status === 'auth_required' ? (
          <button
            onClick={onSignInAgain}
            className="col-span-2 flex items-center justify-center gap-2 rounded-lg bg-accent py-2 text-sm font-semibold text-white hover:bg-accent-strong"
          >
            <LogIn size={16} /> Sign in again
          </button>
        ) : (
          <>
            <button
              disabled={!account.enabled || busy !== null}
              onClick={() => void run('reconnect', () => api.reconnectAccount(account.id))}
              className="flex items-center justify-center gap-2 rounded-lg border border-line-strong py-2 text-sm font-medium hover:bg-hover disabled:opacity-40"
            >
              {busy === 'reconnect' ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />} Reconnect
            </button>
            <button
              disabled={account.status !== 'connected' || busy !== null}
              onClick={() =>
                void run('sync', async () => {
                  await api.syncAccount(account.id);
                  toast({ kind: 'info', title: 'Chats refreshed' });
                })
              }
              className="flex items-center justify-center gap-2 rounded-lg border border-line-strong py-2 text-sm font-medium hover:bg-hover disabled:opacity-40"
            >
              {busy === 'sync' ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />} Refresh chats
            </button>
          </>
        )}
      </div>

      <div className="mt-6 border-t border-line pt-4">
        {confirmRemove ? (
          <div className="rounded-lg bg-danger-soft p-3">
            <p className="text-sm text-danger">
              Remove <strong>{account.displayName}</strong>?{' '}
              {isWeb
                ? `This erases its ${appName} sign-in from this computer, along with its inbox entries, contacts and notes. ${appName} may still list this computer as a signed-in device; you can end that session in ${appName} itself.`
                : 'This signs the workspace out of the account and deletes its cached chats, contacts and notes.'}
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setConfirmRemove(false)} className="rounded-lg px-3 py-1.5 text-sm hover:bg-danger-soft">
                Cancel
              </button>
              <button
                disabled={busy !== null}
                onClick={() => void run('remove', () => api.removeAccount(account.id))}
                className="flex items-center gap-2 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {busy === 'remove' && <Loader2 size={14} className="animate-spin" />} Remove account
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => setConfirmRemove(true)} className="flex items-center gap-2 text-sm font-medium text-danger hover:text-danger">
            <Trash2 size={16} /> Remove account
          </button>
        )}
      </div>
    </Modal>
  );
}
