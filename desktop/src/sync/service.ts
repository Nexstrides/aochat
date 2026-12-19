/**
 * Account sync in the main process: signing in to the sync server, and moving the accounts.
 *
 * Packing and unpacking happen at startup (maintenance()), before the AOChat server and the
 * accounts' browser sessions open their files, so Upload and Restore restart the app. A computer
 * whose accounts were restored elsewhere notices it (check()) and signs them out at its next start.
 * The sync password is never stored: only the session token and the package key, both encrypted
 * by the operating system.
 */
import { app, BrowserWindow, safeStorage, session, type Session } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { SYNC_DEFAULT_SERVER, SYNC_KDF, SYNC_SALT_BYTES, syncPasswordProblem, type SyncDevice, type SyncProgress, type SyncResult, type SyncStatus, type SyncView } from '@aochat/shared';
import type { AccountProxies } from '../proxies';
import { workspaceSecret } from '../secret';
import type { DesktopState, SyncPending } from '../state';
import { pack, unpack } from './archive';
import { serverAddress, SyncClient, SyncError } from './client';
import * as keys from './crypto';
import { accountFolders, collect, install, keepBackupAside, rollback, signOutHere, syncDir, type StoredCookie, type SyncManifest } from './files';

/** How often a computer asks whether its accounts moved, while it runs. */
const CHECK_EVERY_MS = 30 * 60_000;
/** The most a package may unpack to. */
const MAX_UNPACKED = 8 * 1024 ** 3;
/** The AOChat window's sign-in cookie, on the app's own server. */
const WORKSPACE_COOKIE = 'aochat_session';
const NOT_AVAILABLE = 'Sync needs the system’s key store to keep its keys safe, and it is not available on this computer.';
const partition = (id: string) => `persist:web-${id}`;
const today = () => new Date().toISOString().slice(0, 10);
const b64 = (b: Buffer) => b.toString('base64');
const text = (v: unknown, max = 1024) => (typeof v === 'string' ? v.slice(0, max) : '');
const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;

function deviceName(): string {
  return os.hostname().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || 'This computer';
}

/** Mirrors the AOChat server's choice: a secret set in .env wins over the workspace's own key. */
function ownSecret(userData: string): boolean {
  if (process.env.AOCHAT_SECRET) return true;
  return ['.env', '.env.local'].some((name) => {
    const file = path.join(userData, name);
    return fs.existsSync(file) && /^\s*(export\s+)?AOCHAT_SECRET\s*=/m.test(fs.readFileSync(file, 'utf8'));
  });
}

/** Writes a restored workspace key the way secret.ts keeps it: encrypted for this Windows account. */
function writeSecret(dir: string, secret: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, 'secret.key'), { force: true });
  fs.writeFileSync(path.join(dir, 'secret.protected.tmp'), safeStorage.encryptString(secret));
  fs.renameSync(path.join(dir, 'secret.protected.tmp'), path.join(dir, 'secret.protected'));
}

async function exportCookies(ses: Session, keep: (c: Electron.Cookie) => boolean = () => true): Promise<StoredCookie[]> {
  const all = await ses.cookies.get({});
  // Session cookies end with the browser anyway.
  return all
    .filter((c) => !c.session && keep(c))
    .map((c) => ({ name: c.name, value: c.value, domain: c.domain, hostOnly: c.hostOnly, path: c.path, secure: c.secure, httpOnly: c.httpOnly, expirationDate: c.expirationDate, sameSite: c.sameSite }));
}

/** Sets cookies through the browser engine, which encrypts them for this computer. Returns how many it refused. */
async function importCookies(ses: Session, cookies: StoredCookie[]): Promise<number> {
  const now = Date.now() / 1000;
  let refused = 0;
  for (const c of cookies) {
    if (typeof c?.name !== 'string' || typeof c.value !== 'string' || (c.expirationDate !== undefined && c.expirationDate <= now)) continue;
    const host = (c.domain ?? '').replace(/^\./, '');
    try {
      await ses.cookies.set({
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`,
        name: c.name,
        value: c.value,
        domain: c.hostOnly ? undefined : c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        expirationDate: c.expirationDate,
        sameSite: c.sameSite,
      });
    } catch {
      refused++;
    }
  }
  await ses.cookies.flushStore();
  return refused;
}

/** A small window that says what the app does while it packs or unpacks before it opens. */
function splash(message: string): () => void {
  const w = new BrowserWindow({
    width: 440,
    height: 140,
    frame: false,
    resizable: false,
    center: true,
    title: 'AOChat',
    backgroundColor: '#0b1020',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;height:100vh;font:15px system-ui,'Segoe UI',sans-serif;color:#e5e7eb;background:#0b1020">${message.replace(/[<&]/g, '')}</body>`;
  void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  return () => {
    if (!w.isDestroyed()) w.destroy();
  };
}

export interface AccountSyncOptions {
  store: DesktopState;
  proxies: AccountProxies;
  userData: string;
  emit: (view: SyncView) => void;
  /** Restarts the app. */
  relaunch: () => void;
}

export class AccountSync {
  private client: SyncClient;
  private remote: SyncView['remote'] = null;
  private progress: SyncProgress | null = null;
  private problem: string | null = null;
  /** Why the last check did not reach the server, until one does. */
  private offline: string | null = null;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  private closeSplash: (() => void) | null = null;
  private uploadAfterStart = false;
  /** What the app says once its window is open, after a move or a restore at this start. */
  notice: { title: string; detail: string } | null = null;

  constructor(private readonly opts: AccountSyncOptions) {
    if (!this.data.deviceId) {
      this.data.deviceId = crypto.randomUUID();
      opts.store.save();
    }
    this.client = new SyncClient(this.server, this.token());
  }

  private get data() {
    return this.opts.store.data;
  }
  private save(): void {
    this.opts.store.save();
  }
  get server(): string {
    return this.data.syncServer ?? SYNC_DEFAULT_SERVER;
  }
  get device(): SyncDevice {
    return { id: this.data.deviceId!, name: deviceName(), platform: process.platform };
  }
  private get dir(): string {
    return syncDir(this.opts.userData);
  }

  private seal(value: string): string {
    return b64(safeStorage.encryptString(value));
  }
  private open(sealed: string | undefined): string | null {
    if (!sealed) return null;
    try {
      return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
    } catch {
      return null;
    }
  }
  private token(): string | null {
    return this.open(this.data.sync?.token);
  }
  private dataKey(): Buffer | null {
    const key = this.open(this.data.sync?.key);
    const buf = key ? Buffer.from(key, 'base64') : null;
    return buf?.length === 32 ? buf : null;
  }

  view(): SyncView {
    const ob = this.data.syncOutbox;
    return {
      available: safeStorage.isEncryptionAvailable(),
      server: this.server,
      defaultServer: SYNC_DEFAULT_SERVER,
      device: this.device,
      account: this.data.sync ? { email: this.data.sync.email } : null,
      remote: this.remote,
      holding: this.data.syncHolding,
      outbox: ob && fs.existsSync(path.join(this.dir, 'outbox.aocsync')) ? { size: ob.size, at: ob.at } : null,
      movedTo: this.data.syncMovedTo,
      restored: this.data.syncRestored,
      progress: this.progress,
      problem: this.problem ?? this.offline,
    };
  }

  private changed(): void {
    this.opts.emit(this.view());
  }

  private setProgress(step: SyncProgress['step'], done: number, total: number): void {
    const last = this.progress;
    this.progress = { step, done, total };
    // A few updates a second are plenty.
    if (!last || last.step !== step || done === total || done - last.done > Math.max(total / 200, 256 * 1024)) this.changed();
  }

  /** Runs one sync action at a time, and turns what went wrong into words for the user. */
  private async run(fn: () => Promise<SyncResult | void>): Promise<SyncResult> {
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: NOT_AVAILABLE };
    if (this.busy) return { ok: false, error: 'Sync is busy with something else. Please wait a moment.' };
    this.busy = true;
    try {
      return (await fn()) ?? { ok: true };
    } catch (err) {
      if (err instanceof SyncError) {
        if (err.code === 'unauthorized') this.ended();
        return { ok: false, error: err.message };
      }
      console.error('Sync failed', err);
      return { ok: false, error: `That did not work: ${(err as Error).message}` };
    } finally {
      this.busy = false;
      this.progress = null;
      this.changed();
    }
  }

  private needAccount(): NonNullable<typeof this.data.sync> {
    const sync = this.data.sync;
    if (!sync || !this.token()) throw new SyncError('unauthorized', 'Sign in to sync first.');
    return sync;
  }

  private need<T>(value: T | null, message: string): T {
    if (value === null) throw new SyncError('bad-request', message);
    return value;
  }

  /** The server signed this computer out, or the password was changed elsewhere. */
  private ended(): void {
    if (this.data.sync) {
      this.data.sync = null;
      this.save();
    }
    this.client.setToken(null);
    this.remote = null;
    this.problem = 'You were signed out of sync. Sign in again to keep your accounts in sync.';
  }

  private signedIn(email: string, token: string, dataKey: Buffer): void {
    this.data.sync = { email, token: this.seal(token), key: this.seal(b64(dataKey)), lastUpload: null };
    this.data.syncMovedTo = null;
    this.save();
    this.client.setToken(token);
    this.problem = null;
  }

  // ---- Signing in ------------------------------------------------------------------

  setServer(address: unknown): Promise<SyncResult> {
    return this.run(async () => {
      if (this.data.sync) throw new SyncError('bad-request', 'Sign out of sync before you change its server.');
      const raw = text(address, 300).trim();
      const server = raw ? serverAddress(raw) : SYNC_DEFAULT_SERVER;
      if (!server) throw new SyncError('bad-request', 'Enter the address of a sync server, starting with https://');
      this.data.syncServer = server === SYNC_DEFAULT_SERVER ? null : server;
      this.save();
      this.client = new SyncClient(this.server);
      this.remote = null;
    });
  }

  signUp(emailInput: unknown, passwordInput: unknown): Promise<SyncResult> {
    return this.run(async () => {
      const email = text(emailInput, 254).trim().toLowerCase();
      const password = text(passwordInput);
      if (!validEmail(email)) throw new SyncError('bad-request', 'Enter a valid email address.');
      const problem = syncPasswordProblem(password);
      if (problem) throw new SyncError('bad-request', problem);
      const salt = crypto.randomBytes(SYNC_SALT_BYTES);
      const pw = await keys.passwordKeys(password, salt, SYNC_KDF);
      const dataKey = keys.newDataKey();
      const recoveryCode = keys.newRecoveryCode();
      const rk = keys.recoveryKeys(keys.readRecoveryCode(recoveryCode)!, email);
      const res = await this.client.signup({
        email,
        salt: b64(salt),
        kdf: SYNC_KDF,
        authKey: b64(pw.authKey),
        wrappedKey: keys.wrapKey(pw.kek, dataKey),
        recovery: { authKey: b64(rk.authKey), wrappedKey: keys.wrapKey(rk.kek, dataKey) },
        device: this.device,
      });
      this.signedIn(email, res.token, dataKey);
      await this.check(true);
      return { ok: true, recoveryCode };
    });
  }

  /** The keys for a password, with the salt and settings the server has for the email. */
  private async keysFor(email: string, password: string): Promise<keys.DerivedKeys> {
    const pre = await this.client.prelogin(email);
    if (!keys.kdfAllowed(pre.kdf)) throw new SyncError('bad-request', 'The sync server asked for key settings this app does not use.');
    return keys.passwordKeys(password, Buffer.from(pre.salt, 'base64'), pre.kdf);
  }

  signIn(emailInput: unknown, passwordInput: unknown): Promise<SyncResult> {
    return this.run(async () => {
      const email = text(emailInput, 254).trim().toLowerCase();
      if (!validEmail(email)) throw new SyncError('bad-request', 'Enter a valid email address.');
      const pw = await this.keysFor(email, text(passwordInput));
      const res = await this.client.login({ email, authKey: b64(pw.authKey), device: this.device });
      const dataKey = keys.unwrapKey(pw.kek, res.wrappedKey);
      if (!dataKey) {
        this.client.setToken(res.token);
        await this.client.logout().catch(() => undefined);
        this.client.setToken(null);
        throw new SyncError('bad-request', 'The sync server sent a key this password does not open.');
      }
      this.signedIn(email, res.token, dataKey);
      await this.check(true);
    });
  }

  recover(emailInput: unknown, codeInput: unknown, passwordInput: unknown): Promise<SyncResult> {
    return this.run(async () => {
      const email = text(emailInput, 254).trim().toLowerCase();
      const password = text(passwordInput);
      if (!validEmail(email)) throw new SyncError('bad-request', 'Enter a valid email address.');
      const code = this.need(keys.readRecoveryCode(text(codeInput, 100)), 'That is not a recovery code. It has 32 letters and digits, in groups of four.');
      const problem = syncPasswordProblem(password);
      if (problem) throw new SyncError('bad-request', problem);
      const rk = keys.recoveryKeys(code, email);
      const res = await this.client.recover({ email, authKey: b64(rk.authKey), device: this.device });
      const dataKey = this.need(keys.unwrapKey(rk.kek, res.wrappedKey), 'The sync server sent a key this recovery code does not open.');
      this.client.setToken(res.token);
      const salt = crypto.randomBytes(SYNC_SALT_BYTES);
      const pw = await keys.passwordKeys(password, salt, SYNC_KDF);
      await this.client.password({ salt: b64(salt), kdf: SYNC_KDF, authKey: b64(pw.authKey), wrappedKey: keys.wrapKey(pw.kek, dataKey) });
      this.signedIn(email, res.token, dataKey);
      await this.check(true);
    });
  }

  changePassword(currentInput: unknown, nextInput: unknown): Promise<SyncResult> {
    return this.run(async () => {
      const sync = this.needAccount();
      const dataKey = this.need(this.dataKey(), 'Sign in to sync again first.');
      const next = text(nextInput);
      const problem = syncPasswordProblem(next);
      if (problem) throw new SyncError('bad-request', problem);
      const current = await this.keysFor(sync.email, text(currentInput));
      const salt = crypto.randomBytes(SYNC_SALT_BYTES);
      const pw = await keys.passwordKeys(next, salt, SYNC_KDF);
      await this.client.password({ currentAuthKey: b64(current.authKey), salt: b64(salt), kdf: SYNC_KDF, authKey: b64(pw.authKey), wrappedKey: keys.wrapKey(pw.kek, dataKey) });
    });
  }

  signOut(): Promise<SyncResult> {
    return this.run(async () => {
      if (this.token()) await this.client.logout().catch(() => undefined);
      this.data.sync = null;
      this.save();
      this.client.setToken(null);
      this.remote = null;
      this.problem = null;
    });
  }

  deleteData(passwordInput: unknown): Promise<SyncResult> {
    return this.run(async () => {
      const sync = this.needAccount();
      const pw = await this.keysFor(sync.email, text(passwordInput));
      await this.client.deleteAccount(b64(pw.authKey));
      this.data.sync = null;
      this.data.syncHolding = null;
      this.data.syncOutbox = null;
      fs.rmSync(path.join(this.dir, 'outbox.aocsync'), { force: true });
      this.save();
      this.client.setToken(null);
      this.remote = null;
      this.problem = null;
    });
  }

  dismiss(): SyncView {
    this.data.syncMovedTo = null;
    this.data.syncRestored = null;
    this.save();
    return this.view();
  }

  refresh(): Promise<SyncView> {
    return this.check(true).then(() => this.view());
  }

  // ---- Moving the accounts -----------------------------------------------------------

  upload(): Promise<SyncResult> {
    return this.run(async () => {
      this.needAccount();
      this.need(this.dataKey(), 'Sign in to sync again first.');
      await this.check(false);
      const active = this.remote?.active;
      if (active && active.id !== this.device.id) {
        throw new SyncError('moved', `Your accounts are on ${active.name} now. Restore them on this computer before you upload from it.`);
      }
      this.data.syncPending = { type: 'upload' };
      this.save();
      setTimeout(() => this.opts.relaunch(), 300);
    });
  }

  retryUpload(): Promise<SyncResult> {
    return this.run(() => this.uploadOutbox());
  }

  private async uploadOutbox(): Promise<void> {
    const sync = this.needAccount();
    const ob = this.data.syncOutbox;
    const file = path.join(this.dir, 'outbox.aocsync');
    if (!ob || !fs.existsSync(file)) throw new SyncError('not-found', 'Nothing is packed. Choose Upload again.');
    if (this.remote && ob.size > this.remote.maxBytes) {
      throw new SyncError('too-large', `Your accounts take ${Math.ceil(ob.size / 1024 / 1024)} MB packed, more than this sync server takes (${Math.floor(this.remote.maxBytes / 1024 / 1024)} MB).`);
    }
    this.setProgress('uploading', 0, ob.size);
    try {
      const info = await this.client.upload(file, ob.size, ob.sha256, (done, total) => this.setProgress('uploading', done, total));
      sync.lastUpload = info;
      this.data.syncHolding = info.sha256;
      this.data.syncOutbox = null;
      this.save();
      fs.rmSync(file, { force: true });
      this.problem = null;
    } catch (err) {
      if (err instanceof SyncError && err.code === 'moved') await this.check(true);
      throw err;
    }
    await this.check(true);
  }

  restore(): Promise<SyncResult> {
    return this.run(async () => {
      this.needAccount();
      const dataKey = this.need(this.dataKey(), 'Sign in to sync again first.');
      const status = await this.client.status();
      this.setRemote(status);
      const pkg = status.package;
      if (!pkg) throw new SyncError('not-found', 'Nothing has been uploaded to this sync account yet.');
      if (status.active?.id === this.device.id && this.data.syncHolding === pkg.sha256) throw new SyncError('bad-request', 'This computer already has these accounts.');
      fs.mkdirSync(this.dir, { recursive: true });
      const inbox = path.join(this.dir, 'inbox.aocsync');
      const staging = path.join(this.dir, 'staging');
      fs.rmSync(inbox, { force: true });
      fs.rmSync(staging, { recursive: true, force: true });
      try {
        this.setProgress('downloading', 0, pkg.size);
        await this.client.download(inbox, pkg, (done, total) => this.setProgress('downloading', done, total));
        this.setProgress('unpacking', 0, pkg.size);
        let read = 0;
        await pipeline(
          fs.createReadStream(inbox),
          async function* (source: AsyncIterable<Buffer>) {
            for await (const chunk of source) {
              read += chunk.length;
              yield chunk;
            }
          },
          keys.decryptStream(dataKey),
          createGunzip(),
          async (source: AsyncIterable<Buffer>) => {
            await unpack(source, staging, MAX_UNPACKED, () => this.setProgress('unpacking', read, pkg.size));
          },
        );
        readManifest(staging);
        const at = Date.now();
        await this.client.claim({ at, sha256: pkg.sha256, proof: keys.claimProof(dataKey, this.device.id, at, pkg.sha256) });
      } catch (err) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw err instanceof keys.PackageUnreadable ? new SyncError('bad-request', err.message) : err;
      } finally {
        fs.rmSync(inbox, { force: true });
      }
      this.data.syncPending = { type: 'restore', from: pkg.device.name, at: Date.now(), sha256: pkg.sha256 };
      this.save();
      setTimeout(() => this.opts.relaunch(), 300);
    });
  }

  private setRemote(status: SyncStatus): void {
    this.remote = { package: status.package, active: status.active, maxBytes: status.maxBytes, checkedAt: Date.now() };
  }

  /**
   * Asks the server for the state. When the package this computer holds was restored on another
   * computer, with a proof only the user's computers can make, the app restarts to sign out here.
   */
  private async check(quietly: boolean): Promise<void> {
    if (!this.data.sync || !this.token()) return;
    let status: SyncStatus;
    try {
      status = await this.client.status();
    } catch (err) {
      if (err instanceof SyncError && err.code === 'unauthorized') this.ended();
      else if (err instanceof SyncError && err.code === 'disabled') this.problem = err.message;
      else if (err instanceof SyncError && err.code === 'unavailable') this.offline = err.message;
      if (!quietly) throw err;
      this.changed();
      return;
    }
    this.offline = null;
    this.setRemote(status);
    const claim = status.claim;
    const dataKey = this.dataKey();
    const holding = this.data.syncHolding;
    if (claim && dataKey && holding && claim.device.id !== this.device.id && claim.sha256 === holding && keys.claimValid(dataKey, claim)) {
      this.data.syncPending = { type: 'moved', to: claim.device.name, at: claim.at };
      this.save();
      this.opts.relaunch();
      return;
    }
    this.changed();
  }

  // ---- At startup --------------------------------------------------------------------

  /** Does what an upload, a restore or a move left for this start. Runs before anything opens the files. */
  async maintenance(): Promise<void> {
    const pending = this.data.syncPending;
    if (!pending) return;
    const message = { upload: 'Packing your accounts…', restore: 'Restoring your accounts…', moved: 'Signing out the accounts that moved…' }[pending.type];
    this.closeSplash = splash(message);
    let done = false;
    try {
      if (pending.type === 'upload') {
        await this.pack();
        this.uploadAfterStart = true;
      } else if (pending.type === 'restore') {
        await this.installRestore(pending);
        this.notice = {
          title: `Your accounts are here now`,
          detail: `They were restored from ${pending.from}. AOChat signs them out there the next time it runs on that computer and can reach the sync server. Some apps may ask you to confirm the new computer.`,
        };
      } else {
        await this.signOutMoved(pending);
        this.notice = {
          title: `Your accounts moved to ${pending.to}`,
          detail: 'They were restored on that computer, so AOChat signed them out here. To move them back, restore them on this computer in Settings → Sync.',
        };
      }
      done = true;
    } catch (err) {
      console.error('Sync could not finish at startup', err);
      const why = (err as Error).message;
      this.problem =
        pending.type === 'upload'
          ? `Packing your accounts did not work: ${why}`
          : pending.type === 'restore'
            ? `Restoring your accounts did not work, so this computer kept what it had: ${why}. They are still on the sync server: choose Restore on this computer in Settings → Sync to try again.`
            : `Signing out the accounts that moved did not finish: ${why}. AOChat tries again at its next start.`;
      this.notice = { title: 'Sync did not finish', detail: this.problem };
    } finally {
      // A move is signed out at every start until it worked.
      if (done || pending.type !== 'moved') {
        this.data.syncPending = null;
        this.save();
      }
    }
  }

  /** Closes the startup window, once the main window exists (the app ends when its last window closes). */
  started(): void {
    this.closeSplash?.();
    this.closeSplash = null;
    if (this.uploadAfterStart) {
      this.uploadAfterStart = false;
      void this.run(() => this.uploadOutbox()).then((r) => {
        if (!r.ok) this.problem = `The upload did not work: ${r.error}`;
        this.changed();
      });
    } else {
      void this.check(true);
    }
    this.timer = setInterval(() => void this.check(true), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  private async pack(): Promise<void> {
    const dataKey = this.dataKey();
    if (!this.data.sync || !dataKey) throw new Error('This computer is not signed in to sync any more.');
    const { userData } = this.opts;
    fs.mkdirSync(this.dir, { recursive: true });
    const part = path.join(this.dir, 'outbox.part');
    const file = path.join(this.dir, 'outbox.aocsync');
    fs.rmSync(part, { force: true });
    fs.rmSync(file, { force: true });
    const accounts = accountFolders(userData, this.data.erase);
    const entries = collect(userData, accounts);
    const secret = ownSecret(userData) ? null : (workspaceSecret(path.join(userData, 'workspace'), safeStorage) ?? null);
    const { data, device, opts } = this;
    async function* everything() {
      yield* entries;
      // Cookies come last: reading them opens the account's browser folder, whose files are packed by now.
      const cookies: Record<string, StoredCookie[]> = {};
      for (const id of accounts) cookies[id] = await exportCookies(session.fromPartition(partition(id)));
      const workspaceCookies = await exportCookies(session.defaultSession, (c) => c.name === WORKSPACE_COOKIE && (c.domain === '127.0.0.1' || c.domain === 'localhost'));
      const { proxies, defaultProxy } = opts.proxies.exportAll();
      const manifest: SyncManifest = { format: 1, createdAt: Date.now(), app: app.getVersion(), device, accounts, secret, cookies, workspaceCookies, proxies, defaultProxy, mediaAllowed: data.mediaAllowed };
      yield { path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) };
    }
    const hash = crypto.createHash('sha256');
    let size = 0;
    await pipeline(
      Readable.from(pack(everything())),
      createGzip({ level: 6 }),
      keys.encryptStream(dataKey),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          size += chunk.length;
          yield chunk;
        }
      },
      fs.createWriteStream(part, { mode: 0o600 }),
    );
    fs.renameSync(part, file);
    this.data.syncOutbox = { size, sha256: hash.digest('hex'), at: Date.now() };
    this.save();
  }

  private async installRestore(pending: Extract<SyncPending, { type: 'restore' }>): Promise<void> {
    const { userData } = this.opts;
    const staging = path.join(this.dir, 'staging');
    const manifest = readManifest(staging);
    const before = { proxies: this.data.proxies, defaultProxy: this.data.defaultProxy, mediaAllowed: this.data.mediaAllowed, erase: this.data.erase };
    const backup = install(userData, staging);
    try {
      if (manifest.secret) writeSecret(path.join(userData, 'workspace'), manifest.secret);
      this.opts.proxies.importAll({ proxies: manifest.proxies, defaultProxy: manifest.defaultProxy });
      this.data.mediaAllowed = manifest.mediaAllowed ?? {};
      this.data.erase = [];
      for (const id of manifest.accounts) await importCookies(session.fromPartition(partition(id)), manifest.cookies?.[id] ?? []);
      await importCookies(session.defaultSession, manifest.workspaceCookies ?? []);
    } catch (err) {
      rollback(userData, backup);
      Object.assign(this.data, before);
      this.save();
      throw err;
    }
    keepBackupAside(userData, backup, today());
    this.data.syncHolding = pending.sha256;
    this.data.syncRestored = { from: pending.from, at: pending.at };
    this.data.syncMovedTo = null;
    this.data.syncOutbox = null;
    this.save();
    fs.rmSync(staging, { recursive: true, force: true });
  }

  private async signOutMoved(pending: Extract<SyncPending, { type: 'moved' }>): Promise<void> {
    signOutHere(this.opts.userData, today());
    this.data.proxies = {};
    this.data.defaultProxy = null;
    this.data.mediaAllowed = {};
    this.data.erase = [];
    // The AOChat window's own sign-in belonged to the workspace that moved.
    await session.defaultSession.clearStorageData({ storages: ['cookies'] });
    this.data.syncHolding = null;
    this.data.syncOutbox = null;
    if (this.data.sync) this.data.sync.lastUpload = null;
    fs.rmSync(path.join(this.dir, 'outbox.aocsync'), { force: true });
    this.data.syncMovedTo = { name: pending.to, at: pending.at };
    this.data.syncRestored = null;
    this.save();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

/** The package's manifest, checked enough that a restore can rely on it. */
export function readManifest(staging: string): SyncManifest {
  let manifest: SyncManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8')) as SyncManifest;
  } catch {
    throw new Error('The package has no list of its contents. It may be from a newer version of AOChat.');
  }
  if (manifest?.format !== 1) throw new Error('The package is from a newer version of AOChat. Update AOChat on this computer, then restore again.');
  if (!Array.isArray(manifest.accounts) || manifest.accounts.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) throw new Error('The package is damaged.');
  return manifest;
}
