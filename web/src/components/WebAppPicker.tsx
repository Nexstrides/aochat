import { WEB_APPS, websiteUrl, type Platform, type WebAppInfo } from '@aochat/shared';
import { Globe, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { PLATFORM_META, PlatformBadge } from './PlatformIcon';

type Entry = [Platform, WebAppInfo];
const APPS = Object.entries(WEB_APPS) as Entry[];

const field =
  'mt-1 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30';

/** Add any other site that people use for chat or mail, by its address. */
function WebsiteForm({ onAdd }: { onAdd: (site: { url: string; name?: string }) => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const address = websiteUrl(url);
    setInvalid(!address);
    if (address) onAdd({ url: address, name: name.trim() || undefined });
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-line p-3" aria-label="Another website">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-ink-soft">
          Address
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="mail.example.com" autoFocus className={field} />
        </label>
        <label className="block text-sm font-medium text-ink-soft">
          Name (optional)
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Company mail" className={field} />
        </label>
      </div>
      {invalid && (
        <p role="alert" className="text-sm text-danger">
          Enter the address of a secure (https) website, such as mail.example.com.
        </p>
      )}
      <button type="submit" disabled={!url.trim()} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-40">
        Add website
      </button>
    </form>
  );
}

/** Every app people can sign in to on its own page. */
export function WebAppPicker({ onPick }: { onPick: (app: { platform: Platform; url?: string; name?: string }) => void }) {
  const [query, setQuery] = useState('');
  const [website, setWebsite] = useState(false);
  const q = query.trim().toLowerCase();
  const named = APPS.filter(([, app]) => app.name.toLowerCase().includes(q) || app.kind.startsWith(q));
  // "hotmail" or "facebook" name the account rather than the app.
  const found = named.length > 0 ? named : APPS.filter(([, app]) => app.signIn.toLowerCase().includes(q));
  const groups = [
    { title: 'Chat', apps: found.filter(([, a]) => a.kind === 'chat') },
    { title: 'Mail', apps: found.filter(([, a]) => a.kind === 'mail') },
  ].filter((g) => g.apps.length > 0);

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-soft">Choose an app, then sign in on its own page as you would in a browser. You can add the same app more than once.</p>
      <label className="flex items-center gap-2 rounded-lg bg-muted px-3">
        <Search size={16} className="text-ink-faint" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search apps"
          aria-label="Search apps"
          className="h-9 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
        />
      </label>
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-ink-muted uppercase">{group.title}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {group.apps.map(([id, app]) => (
              <button
                key={id}
                onClick={() => onPick({ platform: id })}
                className="flex items-center gap-3 rounded-lg border border-line p-2.5 text-left transition hover:border-accent hover:bg-accent-soft"
              >
                <PlatformBadge platform={id} size={32} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-ink">{PLATFORM_META[id].name}</span>
                  <span className="block truncate text-xs text-ink-muted">{app.signIn}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {groups.length === 0 && !website && <p className="text-center text-sm text-ink-muted">No app called “{query}”. You can add its website below.</p>}
      {website ? (
        <WebsiteForm onAdd={(site) => onPick({ platform: 'website', ...site })} />
      ) : (
        <button
          onClick={() => setWebsite(true)}
          className="flex w-full items-center gap-3 rounded-lg border border-dashed border-line-strong p-2.5 text-left hover:border-accent hover:bg-accent-soft"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-ink-soft">
            <Globe size={18} />
          </span>
          <span>
            <span className="block text-sm font-semibold text-ink">Another website</span>
            <span className="block text-xs text-ink-muted">Any other chat or mail service, by its address</span>
          </span>
        </button>
      )}
    </div>
  );
}
