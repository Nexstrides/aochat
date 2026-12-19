/**
 * The AOChat sync server. Listens on this machine only; nginx in front of it handles HTTPS.
 *
 *   node index.mjs             run the server
 *   node index.mjs backup DIR  copy the database into DIR (the packages are plain files)
 */
import path from 'node:path';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { PackageFiles } from './packages.js';
import { openDatabase, Store } from './store.js';

const config = loadConfig();
const db = openDatabase(path.join(config.dataDir, 'sync.db'));

if (process.argv[2] === 'backup') {
  const dir = process.argv[3];
  if (!dir) {
    console.error('Usage: index.mjs backup <folder>');
    process.exit(2);
  }
  const target = path.join(path.resolve(dir), 'sync.db');
  if (target === path.join(config.dataDir, 'sync.db')) {
    console.error('Choose a folder other than the data folder.');
    process.exit(2);
  }
  await db.backup(target);
  db.close();
  console.log(`Copied the database into ${dir}.`);
} else {
  const files = new PackageFiles(config.dataDir);
  files.removeLeftovers();
  const app = createApp({ store: new Store(db), files, config });
  const server = app.listen(config.port, config.host, () => {
    console.log(`AOChat sync server listening on http://${config.host}:${config.port}${config.release ? ` (release ${config.release})` : ''}`);
  });
  // An upload of a large package over a slow line takes a while.
  server.requestTimeout = 30 * 60_000;
  const stop = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
