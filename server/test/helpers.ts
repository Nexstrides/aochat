import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerToClientEvents } from '@aochat/shared';
import { createDriverRegistry } from '../src/connectors/index.js';
import type { PlatformDriver } from '../src/connectors/types.js';
import { SecretBox } from '../src/crypto.js';
import { openDatabase } from '../src/db/index.js';
import { Store } from '../src/db/store.js';
import { createApp } from '../src/http/app.js';
import { createLogger } from '../src/logger.js';
import { AccountManager, type Broadcaster } from '../src/services/accountManager.js';

export interface Emitted {
  userId: string;
  event: keyof ServerToClientEvents;
  payload: unknown;
}

export function createTestServer(opts: { userId?: string; extraDrivers?: PlatformDriver[] } = {}) {
  const userId = opts.userId ?? 'local';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-test-'));
  const db = openDatabase(':memory:');
  const store = new Store(db, new SecretBox('test-secret'));
  const drivers = createDriverRegistry({
    telegram: { apiId: null, apiHash: null },
    demo: true,
    demoOptions: { intervalMs: 0, replyDelayMs: 60 },
  });
  for (const d of opts.extraDrivers ?? []) drivers.set(d.info.id, d);
  const events: Emitted[] = [];
  const broadcaster: Broadcaster = {
    toUser(uid, event, ...args) {
      events.push({ userId: uid, event, payload: args[0] });
    },
  };
  const logger = createLogger('test', 'error');
  const manager = new AccountManager(store, drivers, broadcaster, logger, path.join(dir, 'cache'));
  const app = createApp({ manager, store, logger, resolveUser: () => userId });

  return {
    app,
    store,
    manager,
    events,
    async close() {
      await manager.shutdown();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}
