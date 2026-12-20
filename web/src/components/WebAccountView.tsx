import { webAppOf, type AccountDTO } from '@aochat/shared';
import { ArrowLeft, ArrowRight, ExternalLink, House, Loader2, MonitorDown, Power, RefreshCw, Route, Settings2, WifiOff } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { desktop, useOverlayOpen } from '../lib/desktop';
import { useApp } from '../store';
import { PlatformBadge, PlatformGlyph } from './PlatformIcon';

function BarButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-md p-1.5 text-ink-muted hover:bg-muted hover:text-ink disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function Notice({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <div className="text-ink-faint">{icon}</div>
      <div className="mt-1 font-semibold text-ink">{title}</div>
      <p className="max-w-sm text-sm text-ink-muted">{text}</p>
      {children && <div className="mt-2 flex gap-2">{children}</div>}
    </div>
  );
}

const button = 'flex items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover';

/** The chat app's own web version, signed in like in a browser. The desktop shell draws the page over the host element. */
export function WebAccountView({ account }: { account: AccountDTO }) {
  const state = useApp((s) => s.webStates[account.id]);
  const setDialog = useApp((s) => s.setDialog);
  const settleWebUnread = useApp((s) => s.settleWebUnread);
  const covered = useOverlayOpen();
  const hostRef = useRef<HTMLDivElement>(null);
  /** Still image that stands in for the page while a dialog is open. */
  const [still, setStill] = useState<string | null>(null);
  const app = webAppOf(account);
  const appName = app?.name ?? account.displayName;
  const running = Boolean(desktop && state && account.enabled);

  // Seeing the app counts as catching up, for apps that do not report an unread count.
  useEffect(() => {
    settleWebUnread(account.id);
    return () => settleWebUnread(account.id);
  }, [account.id, settleWebUnread]);

  useLayoutEffect(() => {
    if (!desktop || !running) return;
    const bridge = desktop;
    if (covered) {
      let current = true;
      void bridge.web
        .snapshot(account.id)
        .catch(() => null)
        .then((image) => {
          if (!current) return;
          setStill(image);
          // Hide the page only after the still has been painted, so nothing flickers.
          requestAnimationFrame(() => requestAnimationFrame(() => current && bridge.web.hide()));
        });
      return () => {
        current = false;
      };
    }
    const host = hostRef.current!;
    const place = () => {
      const r = host.getBoundingClientRect();
      bridge.web.show(account.id, { x: r.x, y: r.y, width: r.width, height: r.height });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(host);
    window.addEventListener('resize', place);
    const timer = window.setTimeout(() => setStill(null), 200);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.clearTimeout(timer);
    };
  }, [running, covered, account.id]);

  useEffect(() => () => desktop?.web.hide(), []);

  const command = (c: 'back' | 'forward' | 'reload' | 'home') => desktop?.web.command(account.id, c);

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface" aria-label={account.displayName}>
      <header className="relative flex h-11 shrink-0 items-center gap-1 border-b border-line px-3">
        <span className="text-ink-faint" title={appName}>
          <PlatformGlyph platform={account.platform} size={18} />
        </span>
        <h1 className="ml-1 min-w-0 flex-1 truncate text-sm font-semibold text-ink">{account.displayName}</h1>
        {running && state?.proxy && (
          <span
            className="mr-1 flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-text"
            title={state.proxy === 'default' ? 'This account connects only through the default proxy' : 'This account connects only through its own proxy'}
          >
            <Route size={12} /> Proxy
          </span>
        )}
        {running && (
          <>
            <BarButton label="Back" disabled={!state?.canGoBack} onClick={() => command('back')}>
              <ArrowLeft size={16} />
            </BarButton>
            <BarButton label="Forward" disabled={!state?.canGoForward} onClick={() => command('forward')}>
              <ArrowRight size={16} />
            </BarButton>
            <BarButton label="Reload" onClick={() => command('reload')}>
              <RefreshCw size={16} className={state?.busy ? 'animate-spin' : ''} />
            </BarButton>
            <BarButton label={`${appName} start page`} onClick={() => command('home')}>
              <House size={16} />
            </BarButton>
          </>
        )}
        <BarButton label="Account settings" onClick={() => setDialog({ type: 'account', accountId: account.id })}>
          <Settings2 size={16} />
        </BarButton>
        {running && state?.busy && (
          <div role="progressbar" aria-label={`Loading ${appName}`} className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden">
            <div className="animate-loading h-full w-1/3 bg-accent" />
          </div>
        )}
      </header>
      <div ref={hostRef} className="relative min-h-0 flex-1 bg-canvas" data-testid="web-app-host">
        {still && <img src={still} alt="" className="absolute inset-0 h-full w-full" />}
        {!desktop ? (
          <Notice
            icon={<PlatformBadge platform={account.platform} size={48} />}
            title="Open this account in the desktop app"
            text={`${account.displayName} was signed in through the AOChat desktop app, so its chats open there. Messages that arrived through it are in All chats.`}
          >
            <a href={app?.url} target="_blank" rel="noopener noreferrer" className={button}>
              <ExternalLink size={15} /> Open {appName} in this browser
            </a>
          </Notice>
        ) : !account.enabled ? (
          <Notice icon={<Power size={36} />} title="This account is turned off" text="Turn it on in the account settings to get its messages again.">
            <button className={button} onClick={() => setDialog({ type: 'account', accountId: account.id })}>
              <Settings2 size={15} /> Account settings
            </button>
          </Notice>
        ) : state?.status === 'error' ? (
          <Notice icon={<WifiOff size={36} />} title={`Could not open ${appName}`} text={`${state.error ?? ''} AOChat keeps trying${state.proxy ? ' and does not connect without the proxy' : ''}.`}>
            <button className={button} onClick={() => command('reload')}>
              <RefreshCw size={15} /> Try now
            </button>
            {state.proxy && (
              <button
                className={button}
                onClick={() => setDialog(state.proxy === 'default' ? { type: 'settings', section: 'proxy' } : { type: 'account', accountId: account.id })}
              >
                <Settings2 size={15} /> Proxy settings
              </button>
            )}
          </Notice>
        ) : (
          !still && (
            <div role="status" className="flex h-full flex-col items-center justify-center gap-3 text-sm text-ink-muted">
              <Loader2 className="animate-spin text-accent-text" /> Opening {appName}…
            </div>
          )
        )}
      </div>
    </section>
  );
}

/** Small note for people using AOChat in a browser. */
export function DesktopHint() {
  if (desktop) return null;
  return (
    <p className="mt-3 flex items-start gap-2 rounded-lg bg-accent-soft px-3 py-2 text-left text-xs text-ink-soft">
      <MonitorDown size={16} className="mt-0.5 shrink-0 text-accent-text" />
      The AOChat desktop app signs in to each chat app on its normal sign-in page, with no keys or tokens to set up.
    </p>
  );
}
