import { ACCENTS, type Accent, type DesktopSettings, type NotificationSettings, type UserSettings } from '@aochat/shared';
import { AppWindow, ArrowLeft, Bell, ChevronRight, Info, Keyboard, KeyRound, Loader2, Monitor, Moon, Palette, RefreshCw, Route, Sun, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { desktop, useOverlay } from '../lib/desktop';
import { desktopSupported, playChime, requestDesktopPermission } from '../lib/notify';
import { useApp, type SettingsSection } from '../store';
import { PinSettings } from './PinSettings';
import { AppAddresses } from './AddressCheck';
import { DefaultProxy } from './ProxySettings';
import { SyncSettings } from './SyncSettings';
import { ReleaseNotes, UpdateButton, UpdateProgress, useUpdates } from './UpdateNotice';
import { Kbd, SegmentedControl, SHORTCUTS, Toggle, useNarrow } from './ui';

const ACCENT_SWATCH: Record<Accent, string> = {
  indigo: '#4f46e5',
  blue: '#2563eb',
  emerald: '#059669',
  rose: '#e11d48',
  amber: '#d97706',
};

/** Lets people find out whether Windows itself is holding notifications back. */
function TestNotification() {
  const [result, setResult] = useState<string | null>(null);
  const run = async () => {
    setResult(null);
    const { shown, error } = await desktop!.testNotification();
    setResult(
      shown
        ? 'Sent. If you did not see it, turn on notifications for AOChat in Windows Settings, under System, Notifications, and check that Focus assist is off.'
        : `Windows did not show the notification${error ? ` (${error})` : ''}. Check System, Notifications in Windows Settings.`,
    );
  };
  return (
    <div className="pt-1">
      <button onClick={() => void run()} className="rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover">
        Show a test notification
      </button>
      {result && (
        <p role="status" className="mt-2 text-xs text-ink-muted">
          {result}
        </p>
      )}
    </div>
  );
}

function tomorrowMorning(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
}

function DesktopSection() {
  const reportError = useApp((s) => s.reportError);
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  useEffect(() => {
    desktop?.getSettings().then(setSettings, reportError);
  }, [reportError]);
  if (!desktop || !settings) return null;
  const update = (patch: Partial<DesktopSettings>) => void desktop!.setSettings(patch).then(setSettings, reportError);
  return (
    <div>
      <div className="divide-y divide-line">
        <Toggle
          label="Keep running when the window is closed"
          hint="AOChat stays in the tray so messages keep arriving."
          checked={settings.closeToTray}
          onChange={(v) => update({ closeToTray: v })}
        />
        <Toggle
          label="Start when you sign in to this computer"
          hint="Opens quietly in the tray."
          checked={settings.openAtLogin}
          onChange={(v) => update({ openAtLogin: v })}
        />
      </div>
      <p className="mt-4 text-xs text-ink-muted">AOChat {desktop.version}. Your sign-ins and messages are stored only on this computer.</p>
    </div>
  );
}

function AppearanceSection() {
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);
  const save = (patch: Partial<UserSettings>) => void saveSettings({ ...settings, ...patch });
  return (
    <div className="space-y-7">
      <section>
        <h3 className="mb-2 text-sm font-medium text-ink">Theme</h3>
        <SegmentedControl
          label="Theme"
          value={settings.theme}
          onChange={(theme) => save({ theme })}
          options={[
            { value: 'system', label: 'System', icon: <Monitor size={14} /> },
            { value: 'light', label: 'Light', icon: <Sun size={14} /> },
            { value: 'dark', label: 'Dark', icon: <Moon size={14} /> },
          ]}
        />
      </section>
      <section>
        <h3 className="mb-2 text-sm font-medium text-ink">Accent colour</h3>
        <div className="flex gap-3" role="radiogroup" aria-label="Accent colour">
          {ACCENTS.map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={settings.accent === a}
              aria-label={a}
              title={a[0]!.toUpperCase() + a.slice(1)}
              onClick={() => save({ accent: a })}
              className={`h-8 w-8 rounded-full transition ${settings.accent === a ? 'ring-2 ring-ink ring-offset-2 ring-offset-canvas' : 'hover:scale-110'}`}
              style={{ background: ACCENT_SWATCH[a] }}
            />
          ))}
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-medium text-ink">Density</h3>
        <SegmentedControl
          label="Density"
          value={settings.density}
          onChange={(density) => save({ density })}
          options={[
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'compact', label: 'Compact' },
          ]}
        />
        <p className="mt-1.5 text-xs text-ink-muted">Compact fits more chats and messages on screen.</p>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-medium text-ink">Sidebar icons</h3>
        <SegmentedControl
          label="Sidebar icon size"
          value={settings.sidebarSize}
          onChange={(sidebarSize) => save({ sidebarSize })}
          options={[
            { value: 'small', label: 'Small' },
            { value: 'medium', label: 'Medium' },
            { value: 'large', label: 'Large' },
          ]}
        />
        <p className="mt-1.5 text-xs text-ink-muted">Right-click an account in the sidebar to choose its icon.</p>
      </section>
    </div>
  );
}

function NotificationsSection() {
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);
  const toast = useApp((s) => s.toast);
  const n = settings.notifications;
  const update = (patch: Partial<NotificationSettings>) => void saveSettings({ ...settings, notifications: { ...n, ...patch } });
  const dndActive = n.dndUntil !== null && n.dndUntil > Date.now();
  return (
    <div>
      <div className="divide-y divide-line">
        <Toggle label="In-app notifications" hint="Show a pop-up when a message arrives." checked={n.enabled} onChange={(v) => update({ enabled: v })} />
        <Toggle
          label="Sound"
          checked={n.sound}
          disabled={!n.enabled}
          onChange={(v) => {
            update({ sound: v });
            if (v) playChime();
          }}
        />
        <Toggle
          label="Desktop notifications"
          hint={
            desktop
              ? 'Shown by your operating system while you are doing something else.'
              : !desktopSupported()
                ? 'Not supported in this browser.'
                : typeof Notification !== 'undefined' && Notification.permission === 'denied'
                  ? 'Blocked in browser settings.'
                  : 'Shown by your operating system while the tab is in the background.'
          }
          checked={n.desktop}
          disabled={!n.enabled || !desktopSupported()}
          onChange={async (v) => {
            if (v && !desktop) {
              const permission = await requestDesktopPermission();
              if (permission !== 'granted') {
                toast({ kind: 'error', title: 'Desktop notifications are blocked', body: 'Allow notifications for this site in your browser settings.' });
                return;
              }
            }
            update({ desktop: v });
          }}
        />
        <Toggle label="Show message preview" hint="Include message text in notifications." checked={n.showPreview} disabled={!n.enabled} onChange={(v) => update({ showPreview: v })} />
        {desktop && <TestNotification />}
      </div>

      <h3 className="mt-6 text-xs font-semibold tracking-wide text-ink-muted uppercase">Do not disturb</h3>
      <p className="mt-1 text-sm text-ink-soft">
        {dndActive ? `Notifications are paused until ${new Date(n.dndUntil!).toLocaleString()}.` : 'Pause all notifications for a while.'}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {[
          { label: '1 hour', until: () => Date.now() + 3600_000 },
          { label: '8 hours', until: () => Date.now() + 8 * 3600_000 },
          { label: 'Until tomorrow', until: tomorrowMorning },
        ].map((o) => (
          <button key={o.label} onClick={() => update({ dndUntil: o.until() })} className="rounded-full border border-line-strong px-3 py-1 text-sm text-ink hover:bg-hover">
            {o.label}
          </button>
        ))}
        {dndActive && (
          <button onClick={() => update({ dndUntil: null })} className="rounded-full bg-accent px-3 py-1 text-sm font-medium text-white">
            Resume now
          </button>
        )}
      </div>
    </div>
  );
}

function ShortcutsSection() {
  return (
    <ul className="divide-y divide-line">
      {SHORTCUTS.map((s) => (
        <li key={s.label} className="flex items-center justify-between gap-4 py-2.5 text-sm">
          <span className="text-ink">{s.label}</span>
          <span className="flex shrink-0 gap-1">
            {s.keys.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The version, and updates from nexstrides.org with a button to look for one now. */
function AboutSection() {
  const view = useUpdates();
  if (!desktop || !view) return null;
  const working = view.downloading !== null || view.installing;
  const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const offer = view.available;
  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-semibold text-ink">AOChat {view.current}</p>
        <p className="mt-1 text-xs text-ink-muted">
          {view.supported
            ? 'AOChat looks for a new version on nexstrides.org when it starts and every 6 hours. It asks before it installs one, and checks the download against its checksum first.'
            : 'This copy of AOChat does not update itself. New versions are on aochat.nexstrides.org.'}
        </p>
      </div>
      {view.supported && (
        <>
          {offer ? (
            <div className="space-y-3 rounded-lg border border-line p-4">
              <p className="text-sm font-medium text-ink">
                AOChat {offer.version} is available.{view.skipped === offer.version ? ' You chose to skip this version.' : ''}
              </p>
              <ReleaseNotes notes={offer.notes} />
              <UpdateProgress view={view} />
              <UpdateButton view={view} />
            </div>
          ) : (
            <p role="status" className="text-sm text-ink-soft">
              {view.checking ? 'Checking for updates…' : view.checkedAt ? `AOChat is up to date. Last checked ${when(view.checkedAt)}.` : ''}
            </p>
          )}
          {view.error && (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
              {view.error}
            </p>
          )}
          <button
            onClick={() => void desktop!.updates.check()}
            disabled={view.checking || working}
            className="flex items-center gap-2 rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-hover disabled:opacity-40"
          >
            {view.checking && <Loader2 size={14} className="animate-spin" />}
            Check for updates
          </button>
        </>
      )}
    </div>
  );
}

interface Item {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
}

/** The sidebar, in groups. PIN, proxy, sync, the window settings and updates exist only in the desktop app. */
const GROUPS: Array<{ label: string; items: Item[] }> = [
  {
    label: 'App',
    items: [
      { id: 'appearance', label: 'Appearance', icon: Palette },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
    ],
  },
  ...(desktop
    ? [
        { label: 'Security', items: [{ id: 'pin' as const, label: 'PIN', icon: KeyRound }] },
        { label: 'Network', items: [{ id: 'proxy' as const, label: 'Proxy', icon: Route }] },
        { label: 'Accounts and sync', items: [{ id: 'sync' as const, label: 'Sync', icon: RefreshCw }] },
        { label: 'Windows', items: [{ id: 'desktop' as const, label: 'Desktop', icon: AppWindow }] },
        { label: 'About', items: [{ id: 'about' as const, label: 'About AOChat', icon: Info }] },
      ]
    : []),
];

const ITEMS = GROUPS.flatMap((g) => g.items);

function itemFor(section: SettingsSection | undefined): Item {
  return ITEMS.find((i) => i.id === section) ?? ITEMS[0]!;
}

function SectionContent({ section }: { section: SettingsSection }) {
  switch (section) {
    case 'appearance':
      return <AppearanceSection />;
    case 'notifications':
      return <NotificationsSection />;
    case 'shortcuts':
      return <ShortcutsSection />;
    case 'pin':
      return <PinSettings />;
    case 'proxy':
      return (
        <>
          <DefaultProxy />
          <AppAddresses />
        </>
      );
    case 'sync':
      return <SyncSettings />;
    case 'desktop':
      return <DesktopSection />;
    case 'about':
      return <AboutSection />;
  }
}

const iconButton = 'rounded-lg p-1.5 text-ink-muted hover:bg-hover hover:text-ink';

/**
 * Settings, as a page over the whole workspace: setting items in a sidebar, the chosen one beside it.
 * The chats stay where they were underneath, so closing it returns to the same account and conversation.
 * In a narrow window the sidebar is a list of its own, and an item opens over it.
 */
export function SettingsPage({ section: requested }: { section?: SettingsSection }) {
  const setDialog = useApp((s) => s.setDialog);
  const narrow = useNarrow();
  const [current, setCurrent] = useState<Item>(() => itemFor(requested));
  /** Narrow windows only: show the list of items rather than one item. */
  const [listShown, setListShown] = useState(!requested);
  /** Narrow windows only: the list comes back from the left after an item. */
  const [cameBack, setCameBack] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useOverlay();

  const close = () => setDialog(null);
  const showingList = narrow && listShown;

  // Whatever opens a section while the page is already open shows that section.
  useEffect(() => {
    if (!requested) return;
    setCurrent(itemFor(requested));
    setListShown(false);
  }, [requested]);

  // Back where people were: the button or field that opened the page gets the focus again.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    },
    [opener],
  );

  useLayoutEffect(() => {
    contentRef.current?.scrollTo(0, 0);
    if (showingList || !narrow) navRef.current?.querySelector<HTMLButtonElement>(`[data-section="${current.id}"]`)?.focus();
    else headingRef.current?.focus();
  }, [current, showingList, narrow]);

  // Escape returns to the chats, after anything inside the page that handles it itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setDialog(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setDialog]);

  const choose = (item: Item) => {
    setCurrent(item);
    setListShown(false);
  };

  // Arrow keys move through the items; Enter or Space opens one.
  const onNavKey = (e: ReactKeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const buttons = [...(navRef.current?.querySelectorAll<HTMLButtonElement>('[data-section]') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const last = buttons.length - 1;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? last : e.key === 'ArrowDown' ? Math.min(i + 1, last) : Math.max(i - 1, 0);
    buttons[next]?.focus();
  };

  const nav = (
    <nav ref={navRef} aria-label="Settings" onKeyDown={onNavKey} className={`flex min-h-0 flex-col bg-surface ${narrow ? `w-full ${cameBack ? 'animate-slide-back' : ''}` : 'w-64 shrink-0 border-r border-line'}`}>
      <div className="flex h-16 shrink-0 items-center gap-2 px-3">
        <button onClick={close} className={iconButton} aria-label="Back to chats" title="Back to chats (Esc)">
          <ArrowLeft size={20} />
        </button>
        <h1 id="settings-title" className="text-xl font-bold text-ink">
          Settings
        </h1>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {GROUPS.map((group, g) => (
          <div key={group.label} className="mt-3 first:mt-1">
            <p id={`settings-group-${g}`} className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-ink-faint uppercase">
              {group.label}
            </p>
            <ul aria-labelledby={`settings-group-${g}`} className="space-y-0.5">
              {group.items.map((item) => {
                const selected = !narrow && item.id === current.id;
                const Icon = item.icon;
                return (
                  <li key={item.id}>
                    <button
                      data-section={item.id}
                      aria-current={selected ? 'page' : undefined}
                      tabIndex={item.id === current.id ? 0 : -1}
                      onClick={() => choose(item)}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 text-left text-sm transition ${narrow ? 'py-3' : 'py-2'} ${
                        selected ? 'bg-accent-soft font-medium text-accent-text' : 'text-ink-soft hover:bg-hover hover:text-ink'
                      }`}
                    >
                      <Icon size={18} className={selected ? undefined : 'text-ink-muted'} aria-hidden />
                      <span className="flex-1">{item.label}</span>
                      {narrow && <ChevronRight size={16} className="text-ink-faint" aria-hidden />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );

  const content = (
    <div ref={contentRef} className={`min-w-0 flex-1 overflow-y-auto bg-canvas ${narrow ? 'animate-slide-in' : ''}`}>
      <div className={`w-full max-w-2xl ${narrow ? 'px-4 pb-8' : 'px-10 pt-4 pb-12'}`}>
        <div className={`flex items-center gap-2 ${narrow ? 'h-14' : 'h-12'}`}>
          {narrow && (
            <button
              onClick={() => {
                setListShown(true);
                setCameBack(true);
              }}
              className={iconButton}
              aria-label="Back to settings"
              title="Back to settings"
            >
              <ArrowLeft size={20} />
            </button>
          )}
          <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-ink">
            {current.label}
          </h2>
        </div>
        <div key={current.id} className="mt-4">
          <SectionContent section={current.id} />
        </div>
      </div>
    </div>
  );

  return (
    <section aria-labelledby="settings-title" className="animate-fade-in absolute inset-0 z-30 flex bg-canvas">
      {narrow && !showingList && <h1 id="settings-title" className="sr-only">Settings</h1>}
      {(!narrow || showingList) && nav}
      {!showingList && content}
    </section>
  );
}
