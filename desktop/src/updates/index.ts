/**
 * Connects the update flow to electron-updater. The Windows app reads
 * https://nexstrides.org/downloads/aochat.yml, which Publish makes with each release and the
 * website copies from it. electron-updater checks the installer against the SHA-512 in that file
 * before it runs it; the installer then replaces the app and keeps everything in the user's folder.
 */
import { app, session } from 'electron';
import { NsisUpdater } from 'electron-updater';
import path from 'node:path';
import type { UpdateView } from '@aochat/shared';
import { CHECK_EVERY_MS, UPDATE_CHANNEL, UPDATE_FEED, UpdateFlow, type UpdateStore, type Updater } from './flow';

/** The first check waits until the window and the accounts have started. */
const FIRST_CHECK_MS = 20_000;
/** electron-updater makes its requests in a session of its own, by this name. */
const UPDATER_SESSION = 'electron-updater';

/**
 * Local builds update only when told where from, to try the flow against a test server:
 * AOCHAT_UPDATE_FEED, with AOCHAT_UPDATE_CONFIG naming the app-update.yml a packaged app has.
 */
function feedFor(): { feed: string; config?: string } | null {
  if (app.isPackaged) return process.platform === 'win32' ? { feed: UPDATE_FEED } : null;
  const feed = process.env.AOCHAT_UPDATE_FEED;
  const config = process.env.AOCHAT_UPDATE_CONFIG;
  return feed && config ? { feed: feed.endsWith('/') ? feed : `${feed}/`, config: path.resolve(config) } : null;
}

function makeUpdater(feed: string, config: string | undefined): Updater {
  const updater = new NsisUpdater({ provider: 'generic', url: feed, channel: UPDATE_CHANNEL });
  if (config) {
    updater.forceDevUpdateConfig = true;
    updater.updateConfigPath = config;
  }
  // Only when the person says so, and only forward. The channel came with the options, so it did not
  // turn downgrades on, but say so here too.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  // One file, downloaded whole: the file names carry no version, so a partial download could not
  // find the old version's block map.
  updater.disableDifferentialDownload = true;
  updater.disableWebInstaller = true;
  updater.logger = { info: () => {}, warn: (m: unknown) => console.warn(`Updates: ${String(m)}`), error: (m: unknown) => console.error(`Updates: ${String(m)}`) };
  const updaterSession = session.fromPartition(UPDATER_SESSION, { cache: false });
  // Its requests go to the downloads folder and nowhere else, redirects included.
  updaterSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(feed) });
  });
  // electron-updater adds a random id of this installation to each request, for staged rollouts,
  // which AOChat does not use. It stays on this computer.
  updaterSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders).filter(([name]) => name.toLowerCase() !== 'x-user-staging-id'));
    callback({ requestHeaders });
  });
  const listeners: Array<(percent: number) => void> = [];
  updater.on('download-progress', (progress) => {
    for (const l of listeners) l(progress.percent);
  });
  return {
    checkForUpdates: () => updater.checkForUpdates(),
    downloadUpdate: () => updater.downloadUpdate(),
    quitAndInstall: (isSilent, isForceRunAfter) => updater.quitAndInstall(isSilent, isForceRunAfter),
    onProgress: (listener) => listeners.push(listener),
  };
}

export class AppUpdates {
  private readonly flow: UpdateFlow;
  private timer: NodeJS.Timeout | null = null;

  constructor(store: UpdateStore, emit: (view: UpdateView) => void) {
    const source = feedFor();
    this.flow = new UpdateFlow({
      updater: source ? makeUpdater(source.feed, source.config) : null,
      store,
      current: app.getVersion(),
      emit,
      feed: source?.feed,
      log: (message) => console.warn(message),
    });
  }

  /** Looks at start, then every few hours. */
  start(): void {
    if (!this.flow.state.supported || this.timer) return;
    const run = () => void this.flow.check(false);
    this.timer = setTimeout(() => {
      run();
      this.timer = setInterval(run, CHECK_EVERY_MS);
      this.timer.unref();
    }, FIRST_CHECK_MS);
    this.timer.unref();
  }

  view = (): UpdateView => this.flow.state;
  check = (): Promise<UpdateView> => this.flow.check(true);
  install = (): Promise<UpdateView> => this.flow.install();
  later = (): UpdateView => this.flow.later();
  skip = (): UpdateView => this.flow.skip();
}
