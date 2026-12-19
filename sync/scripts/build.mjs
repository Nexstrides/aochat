/**
 * Builds sync/dist: the server in one file, with the SQLite module for this platform next to it.
 * The deploy script copies dist/ as it is.
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(here, 'dist');
const require = createRequire(path.join(here, 'package.json'));

fs.rmSync(dist, { recursive: true, force: true });
await esbuild.build({
  entryPoints: [path.join(here, 'src', 'index.ts')],
  outfile: path.join(dist, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
  external: ['better-sqlite3'],
  banner: {
    js: [
      `import { createRequire as __createRequire } from 'node:module';`,
      `import { fileURLToPath as __toPath } from 'node:url';`,
      `import { dirname as __pathDirname } from 'node:path';`,
      `const require = __createRequire(import.meta.url);`,
      `const __filename = __toPath(import.meta.url);`,
      `const __dirname = __pathDirname(__filename);`,
    ].join('\n'),
  },
});

const sqlite = path.dirname(require.resolve('better-sqlite3/package.json'));
const target = path.join(dist, 'node_modules', 'better-sqlite3');
for (const item of ['package.json', 'LICENSE', 'lib']) fs.cpSync(path.join(sqlite, item), path.join(target, item), { recursive: true });
fs.mkdirSync(path.join(target, 'prebuilds'), { recursive: true });
for (const file of fs.readdirSync(path.join(sqlite, 'prebuilds'))) {
  if (file.startsWith(process.platform)) fs.copyFileSync(path.join(sqlite, 'prebuilds', file), path.join(target, 'prebuilds', file));
}
console.log('Sync server built in sync/dist');
