import { ACCENTS, type Accent, type DesktopSettings, type NotificationSettings, type UserSettings } from '@aochat/shared';
import { AppWindow, Bell, Keyboard, Monitor, Moon, Palette, Sun } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { desktop } from '../lib/desktop';
import { desktopSupported, playChime, requestDesktopPermission } from '../lib/notify';
import { useApp } from '../store';
import { Modal } from './Modal';
import { Kbd, SegmentedControl, SHORTCUTS } from './ui';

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

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={`flex items-center justify-between gap-4 py-2.5 ${disabled ? 'opacity-50' : ''}`}>
      <div>
        <div className="text-sm font-medium text-ink">{label}</div>
        {hint && <div className="text-xs text-ink-muted">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition ${checked ? 'bg-accent' : 'bg-muted-strong'}`}
      >
        <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition ${checked ? 'translate-x-5' : ''}`} />
      </button>
    </label>
  );
}

function tomorrowMorning(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
}

function DesktopTab() {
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

type Tab = 'appearance' | 'notifications' | 'desktop' | 'shortcuts';

const TABS: Array<{ id: Tab; label: string; icon: ReactNode }> = [
  { id: 'appearance', label: 'Appearance', icon: <Palette size={16} /> },
  { id: 'notifications', label: 'Notifications', icon: <Bell size={16} /> },
  ...(desktop ? [{ id: 'desktop' as const, label: 'Desktop', icon: <AppWindow size={16} /> }] : []),
  { id: 'shortcuts', label: 'Shortcuts', icon: <Keyboard size={16} /> },
];

export function SettingsDialog({ initialTab = 'appearance' }: { initialTab?: Tab }) {
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);
  const setDialog = useApp((s) => s.setDialog);
  const toast = useApp((s) => s.toast);
  const [tab, setTab] = useState<Tab>(initialTab);
  const n = settings.notifications;

  const save = (patch: Partial<UserSettings>) => void saveSettings({ ...settings, ...patch });
  const update = (patch: Partial<NotificationSettings>) => save({ notifications: { ...n, ...patch } });
  const dndActive = n.dndUntil !== null && n.dndUntil > Date.now();

  return (
    <Modal title="Settings" onClose={() => setDialog(null)} width="max-w-xl">
      <div className="mb-4 flex gap-1 border-b border-line" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition ${
              tab === t.id ? 'border-accent text-accent-text' : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'appearance' && (
        <div className="space-y-6">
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
                  className={`h-8 w-8 rounded-full transition ${settings.accent === a ? 'ring-2 ring-ink ring-offset-2 ring-offset-raised' : 'hover:scale-110'}`}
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
      )}

      {tab === 'notifications' && (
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

          <h3 className="mt-5 text-xs font-semibold tracking-wide text-ink-muted uppercase">Do not disturb</h3>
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
      )}

      {tab === 'desktop' && <DesktopTab />}

      {tab === 'shortcuts' && (
        <ul className="divide-y divide-line">
          {SHORTCUTS.map((s) => (
            <li key={s.label} className="flex items-center justify-between py-2.5 text-sm">
              <span className="text-ink">{s.label}</span>
              <span className="flex gap-1">
                {s.keys.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
