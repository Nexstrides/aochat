import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountFolders, collect, install, keepBackupAside, rollback, signOutHere } from '../src/sync/files';

const A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
let root: string;
const write = (rel: string, content = rel) => {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const read = (rel: string) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const has = (rel: string) => fs.existsSync(path.join(root, ...rel.split('/')));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-files-'));
  write('workspace/aochat.db', 'old db');
  write('workspace/secret.protected');
  write('workspace/secret.key');
  write('workspace/cache/avatar.bin');
  write(`Partitions/web-${A}/Local Storage/leveldb/000003.log`, 'local storage');
  write(`Partitions/web-${A}/Local Storage/leveldb/LOCK`);
  write(`Partitions/web-${A}/IndexedDB/https_web.example.com_0.indexeddb.leveldb/CURRENT`);
  write(`Partitions/web-${A}/Cookies`);
  write(`Partitions/web-${A}/Cache/Cache_Data/index`);
  write(`Partitions/web-${A}/Service Worker/Database/x`);
  write(`Partitions/web-${B}/Local Storage/leveldb/000003.log`);
  write('Partitions/not-an-account/x');
  write('.env', 'AOCHAT_SECRET=mine');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('sync files', () => {
  it('pack the workspace and each account’s site data, but no keys, caches, cookies files or locks', () => {
    expect(accountFolders(root).sort()).toEqual([A, B].sort());
    expect(accountFolders(root, [B])).toEqual([A]);
    const paths = collect(root, [A]).map((e) => e.path).sort();
    expect(paths).toEqual([
      'env/.env',
      `partitions/web-${A}/IndexedDB/https_web.example.com_0.indexeddb.leveldb/CURRENT`,
      `partitions/web-${A}/Local Storage/leveldb/000003.log`,
      'workspace/aochat.db',
    ]);
  });

  it('put a restored package in place, and can put the old files back', () => {
    const staging = path.join(root, 'sync', 'staging');
    fs.mkdirSync(staging, { recursive: true });
    fs.mkdirSync(path.join(staging, 'workspace'));
    fs.writeFileSync(path.join(staging, 'workspace', 'aochat.db'), 'new db');
    fs.mkdirSync(path.join(staging, 'partitions', `web-${B}`, 'Local Storage'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'partitions', `web-${B}`, 'Local Storage', 'x'), 'restored');
    fs.mkdirSync(path.join(staging, 'env'));
    fs.writeFileSync(path.join(staging, 'env', '.env'), 'AOCHAT_SECRET=theirs');

    const backup = install(root, staging);
    expect(read('workspace/aochat.db')).toBe('new db');
    expect(read(`Partitions/web-${B}/Local Storage/x`)).toBe('restored');
    expect(has(`Partitions/web-${A}`)).toBe(false);
    expect(read('.env')).toBe('AOCHAT_SECRET=theirs');

    rollback(root, backup);
    expect(read('workspace/aochat.db')).toBe('old db');
    expect(read(`Partitions/web-${A}/Local Storage/leveldb/000003.log`)).toBe('local storage');
    expect(has(`Partitions/web-${B}/Local Storage/x`)).toBe(false);
    expect(read('.env')).toBe('AOCHAT_SECRET=mine');
    expect(has('sync/before-restore')).toBe(false);
  });

  it('keep the replaced workspace aside without its key, and drop the replaced sign-ins', () => {
    const staging = path.join(root, 'sync', 'staging');
    fs.mkdirSync(path.join(staging, 'workspace'), { recursive: true });
    const backup = install(root, staging);
    const kept = keepBackupAside(root, backup, '2026-12-19')!;
    expect(path.basename(kept)).toBe('workspace-before-restore-2026-12-19');
    expect(fs.readFileSync(path.join(kept, 'aochat.db'), 'utf8')).toBe('old db');
    expect(fs.existsSync(path.join(kept, 'secret.protected'))).toBe(false);
    expect(has('sync/before-restore')).toBe(false);
  });

  it('sign out the accounts that moved: their sign-ins and the workspace key are deleted', () => {
    const kept = signOutHere(root, '2026-12-19')!;
    expect(accountFolders(root)).toEqual([]);
    expect(has('workspace')).toBe(false);
    expect(fs.existsSync(path.join(kept, 'secret.protected'))).toBe(false);
    expect(fs.existsSync(path.join(kept, 'secret.key'))).toBe(false);
    expect(fs.readFileSync(path.join(kept, 'aochat.db'), 'utf8')).toBe('old db');
    write('workspace/aochat.db');
    expect(path.basename(signOutHere(root, '2026-12-19')!)).toBe('workspace-moved-2026-12-19-2');
  });
});
