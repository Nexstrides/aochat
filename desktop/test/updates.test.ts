import type { UpdateView } from '@aochat/shared';
import { describe, expect, it, vi } from 'vitest';
import { feedFile, isNewer, releaseNotes, UpdateFlow, updateProblem, type UpdateInfo, type Updater } from '../src/updates/flow';

const NOTES = `- Settings is now a page of its own.
- Fixed: the **tray** icon
  kept its badge.
`;

function setup(versions: { version: string; files?: Array<{ url: string }>; notes?: string }, opts: { current?: string; skipped?: string | null } = {}) {
  let info: UpdateInfo = { version: versions.version, files: versions.files ?? [{ url: 'AOChat-Setup.exe' }], releaseNotes: versions.notes ?? NOTES };
  let failCheck: Error | null = null;
  let failDownload: Error | null = null;
  let progress: (percent: number) => void = () => {};
  const updater: Updater & { installed: Array<[boolean, boolean]> } = {
    installed: [],
    checkForUpdates: vi.fn(async () => {
      if (failCheck) throw failCheck;
      // electron-updater itself says whether it is newer; the flow checks again.
      return { isUpdateAvailable: info.version !== (opts.current ?? '0.6.0'), updateInfo: info };
    }),
    downloadUpdate: vi.fn(async () => {
      progress(42.7);
      if (failDownload) throw failDownload;
      return [];
    }),
    quitAndInstall(isSilent, isForceRunAfter) {
      this.installed.push([isSilent, isForceRunAfter]);
    },
    onProgress: (l) => {
      progress = l;
    },
  };
  const store = { data: { skippedUpdate: opts.skipped ?? null }, save: vi.fn(() => true) };
  const views: UpdateView[] = [];
  const flow = new UpdateFlow({ updater, store, current: opts.current ?? '0.6.0', emit: (v) => views.push(v) });
  return {
    flow,
    updater,
    store,
    views,
    publish: (next: Partial<UpdateInfo>) => {
      info = { ...info, ...next };
    },
    failCheck: (err: Error | null) => {
      failCheck = err;
    },
    failDownload: (err: Error | null) => {
      failDownload = err;
    },
  };
}

describe('versions', () => {
  it('offers only a plain version above the running one', () => {
    expect(isNewer('0.7.0', '0.6.0')).toBe(true);
    expect(isNewer('0.6.1', '0.6.0')).toBe(true);
    expect(isNewer('1.0.0', '0.9.9')).toBe(true);
    expect(isNewer('0.10.0', '0.9.0')).toBe(true);
    expect(isNewer('0.6.0', '0.6.0')).toBe(false);
    expect(isNewer('0.5.0', '0.6.0')).toBe(false);
    expect(isNewer('0.7.0-beta.1', '0.6.0')).toBe(false);
    expect(isNewer('v0.7.0', '0.6.0')).toBe(false);
  });
});

describe('the files an update names', () => {
  it('accepts only a file in the downloads folder', () => {
    expect(feedFile('AOChat-Setup.exe')).toBe('AOChat-Setup.exe');
    expect(feedFile('https://nexstrides.org/downloads/AOChat-Setup.exe')).toBe('AOChat-Setup.exe');
    for (const url of [
      'https://example.com/AOChat-Setup.exe',
      'http://nexstrides.org/downloads/AOChat-Setup.exe',
      '../AOChat-Setup.exe',
      '/AOChat-Setup.exe',
      'sub/AOChat-Setup.exe',
      'AOChat-Setup.exe?x=1',
      '//example.com/downloads/AOChat-Setup.exe',
      'https://nexstrides.org.example.com/downloads/AOChat-Setup.exe',
      'https://nexstrides.org@example.com/downloads/AOChat-Setup.exe',
    ]) {
      expect(feedFile(url), url).toBeNull();
    }
  });
});

describe('release notes', () => {
  it('turns the changelog section into plain items', () => {
    expect(releaseNotes(NOTES)).toEqual(['Settings is now a page of its own.', 'Fixed: the tray icon kept its badge.']);
    expect(releaseNotes('A sentence.\n\nAnother one, with a [link](https://x).')).toEqual(['A sentence.', 'Another one, with a link.']);
    expect(releaseNotes([{ version: '0.7.0', note: '- One' }])).toEqual(['One']);
    expect(releaseNotes('- <img src=x onerror=alert(1)>Hi')).toEqual(['Hi']);
    expect(releaseNotes('- <scr<script>ipt>Hi</scr</b>ipt>')).toEqual(['Hi']);
    expect(releaseNotes('- 2 < 3, and done')).toEqual(['2']);
    expect(releaseNotes(null)).toEqual([]);
  });
});

describe('the update flow', () => {
  it('shows a newer version with its notes, and installs it on Update now', async () => {
    const t = setup({ version: '0.7.0' });
    const view = await t.flow.check(false);
    expect(view).toMatchObject({ supported: true, current: '0.6.0', checking: false, notice: true, error: null });
    expect(view.available).toEqual({ version: '0.7.0', notes: ['Settings is now a page of its own.', 'Fixed: the tray icon kept its badge.'] });
    expect(view.checkedAt).toBeTypeOf('number');

    const done = await t.flow.install();
    expect(t.views.some((v) => v.downloading === 42)).toBe(true);
    expect(done).toMatchObject({ downloading: null, installing: true, error: null });
    // Silent, and AOChat starts again afterwards.
    expect(t.updater.installed).toEqual([[true, true]]);
  });

  it('says nothing when this is the newest version, or the feed has an older one', async () => {
    const same = setup({ version: '0.6.0' });
    expect(await same.flow.check(false)).toMatchObject({ available: null, notice: false });
    // As if electron-updater had been told downgrades are fine.
    const older = setup({ version: '0.5.0' });
    older.updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.5.0', files: [{ url: 'AOChat-Setup.exe' }] } });
    expect(await older.flow.check(true)).toMatchObject({ available: null, notice: false });
    expect(await older.flow.install()).toMatchObject({ downloading: null, installing: false });
    expect(older.updater.downloadUpdate).not.toHaveBeenCalled();
  });

  it('puts the notice off with Later until AOChat starts again', async () => {
    const t = setup({ version: '0.7.0' });
    await t.flow.check(false);
    expect(t.flow.later()).toMatchObject({ notice: false, available: { version: '0.7.0' } });
    expect(await t.flow.check(false)).toMatchObject({ notice: false });
    expect(t.store.save).not.toHaveBeenCalled();
    t.publish({ version: '0.7.1' });
    expect(await t.flow.check(false)).toMatchObject({ notice: true, available: { version: '0.7.1' } });
  });

  it('remembers Skip this version, and shows the next one', async () => {
    const t = setup({ version: '0.7.0' });
    await t.flow.check(false);
    expect(t.flow.skip()).toMatchObject({ notice: false, skipped: '0.7.0' });
    expect(t.store.data.skippedUpdate).toBe('0.7.0');
    expect(t.store.save).toHaveBeenCalled();

    const restarted = setup({ version: '0.7.0' }, { skipped: '0.7.0' });
    // Still on offer in Settings, but no notice.
    expect(await restarted.flow.check(false)).toMatchObject({ notice: false, skipped: '0.7.0', available: { version: '0.7.0' } });
    restarted.publish({ version: '0.8.0' });
    expect(await restarted.flow.check(false)).toMatchObject({ notice: true, available: { version: '0.8.0' } });
  });

  it('does not download an update that names a file elsewhere', async () => {
    for (const files of [[{ url: 'https://example.com/AOChat-Setup.exe' }], [{ url: 'Other.exe' }], [], [{ url: 'AOChat-Setup.exe' }, { url: '../x.exe' }]]) {
      const t = setup({ version: '0.7.0', files });
      await t.flow.check(false);
      const view = await t.flow.install();
      expect(view.error).toMatch(/not where AOChat expects it/);
      expect(view.downloading).toBeNull();
      expect(t.updater.downloadUpdate).not.toHaveBeenCalled();
    }
  });

  it('keeps quiet about a failed check at start, and explains one asked for', async () => {
    const t = setup({ version: '0.7.0' });
    t.failCheck(Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), {}));
    expect(await t.flow.check(false)).toMatchObject({ checking: false, error: null, available: null });
    expect((await t.flow.check(true)).error).toMatch(/could not reach nexstrides.org/);
    t.failCheck(Object.assign(new Error('Cannot find channel "aochat.yml" update info: HttpError: 404'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }));
    expect((await t.flow.check(true)).error).toMatch(/no update information/);
  });

  it('installs nothing when the download does not match its checksum', async () => {
    const t = setup({ version: '0.7.0' });
    await t.flow.check(false);
    t.failDownload(new Error('sha512 checksum mismatch, expected abc, got def'));
    const view = await t.flow.install();
    expect(view).toMatchObject({ downloading: null, installing: false });
    expect(view.error).toMatch(/did not match its checksum/);
    expect(t.updater.installed).toEqual([]);
    // Update now works again afterwards.
    t.failDownload(null);
    expect(await t.flow.install()).toMatchObject({ installing: true, error: null });
  });

  it('does nothing where AOChat does not update itself', async () => {
    const flow = new UpdateFlow({ updater: null, store: { data: { skippedUpdate: null }, save: () => true }, current: '0.6.0', emit: () => {} });
    expect(await flow.check(true)).toMatchObject({ supported: false, checking: false, available: null, error: null });
    expect(await flow.install()).toMatchObject({ installing: false });
  });

  it('words problems without their details', () => {
    expect(updateProblem(new Error('net::ERR_NAME_NOT_RESOLVED'), 'check')).toMatch(/could not reach/);
    expect(updateProblem(new Error('net::ERR_BLOCKED_BY_CLIENT'), 'download')).toMatch(/somewhere other than nexstrides.org/);
    expect(updateProblem(new Error('something odd at C:\\Users\\ana'), 'download')).toBe('The update could not be downloaded. Please try again later.');
  });
});
