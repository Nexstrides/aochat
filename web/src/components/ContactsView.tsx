import type { ContactDTO, Platform } from '@aochat/shared';
import { ArrowLeft, AtSign, Loader2, MessageSquare, Phone, RefreshCw, Search, Star, Tag, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, urls } from '../lib/api';
import { useApp } from '../store';
import { Avatar } from './Avatar';
import { PLATFORM_META } from './PlatformIcon';

function TagEditor({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [input, setInput] = useState('');
  const add = () => {
    const t = input.trim().replace(/,$/, '');
    if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...tags, t]);
    setInput('');
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line-strong p-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30">
      {tags.map((t) => (
        <span key={t} className="flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-text">
          {t}
          <button onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Remove ${t}`} className="hover:text-accent">
            <X size={12} />
          </button>
        </span>
      ))}
      <input
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
          if (e.key === 'Backspace' && !input && tags.length) onChange(tags.slice(0, -1));
        }}
        onBlur={add}
        placeholder={tags.length ? '' : 'Add a tag and press Enter'}
        className="min-w-24 flex-1 text-sm outline-none"
      />
    </div>
  );
}

function ContactDetail({ contact, onSaved }: { contact: ContactDTO; onSaved: (c: ContactDTO) => void }) {
  const account = useApp((s) => s.accounts.find((a) => a.id === contact.accountId));
  const openChat = useApp((s) => s.openChat);
  const upsertChat = useApp.setState;
  const reportError = useApp((s) => s.reportError);
  const [notes, setNotes] = useState(contact.notes);
  const [opening, setOpening] = useState(false);

  useEffect(() => setNotes(contact.notes), [contact.id, contact.notes]);

  const save = async (patch: { notes?: string; tags?: string[]; favorite?: boolean }) => {
    try {
      onSaved(await api.updateContact(contact.id, patch));
    } catch (err) {
      reportError(err);
    }
  };

  const message = async () => {
    setOpening(true);
    try {
      const chat = await api.openContactChat(contact.id);
      upsertChat((s) => ({ chats: { ...s.chats, [chat.id]: chat } }));
      openChat(chat.id);
    } catch (err) {
      reportError(err);
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-lg p-8">
      <div className="flex flex-col items-center text-center">
        <Avatar name={contact.name} src={contact.hasAvatar ? urls.contactAvatar(contact.id) : null} platform={contact.platform} size={88} />
        <h2 className="mt-3 text-xl font-bold text-ink">{contact.name}</h2>
        <div className="text-sm text-ink-muted">
          {PLATFORM_META[contact.platform].name} · {account?.displayName ?? 'Unknown account'}
        </div>
        <div className="mt-4 flex gap-2">
          <button
            onClick={() => void message()}
            disabled={opening}
            className="flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-60"
          >
            {opening ? <Loader2 size={16} className="animate-spin" /> : <MessageSquare size={16} />} Message
          </button>
          <button
            onClick={() => void save({ favorite: !contact.favorite })}
            className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium ${
              contact.favorite ? 'border-warn/40 bg-warn-soft text-warn' : 'border-line-strong hover:bg-hover'
            }`}
          >
            <Star size={16} className={contact.favorite ? 'fill-amber-400 text-amber-500' : ''} /> {contact.favorite ? 'Favourite' : 'Add to favourites'}
          </button>
        </div>
      </div>

      <dl className="mt-6 space-y-2 rounded-xl bg-surface p-4 shadow-sm">
        {contact.username && (
          <div className="flex items-center gap-3 text-sm">
            <AtSign size={16} className="text-ink-faint" />
            <span className="text-ink">{contact.username}</span>
          </div>
        )}
        {contact.phone && (
          <div className="flex items-center gap-3 text-sm">
            <Phone size={16} className="text-ink-faint" />
            <span className="text-ink">{contact.phone}</span>
          </div>
        )}
        {!contact.username && !contact.phone && <div className="text-sm text-ink-muted">No extra details from {PLATFORM_META[contact.platform].name}.</div>}
      </dl>

      <div className="mt-6">
        <div className="mb-1.5 flex items-center gap-2 text-sm font-medium text-ink-soft">
          <Tag size={14} /> Tags
        </div>
        <TagEditor tags={contact.tags} onChange={(tags) => void save({ tags })} />
      </div>

      <label className="mt-6 block">
        <span className="text-sm font-medium text-ink-soft">Notes</span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => notes !== contact.notes && void save({ notes })}
          rows={5}
          placeholder="Private notes about this contact. Only visible in your workspace."
          className="mt-1.5 w-full rounded-lg border border-line-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
        />
      </label>
    </div>
  );
}

export function ContactsView({ narrow = false, onDetailChange }: { narrow?: boolean; onDetailChange?: (open: boolean) => void }) {
  const accounts = useApp((s) => s.accounts);
  const reportError = useApp((s) => s.reportError);
  const toast = useApp((s) => s.toast);
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState<Platform | ''>('');
  const [tag, setTag] = useState('');
  const [favorites, setFavorites] = useState(false);
  const [selected, setSelectedState] = useState<string | null>(null);
  const setSelected = (id: string | null) => {
    setSelectedState(id);
    onDetailChange?.(id !== null);
  };
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, allTags] = await Promise.all([
        api.contacts({ q: q || undefined, platform: platform || undefined, tag: tag || undefined, favorite: favorites || undefined }),
        api.contactTags(),
      ]);
      setContacts(list);
      setTags(allTags);
    } catch (err) {
      reportError(err);
    } finally {
      setLoading(false);
    }
  }, [q, platform, tag, favorites, reportError]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(t);
  }, [load]);

  const sync = async () => {
    setSyncing(true);
    try {
      const result = await api.syncContacts();
      toast({
        kind: result.failed.length ? 'error' : 'info',
        title: `Synced ${result.synced} contacts`,
        body: result.failed.length ? `${result.failed.length} account(s) were offline and skipped.` : undefined,
      });
      await load();
    } catch (err) {
      reportError(err);
    } finally {
      setSyncing(false);
    }
  };

  const platforms = useMemo(() => [...new Set(accounts.map((a) => a.platform))], [accounts]);
  const accountNames = useMemo(() => new Map(accounts.map((a) => [a.id, a.displayName])), [accounts]);
  const current = contacts.find((c) => c.id === selected) ?? null;

  const onSaved = (c: ContactDTO) => {
    setContacts((list) => list.map((x) => (x.id === c.id ? c : x)));
    void api.contactTags().then(setTags);
  };

  return (
    <>
      <section
        className={`flex shrink-0 flex-col border-r border-line bg-surface ${narrow ? (current ? 'hidden' : 'w-full min-w-0 flex-1 border-r-0') : 'w-[340px]'}`}
        aria-label="Contacts"
      >
        <header className="space-y-3 px-4 pt-4 pb-3">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-bold text-ink">Contacts</h1>
            <button
              onClick={() => void sync()}
              disabled={syncing}
              title="Import contacts from connected accounts"
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-accent-text hover:bg-accent-soft disabled:opacity-50"
            >
              <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} /> Sync
            </button>
          </div>
          <div className="relative">
            <Search size={16} className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-faint" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, username, phone, notes"
              className="w-full rounded-lg bg-muted py-2 pr-3 pl-9 text-sm outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as Platform | '')}
              className="rounded-lg border border-line bg-surface px-2 py-1 text-xs"
            >
              <option value="">All apps</option>
              {platforms.map((p) => (
                <option key={p} value={p}>
                  {PLATFORM_META[p].name}
                </option>
              ))}
            </select>
            <select value={tag} onChange={(e) => setTag(e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-1 text-xs">
              <option value="">All tags</option>
              {tags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              onClick={() => setFavorites((f) => !f)}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-xs ${
                favorites ? 'border-warn/40 bg-warn-soft text-warn' : 'border-line'
              }`}
            >
              <Star size={12} /> Favourites
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-10 text-ink-faint">
              <Loader2 className="animate-spin" />
            </div>
          ) : contacts.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-ink-muted">
              {q || tag || platform || favorites ? 'No contacts match.' : 'No contacts yet. Use Sync to import them from your connected accounts.'}
            </div>
          ) : (
            contacts.map((c) => (
              <button
                key={c.id}
                onClick={() => setSelected(c.id)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left ${c.id === selected ? 'bg-accent-soft' : 'hover:bg-hover'}`}
              >
                <Avatar name={c.name} src={c.hasAvatar ? urls.contactAvatar(c.id) : null} platform={c.platform} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-sm font-semibold text-ink">{c.name}</span>
                    {c.favorite && <Star size={12} className="shrink-0 fill-amber-400 text-amber-500" />}
                  </div>
                  <div className="truncate text-xs text-ink-muted">
                    {[c.username && `@${c.username}`, c.phone].filter(Boolean).join(' · ') || PLATFORM_META[c.platform].name}
                  </div>
                  {accounts.length > 1 && (
                    <div className="truncate text-[11px] text-ink-faint">{accountNames.get(c.accountId)}</div>
                  )}
                  {c.tags.length > 0 && (
                    <div className="mt-1 flex gap-1 overflow-hidden">
                      {c.tags.slice(0, 3).map((t) => (
                        <span key={t} className="rounded-full bg-muted px-1.5 text-[10px] text-ink-soft">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      </section>
      <section className={`min-w-0 flex-1 overflow-y-auto bg-canvas ${narrow && !current ? 'hidden' : ''}`}>
        {current ? (
          <>
            {narrow && (
              <button onClick={() => setSelected(null)} className="m-3 flex items-center gap-1 rounded-md px-2 py-1 text-sm text-ink-muted hover:bg-muted">
                <ArrowLeft size={16} /> Contacts
              </button>
            )}
            <ContactDetail key={current.id} contact={current} onSaved={onSaved} />
          </>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-ink-faint">Select a contact to see details</div>
        )}
      </section>
    </>
  );
}
