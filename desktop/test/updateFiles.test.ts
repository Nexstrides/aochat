import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../scripts/check-update-files.mjs');
const dirs: string[] = [];

/** A release folder as electron-builder leaves it, with the given changes. */
function release(change: { yml?: (info: Record<string, unknown>) => void; skip?: string[]; appUpdate?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-update-files-'));
  dirs.push(dir);
  const exe = crypto.randomBytes(4096);
  const sha512 = crypto.createHash('sha512').update(exe).digest('base64');
  const info: Record<string, unknown> = {
    version: '0.7.0',
    files: [{ url: 'AOChat-Setup.exe', sha512, size: exe.length }],
    path: 'AOChat-Setup.exe',
    sha512,
    releaseDate: '2026-12-24T05:00:00.000Z',
    releaseNotes: '- Updates from inside the app.\n',
  };
  change.yml?.(info);
  if (!change.skip?.includes('exe')) fs.writeFileSync(path.join(dir, 'AOChat-Setup.exe'), exe);
  if (!change.skip?.includes('blockmap')) fs.writeFileSync(path.join(dir, 'AOChat-Setup.exe.blockmap'), 'map');
  // JSON is YAML too, which keeps this test free of a YAML writer.
  fs.writeFileSync(path.join(dir, 'aochat.yml'), JSON.stringify(info));
  const appUpdate = path.join(dir, 'app-update.yml');
  fs.writeFileSync(appUpdate, change.appUpdate ?? 'provider: generic\nurl: https://nexstrides.org/downloads/\nchannel: aochat\nupdaterCacheDirName: aochat-updater\n');
  return { dir, appUpdate };
}

function check(dir: string, version = '0.7.0', appUpdate?: string) {
  const run = spawnSync(process.execPath, [SCRIPT, dir, version, ...(appUpdate ? [appUpdate] : [])], { encoding: 'utf8' });
  return { ok: run.status === 0, out: `${run.stdout}${run.stderr}` };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('the update files Publish releases', () => {
  it('passes files that describe the installer', () => {
    const { dir, appUpdate } = release();
    expect(check(dir, '0.7.0', appUpdate)).toEqual({ ok: true, out: 'The update files for 0.7.0 match AOChat-Setup.exe.\n' });
  });

  it('stops a release whose update file is wrong', () => {
    const cases: Array<[Parameters<typeof release>[0], RegExp]> = [
      [{ yml: (i) => (i.version = '0.6.0') }, /for version 0.6.0, not 0.7.0/],
      [{ yml: (i) => ((i.files as Array<Record<string, unknown>>)[0]!.url = 'AOChat-Setup-0.7.0.exe') }, /names AOChat-Setup-0.7.0.exe/],
      [{ yml: (i) => ((i.files as Array<Record<string, unknown>>)[0]!.sha512 = 'AAAA') }, /another SHA-512 than/],
      [{ yml: (i) => ((i.files as Array<Record<string, unknown>>)[0]!.size = 1) }, /has size 1/],
      [{ yml: (i) => (i.path = 'Other.exe') }, /path Other.exe/],
      [{ yml: (i) => delete i.releaseNotes }, /no release notes/],
      [{ yml: (i) => (i.files = []) }, /names 0 files/],
      [{ skip: ['blockmap'] }, /blockmap is missing/],
      [{ skip: ['exe'] }, /AOChat-Setup.exe is missing/],
    ];
    for (const [change, message] of cases) {
      const { dir } = release(change);
      const result = check(dir);
      expect(result.ok, message.source).toBe(false);
      expect(result.out).toMatch(message);
    }
  });

  it('checks that the packaged app looks at the downloads page', () => {
    const { dir, appUpdate } = release({ appUpdate: 'provider: generic\nurl: https://example.com/\nchannel: latest\n' });
    const result = check(dir, '0.7.0', appUpdate);
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/app-update.yml points to generic https:\/\/example.com\/ latest/);
  });
});
