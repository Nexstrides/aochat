/**
 * The AOChat sync server. Listens on this machine only; nginx in front of it handles HTTPS.
 *
 *   node index.mjs                      run the server
 *   node index.mjs backup DIR           copy the database into DIR (the packages are plain files)
 *   node index.mjs admin add EMAIL      make EMAIL an admin of the dashboard, with a new password
 *   node index.mjs admin reset EMAIL    give the admin a new password, and sign them out
 *   node index.mjs admin remove EMAIL   take the admin away
 *   node index.mjs admin list           list the admins
 */
import path from 'node:path';
import { z } from 'zod';
import { setAdmin } from './admin.js';
import { createApp } from './app.js';
import { dataDirOf, loadConfig } from './config.js';
import { PackageFiles } from './packages.js';
import { openDatabase, Store } from './store.js';

const [command, ...args] = process.argv.slice(2);

function usage(): never {
  console.error('Usage: index.mjs [backup <folder> | admin add|reset|remove <email> | admin list]');
  process.exit(2);
}

if (command === 'backup') {
  const dataDir = dataDirOf();
  const db = openDatabase(path.join(dataDir, 'sync.db'));
  if (!args[0]) usage();
  const target = path.join(path.resolve(args[0]), 'sync.db');
  if (target === path.join(dataDir, 'sync.db')) {
    console.error('Choose a folder other than the data folder.');
    process.exit(2);
  }
  await db.backup(target);
  db.close();
  console.log(`Copied the database into ${args[0]}.`);
} else if (command === 'admin') {
  const store = new Store(openDatabase(path.join(dataDirOf(), 'sync.db')));
  const [action, raw] = args;
  if (action === 'list') {
    const admins = store.admins();
    if (!admins.length) console.log('No admins yet. Add one with: admin add <email>');
    for (const a of admins) console.log(`${a.email}  added ${new Date(a.created_at).toISOString().slice(0, 10)}, last sign-in ${a.last_login_at ? new Date(a.last_login_at).toISOString().slice(0, 16).replace('T', ' ') : 'never'}`);
  } else if (action === 'add' || action === 'reset' || action === 'remove') {
    const parsed = z.email().safeParse((raw ?? '').trim().toLowerCase());
    if (!parsed.success) usage();
    const email = parsed.data;
    if (action === 'remove') {
      if (!store.removeAdmin(email)) {
        console.error(`${email} is not an admin.`);
        process.exit(1);
      }
      store.log({ type: 'admin-removed', actor: '(server command)', detail: email }, Date.now());
      console.log(`${email} is no longer an admin, and is signed out of the dashboard.`);
    } else {
      if (action === 'reset' && !store.admin(email)) {
        console.error(`${email} is not an admin. Add them with: admin add ${email}`);
        process.exit(1);
      }
      if (action === 'add' && store.admin(email)) {
        console.error(`${email} is already an admin. To give them a new password: admin reset ${email}`);
        process.exit(1);
      }
      const { password } = await setAdmin(store, email, Date.now());
      console.log(action === 'add' ? `${email} is an admin of the sync dashboard.` : `${email} has a new password, and is signed out of the dashboard.`);
      console.log(`Password, shown only now: ${password}`);
      console.log('Sign in at /admin/ on the sync server, then choose a password of your own under Password.');
    }
  } else {
    usage();
  }
  store.db.close();
} else if (command) {
  usage();
} else {
  const config = loadConfig();
  const db = openDatabase(path.join(config.dataDir, 'sync.db'));
  const store = new Store(db);
  const files = new PackageFiles(config.dataDir);
  files.removeLeftovers();
  // Deletes activity older than SYNC_LOG_DAYS, and sessions that ended: now, then every hour.
  const housekeeping = () => {
    try {
      const { events } = store.housekeeping(Date.now(), config.logDays);
      if (events) console.log(`Deleted ${events} activity entries older than ${config.logDays} days.`);
    } catch (err) {
      console.error('Housekeeping failed', err);
    }
  };
  housekeeping();
  const timer = setInterval(housekeeping, 3600_000);
  const app = createApp({ store, files, config });
  const server = app.listen(config.port, config.host, () => {
    console.log(`AOChat sync server listening on http://${config.host}:${config.port}${config.release ? ` (release ${config.release})` : ''}`);
  });
  // An upload of a large package over a slow line takes a while.
  server.requestTimeout = 30 * 60_000;
  const stop = () => {
    clearInterval(timer);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
