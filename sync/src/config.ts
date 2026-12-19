import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SyncConfig {
  host: string;
  port: number;
  /** The database and the packages. */
  dataDir: string;
  /** Makes the made-up salts for unknown emails. Kept in the data folder unless SYNC_SECRET sets it. */
  secret: Buffer;
  /** The largest package one account may keep. */
  maxBytes: number;
  /** All packages together. Uploads stop when they would go over it. */
  maxTotalBytes: number;
  /** Accounts the server takes; sign-up closes at this number. */
  maxUsers: number;
  signup: boolean;
  /** Sessions end after this long without use. */
  sessionDays: number;
  /** The activity log keeps entries this long. */
  logDays: number;
  /** The commit that runs, for the health check after a deploy. */
  release: string | null;
}

const MiB = 1024 * 1024;

function number(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number.`);
  return value;
}

/** The key in SYNC_SECRET, or the one kept in the data folder, made on the first start. */
function loadSecret(env: NodeJS.ProcessEnv, dataDir: string): Buffer {
  if (env.SYNC_SECRET) {
    if (!/^[0-9a-f]{64}$/i.test(env.SYNC_SECRET)) throw new Error('SYNC_SECRET must be 64 hexadecimal characters.');
    return Buffer.from(env.SYNC_SECRET, 'hex');
  }
  const file = path.join(dataDir, 'server-secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}

/** The folder with the database and the packages. */
export function dataDirOf(env: NodeJS.ProcessEnv = process.env): string {
  const dataDir = path.resolve(env.SYNC_DATA_DIR ?? 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  return dataDir;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const dataDir = dataDirOf(env);
  return {
    host: env.SYNC_HOST ?? '127.0.0.1',
    port: number(env, 'SYNC_PORT', 4730),
    dataDir,
    secret: loadSecret(env, dataDir),
    maxBytes: number(env, 'SYNC_MAX_MB', 256) * MiB,
    maxTotalBytes: number(env, 'SYNC_MAX_TOTAL_MB', 20 * 1024) * MiB,
    maxUsers: number(env, 'SYNC_MAX_USERS', 200),
    signup: env.SYNC_SIGNUP !== 'closed',
    sessionDays: number(env, 'SYNC_SESSION_DAYS', 180),
    logDays: number(env, 'SYNC_LOG_DAYS', 90),
    release: env.SYNC_RELEASE || null,
  };
}
