import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiPlatform } from '@aochat/shared';

// Both src/config.ts (dev) and dist/index.js (build) sit two levels below the repo root.
// The desktop app bundles the server elsewhere and sets AOCHAT_ROOT to its own data folder.
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = process.env.AOCHAT_ROOT ? path.resolve(process.env.AOCHAT_ROOT) : path.resolve(here, '..', '..');

for (const file of ['.env', '.env.local']) {
  const p = path.join(ROOT_DIR, file);
  if (fs.existsSync(p)) process.loadEnvFile(p);
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function boolEnv(name: string, fallback = false): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

const dataDir = path.resolve(ROOT_DIR, process.env.AOCHAT_DATA_DIR ?? 'data');

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: intEnv('PORT', 4000),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir,
  dbFile: path.join(dataDir, 'aochat.db'),
  webDist: process.env.AOCHAT_WEB_DIST ? path.resolve(process.env.AOCHAT_WEB_DIST) : path.join(ROOT_DIR, 'web', 'dist'),
  /** Running inside the desktop app. */
  desktop: boolEnv('AOCHAT_DESKTOP'),
  secret: process.env.AOCHAT_SECRET ?? null,
  /** Sent along by the desktop app's own window, and known to nothing else. Turns on signing in with a PIN. */
  shellToken: process.env.AOCHAT_SHELL_TOKEN ?? null,
  /** Allowed browser origin for CORS in development (Vite dev server). */
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  demo: boolEnv('AOCHAT_DEMO'),
  /** Milliseconds between simulated incoming demo messages; 0 disables them. */
  demoIntervalMs: intEnv('AOCHAT_DEMO_INTERVAL', 45_000),
  /** Comma-separated list such as "telegram,slack"; unset enables every platform. */
  platforms: process.env.AOCHAT_PLATFORMS
    ? (process.env.AOCHAT_PLATFORMS.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean) as ApiPlatform[])
    : undefined,
  auth: {
    /** open: anyone can sign up; first-user: only the first account; closed: nobody. */
    signup: (['open', 'first-user', 'closed'].includes(process.env.AOCHAT_SIGNUP ?? '')
      ? process.env.AOCHAT_SIGNUP
      : 'open') as 'open' | 'first-user' | 'closed',
    sessionTtlMs: intEnv('AOCHAT_SESSION_DAYS', 30) * 24 * 60 * 60 * 1000,
    secureCookies: (process.env.AOCHAT_SECURE_COOKIES === undefined
      ? 'auto'
      : boolEnv('AOCHAT_SECURE_COOKIES')) as 'auto' | boolean,
    allowedOrigins: (process.env.AOCHAT_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  },
  logLevel: (process.env.LOG_LEVEL ?? 'info') as 'debug' | 'info' | 'warn' | 'error',
  telegram: {
    apiId: intEnv('TELEGRAM_API_ID', 0) || null,
    apiHash: process.env.TELEGRAM_API_HASH || null,
  },
};

export type Config = typeof config;
