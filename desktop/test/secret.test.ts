import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { workspaceSecret, type Protector } from '../src/secret';

/** Stands in for the operating system; each Windows account has its own. */
const protector = (owner: string, available = true): Protector => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from(`${owner}|${Buffer.from(text).toString('base64')}`),
  decryptString: (data) => {
    const [by, text] = data.toString().split('|');
    if (by !== owner) throw new Error('Not yours');
    return Buffer.from(text!, 'base64').toString();
  },
});

let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-secret-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const files = () => fs.readdirSync(dir).sort();

it('keeps the key of an earlier version and drops the plain copy once the protected one is proven', () => {
  fs.writeFileSync(path.join(dir, 'secret.key'), 'the old key\n');
  expect(workspaceSecret(dir, protector('ana'))).toBe('the old key');
  expect(files()).toEqual(['secret.key', 'secret.protected']);
  expect(fs.readFileSync(path.join(dir, 'secret.protected'), 'utf8')).not.toContain('the old key');
  expect(workspaceSecret(dir, protector('ana'))).toBe('the old key');
  expect(files()).toEqual(['secret.protected']);
  expect(workspaceSecret(dir, protector('ana'))).toBe('the old key');
});

it('makes a key on the first start', () => {
  const inside = path.join(dir, 'workspace');
  const key = workspaceSecret(inside, protector('ana'));
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(workspaceSecret(inside, protector('ana'))).toBe(key);
});

it('starts over with a new key when the protected one belongs to someone else', () => {
  const key = workspaceSecret(dir, protector('ana'));
  workspaceSecret(dir, protector('ana'));
  const other = workspaceSecret(dir, protector('ben'));
  expect(other).toMatch(/^[0-9a-f]{64}$/);
  expect(other).not.toBe(key);
});

it('leaves everything to the server when the system offers no protection', () => {
  expect(workspaceSecret(dir, protector('ana', false))).toBeUndefined();
  expect(files()).toEqual([]);
});
