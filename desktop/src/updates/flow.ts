/**
 * In-app updates, without Electron: when to show the notice, Later and Skip this version, and the
 * checks on what the update file names. updates/index.ts connects it to electron-updater.
 */
import type { UpdateOffer, UpdateView } from '@aochat/shared';

/** Where updates come from: the website's downloads folder, and nowhere else. */
export const UPDATE_FEED = 'https://nexstrides.org/downloads/';
/** The update file is aochat.yml, so it does not clash with the other apps' files in the same folder. */
export const UPDATE_CHANNEL = 'aochat';
/** The installer the update file has to name. */
export const UPDATE_FILE = 'AOChat-Setup.exe';
/** How often AOChat asks while it runs, after the check at start. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** What electron-updater says about the newest version. */
export interface UpdateInfo {
  version: string;
  files: Array<{ url: string }>;
  releaseNotes?: string | Array<{ version: string; note: string | null }> | null;
}

/** The parts of electron-updater this uses; a fake in the tests. */
export interface Updater {
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo } | null>;
  /** Resolves once the file is downloaded and matched its checksum. */
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
  onProgress(listener: (percent: number) => void): void;
}

export interface UpdateStore {
  data: { skippedUpdate: string | null };
  save(): boolean;
}

function parts(version: string): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? match.slice(1).map(Number) : null;
}

/** True only for a plain x.y.z version above the one running, so nothing can take the app back. */
export function isNewer(version: string, current: string): boolean {
  const next = parts(version);
  const now = parts(current);
  if (!next || !now) return false;
  for (let i = 0; i < 3; i++) if (next[i] !== now[i]) return next[i]! > now[i]!;
  return false;
}

/** A file the update names, if it is in the downloads folder: no other site, folder or query. */
export function feedFile(url: string, feed = UPDATE_FEED): string | null {
  try {
    const resolved = new URL(url, feed);
    if (!resolved.href.startsWith(feed) || resolved.search || resolved.hash) return null;
    const name = resolved.href.slice(feed.length);
    return /^[\w.-]+$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** The changelog section as a list of plain sentences: one item per bullet, without Markdown marks. */
export function releaseNotes(notes: UpdateInfo['releaseNotes']): string[] {
  const text = typeof notes === 'string' ? notes : Array.isArray(notes) ? notes.map((n) => n.note ?? '').join('\n') : '';
  const items: string[] = [];
  let paragraph = true;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      items.push(bullet[1]!);
      paragraph = false;
    } else if (!line) {
      paragraph = true;
    } else if (/^#+\s/.test(line)) {
      paragraph = true;
    } else if (paragraph || items.length === 0) {
      items.push(line);
      paragraph = false;
    } else {
      items[items.length - 1] += ` ${line}`;
    }
  }
  return items
    .map((item) => withoutTags(item).replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim().slice(0, 1000))
    .filter(Boolean)
    .slice(0, 30);
}

/** Text with anything between < and > left out, nested ones too, and no < or > left. */
function withoutTags(text: string): string {
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '<') depth++;
    else if (ch === '>') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}

/** Words for the person, without the technical detail. */
export function updateProblem(err: unknown, during: 'check' | 'download'): string {
  const text = err instanceof Error ? `${(err as { code?: string }).code ?? ''} ${err.message}` : String(err);
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|\b404\b/.test(text)) return 'There is no update information on nexstrides.org yet. Please try again later.';
  if (/checksum mismatch|sha512|sha2 /i.test(text)) return 'The download did not match its checksum, so it was not installed. Please try again later.';
  if (/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK|ERR_CONNECTION|ERR_TIMED_OUT|ERR_ADDRESS_UNREACHABLE|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN/.test(text)) {
    return 'AOChat could not reach nexstrides.org. Check your connection and try again.';
  }
  if (/ERR_BLOCKED_BY_CLIENT/.test(text)) return 'The update points somewhere other than nexstrides.org, so AOChat did not download it.';
  return during === 'check' ? 'AOChat could not check for updates. Please try again later.' : 'The update could not be downloaded. Please try again later.';
}

/** The state behind the notice and Settings → About, and what its buttons do. */
export class UpdateFlow {
  private info: UpdateInfo | null = null;
  private laterFor: string | null = null;
  private readonly view: UpdateView;

  constructor(
    private readonly opts: {
      /** Null where AOChat does not update itself. */
      updater: Updater | null;
      store: UpdateStore;
      current: string;
      emit(view: UpdateView): void;
      feed?: string;
      log?(message: string): void;
    },
  ) {
    this.view = {
      supported: opts.updater !== null,
      current: opts.current,
      checking: false,
      checkedAt: null,
      available: null,
      notice: false,
      skipped: opts.store.data.skippedUpdate ?? null,
      downloading: null,
      installing: false,
      error: null,
    };
    opts.updater?.onProgress((percent) => {
      const rounded = Math.max(0, Math.min(100, Math.floor(percent)));
      if (this.view.downloading !== null && rounded !== this.view.downloading) this.set({ downloading: rounded });
    });
  }

  get state(): UpdateView {
    const { available } = this.view;
    return { ...this.view, available: available && { ...available, notes: [...available.notes] } };
  }

  private set(patch: Partial<UpdateView>): void {
    Object.assign(this.view, patch);
    const version = this.view.available?.version;
    this.view.notice = Boolean(version) && version !== this.view.skipped && version !== this.laterFor;
    this.opts.emit(this.state);
  }

  /** Asks nexstrides.org for the newest version. A check that did not work shows only when asked for. */
  async check(asked: boolean): Promise<UpdateView> {
    const { updater } = this.opts;
    if (!updater || this.view.checking || this.view.downloading !== null || this.view.installing) return this.state;
    this.set({ checking: true, ...(asked ? { error: null } : {}) });
    try {
      const result = await updater.checkForUpdates();
      const info = result?.isUpdateAvailable && isNewer(result.updateInfo.version, this.opts.current) ? result.updateInfo : null;
      this.info = info;
      const available: UpdateOffer | null = info && { version: info.version, notes: releaseNotes(info.releaseNotes) };
      this.set({ checking: false, checkedAt: Date.now(), available, error: null });
    } catch (err) {
      this.opts.log?.(`Update check failed: ${err instanceof Error ? err.message : String(err)}`);
      this.set({ checking: false, ...(asked ? { error: updateProblem(err, 'check') } : {}) });
    }
    return this.state;
  }

  /** Update now: download, check, then restart into the new version. */
  async install(): Promise<UpdateView> {
    const { updater } = this.opts;
    const info = this.info;
    if (!updater || !info || this.view.downloading !== null || this.view.installing) return this.state;
    const files = info.files.map((f) => feedFile(f.url, this.opts.feed));
    if (files.length === 0 || files.some((name) => name !== UPDATE_FILE)) {
      this.opts.log?.(`Update ${info.version} names files AOChat does not download: ${info.files.map((f) => f.url).join(', ')}`);
      this.set({ error: 'This update is not where AOChat expects it, so it was not downloaded.' });
      return this.state;
    }
    this.set({ downloading: 0, error: null });
    try {
      await updater.downloadUpdate();
    } catch (err) {
      this.opts.log?.(`Update download failed: ${err instanceof Error ? err.message : String(err)}`);
      this.set({ downloading: null, error: updateProblem(err, 'download') });
      return this.state;
    }
    this.set({ downloading: null, installing: true });
    try {
      // Without the installer's pages, and AOChat opens again when it is done.
      updater.quitAndInstall(true, true);
    } catch (err) {
      this.opts.log?.(`Update install failed: ${err instanceof Error ? err.message : String(err)}`);
      this.set({ installing: false, error: 'The update could not be installed. Please try again later.' });
    }
    return this.state;
  }

  later(): UpdateView {
    this.laterFor = this.view.available?.version ?? null;
    this.set({ error: null });
    return this.state;
  }

  skip(): UpdateView {
    const version = this.view.available?.version;
    if (!version) return this.state;
    this.opts.store.data.skippedUpdate = version;
    this.opts.store.save();
    this.set({ skipped: version, error: null });
    return this.state;
  }
}
