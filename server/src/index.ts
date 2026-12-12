import http from 'node:http';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '@aochat/shared';
import { Auth, AuthStore, PinStore } from './auth/index.js';
import { config } from './config.js';
import { createDriverRegistry } from './connectors/index.js';
import { SecretBox } from './crypto.js';
import { openDatabase } from './db/index.js';
import { Store } from './db/store.js';
import { createApp } from './http/app.js';
import { logger } from './logger.js';
import { createRealtime, type Realtime } from './realtime/socket.js';
import { AccountManager } from './services/accountManager.js';

/** Message channel to the desktop app, present only when it started this server. */
interface ParentPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
}
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;

async function main(): Promise<void> {
  const box = SecretBox.fromConfig(config.secret, config.dataDir);
  const db = openDatabase(config.dbFile);
  // The desktop app may always show system notifications, so they are on by default there.
  const defaults = config.desktop
    ? { ...DEFAULT_SETTINGS, notifications: { ...DEFAULT_SETTINGS.notifications, desktop: true } }
    : DEFAULT_SETTINGS;
  const store = new Store(db, box, defaults);
  const authStore = new AuthStore(db);
  const drivers = createDriverRegistry({
    telegram: config.telegram,
    platforms: config.platforms,
    demo: config.demo,
    demoOptions: { intervalMs: config.demoIntervalMs },
  });

  const server = http.createServer();
  // The pieces reference each other (sockets need auth, auth ends sockets), so bind late.
  let realtime: Realtime | null = null;
  let auth: Auth | null = null;

  realtime = createRealtime(server, {
    resolve: (req) => {
      const resolved = auth?.resolve(req);
      return resolved ? { userId: resolved.user.id, sessionId: resolved.session.id } : null;
    },
    originAllowed: (req) => auth?.originAllowed(req) ?? false,
  });
  const manager = new AccountManager(store, drivers, realtime.broadcaster, logger.child('accounts'), path.join(config.dataDir, 'cache'));
  auth = new Auth({
    store: authStore,
    manager,
    logger: logger.child('auth'),
    signup: config.auth.signup,
    sessionTtlMs: config.auth.sessionTtlMs,
    secureCookies: config.auth.secureCookies,
    allowedOrigins: config.auth.allowedOrigins,
    onSessionsEnded: (ids) => realtime?.endSessions(ids),
    pins: config.shellToken ? { store: new PinStore(db, box), token: config.shellToken } : undefined,
  });

  const app = createApp({
    manager,
    store,
    logger: logger.child('http'),
    resolveUser: auth.resolveUserId,
    guards: [auth.originCheck],
    publicRouters: [auth.router()],
    webDist: config.webDist,
  });
  server.on('request', app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  logger.info(`AOChat server listening on http://${config.host}:${config.port}`);
  logger.info(`Platforms: ${[...drivers.keys()].join(', ')}${config.demo ? ' (demo mode)' : ''}`);
  logger.info(`Sign-up: ${config.auth.signup}; users: ${authStore.countUsers()}`);

  parentPort?.postMessage({ type: 'ready', port: config.port });

  void manager.restoreAll();

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 8000);
    force.unref();
    auth?.close();
    await manager.shutdown();
    await realtime?.io.close();
    server.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  parentPort?.on('message', ({ data }) => {
    if ((data as { type?: string } | null)?.type === 'shutdown') void shutdown('Desktop app quit');
  });
}

// Chat SDKs occasionally reject promises nobody awaits; log them instead of taking every account down.
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason);
});

main().catch((err) => {
  logger.error('Fatal startup error', err);
  process.exit(1);
});
