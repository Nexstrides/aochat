/**
 * Which files of the app's data folder go into a sync package, and how a package's files take
 * their place. All of it runs at startup, before the AOChat server and the accounts' browser
 * sessions open those files.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProxySettings, SyncDevice } from '@aochat/shared';
import type { ArchiveEntry } from './archive';

/** What each account's browser folder keeps of its sign-in, besides cookies (they move through the browser engine). */
export const PARTITION_PARTS = ['Local Storage', 'IndexedDB', 'WebStorage', 'databases', 'File System'];
/** Lock files belong to the browser that made them. */
const SKIP_FILES = new Set(['LOCK']);
/** The workspace's key goes in the manifest instead, and its media cache can be fetched again. */
const WORKSPACE_SKIP = new Set(['secret.key', 'secret.protected', 'secret.protected.tmp', 'cache']);
const ACCOUNT_DIR = /^web-([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** A cookie as the browser engine gives it, enough to set it again. */
export interface StoredCookie {
  name: string;
  value: string;
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export interface SyncManifest {
  format: 1;
  createdAt: number;
  /** The app version that made it. */
  app: string;
  device: SyncDevice;
  accounts: string[];
  /** The key of the workspace's stored tokens; null when the user set their own in .env. */
  secret: string | null;
  cookies: Record<string, StoredCookie[]>;
  /** The AOChat window's own sign-in, so the workspace opens without signing in again. */
  workspaceCookies: StoredCookie[];
  proxies: Record<string, ProxySettings>;
  defaultProxy: ProxySettings | null;
  mediaAllowed: Record<string, string[]>;
}

export const syncDir = (userData: string) => path.join(userData, 'sync');

/** The accounts that have a browser folder, except those waiting to be erased. */
export function accountFolders(userData: string, erase: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(userData, 'Partitions'));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const id = ACCOUNT_DIR.exec(name)?.[1];
    return id && !erase.includes(id) && fs.statSync(path.join(userData, 'Partitions', name)).isDirectory() ? [id] : [];
  });
}

function walk(dir: string, rel: string, out: ArchiveEntry[], skipTop?: Set<string>): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (skipTop?.has(e.name) || SKIP_FILES.has(e.name) || e.name.endsWith('.tmp')) continue;
    const full = path.join(dir, e.name);
    // Links could point anywhere, so only real files and folders go in.
    if (e.isDirectory()) walk(full, `${rel}/${e.name}`, out);
    else if (e.isFile()) out.push({ path: `${rel}/${e.name}`, file: full });
  }
}

/** The files of a package: the workspace, each account's site data, and the user's own settings files. */
export function collect(userData: string, accountIds: string[]): ArchiveEntry[] {
  const out: ArchiveEntry[] = [];
  walk(path.join(userData, 'workspace'), 'workspace', out, WORKSPACE_SKIP);
  for (const id of accountIds) {
    for (const part of PARTITION_PARTS) walk(path.join(userData, 'Partitions', `web-${id}`, part), `partitions/web-${id}/${part}`, out);
  }
  for (const name of ['.env', '.env.local']) {
    const file = path.join(userData, name);
    if (fs.existsSync(file)) out.push({ path: `env/${name}`, file });
  }
  return out;
}

export function sizeOf(entries: ArchiveEntry[]): number {
  let total = 0;
  for (const e of entries) {
    try {
      total += e.data ? e.data.length : fs.statSync(e.file!).size;
    } catch {
      // Gone already; pack() leaves it out.
    }
  }
  return total;
}

/** Virus scanners can hold a file for a moment, so a rename is tried again. */
function move(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 5) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * attempt);
    }
  }
}

const exists = (p: string) => fs.existsSync(p);

/**
 * Puts a restored package's files in place. What was there goes into sync/before-restore, so
 * rollback() can bring it back if the rest of the restore fails.
 */
export function install(userData: string, staging: string): string {
  const backup = path.join(syncDir(userData), 'before-restore');
  fs.rmSync(backup, { recursive: true, force: true });
  fs.mkdirSync(backup, { recursive: true });
  if (exists(path.join(userData, 'workspace'))) move(path.join(userData, 'workspace'), path.join(backup, 'workspace'));
  for (const id of accountFolders(userData)) move(path.join(userData, 'Partitions', `web-${id}`), path.join(backup, 'Partitions', `web-${id}`));
  for (const name of ['.env', '.env.local']) {
    if (exists(path.join(staging, 'env', name)) && exists(path.join(userData, name))) move(path.join(userData, name), path.join(backup, name));
  }

  if (exists(path.join(staging, 'workspace'))) move(path.join(staging, 'workspace'), path.join(userData, 'workspace'));
  else fs.mkdirSync(path.join(userData, 'workspace'), { recursive: true });
  let restored: string[] = [];
  try {
    restored = fs.readdirSync(path.join(staging, 'partitions')).filter((n) => ACCOUNT_DIR.test(n));
  } catch {
    // A package without accounts that use web pages.
  }
  for (const name of restored) move(path.join(staging, 'partitions', name), path.join(userData, 'Partitions', name));
  for (const name of ['.env', '.env.local']) {
    if (exists(path.join(staging, 'env', name))) move(path.join(staging, 'env', name), path.join(userData, name));
  }
  return backup;
}

/** Undoes install(): the restored files go away and what was there before comes back. */
export function rollback(userData: string, backup: string): void {
  fs.rmSync(path.join(userData, 'workspace'), { recursive: true, force: true });
  for (const id of accountFolders(userData)) fs.rmSync(path.join(userData, 'Partitions', `web-${id}`), { recursive: true, force: true });
  if (exists(path.join(backup, 'workspace'))) move(path.join(backup, 'workspace'), path.join(userData, 'workspace'));
  for (const id of accountFolders(backup)) move(path.join(backup, 'Partitions', `web-${id}`), path.join(userData, 'Partitions', `web-${id}`));
  for (const name of ['.env', '.env.local']) {
    if (exists(path.join(backup, name))) {
      fs.rmSync(path.join(userData, name), { force: true });
      move(path.join(backup, name), path.join(userData, name));
    }
  }
  fs.rmSync(backup, { recursive: true, force: true });
}

/** After a restore that worked: the old sign-ins go, the old workspace stays aside for a while, without its key. */
export function keepBackupAside(userData: string, backup: string, date: string): string | null {
  let kept: string | null = null;
  const ws = path.join(backup, 'workspace');
  if (exists(ws)) {
    for (const name of ['secret.key', 'secret.protected']) fs.rmSync(path.join(ws, name), { force: true });
    kept = freeName(path.join(userData, `workspace-before-restore-${date}`));
    move(ws, kept);
  }
  fs.rmSync(backup, { recursive: true, force: true });
  return kept;
}

function freeName(base: string): string {
  let name = base;
  for (let i = 2; exists(name); i++) name = `${base}-${i}`;
  return name;
}

/**
 * The accounts moved to another computer: their sign-ins are deleted here, and the workspace's key
 * with them, so nothing on this computer can use them. The rest of the workspace is kept aside.
 */
export function signOutHere(userData: string, date: string): string | null {
  for (const id of accountFolders(userData)) fs.rmSync(path.join(userData, 'Partitions', `web-${id}`), { recursive: true, force: true });
  const ws = path.join(userData, 'workspace');
  if (!exists(ws)) return null;
  for (const name of ['secret.key', 'secret.protected', 'secret.protected.tmp']) fs.rmSync(path.join(ws, name), { force: true });
  const kept = freeName(path.join(userData, `workspace-moved-${date}`));
  move(ws, kept);
  return kept;
}
