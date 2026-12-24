/**
 * Builds desktop/dist: the shell, the AOChat server bundled into one file with
 * the native SQLite module next to it, the web client and the icons.
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const dist = path.join(desktop, 'dist');
const require = createRequire(path.join(desktop, 'package.json'));

const webDist = path.join(root, 'web', 'dist');
if (!fs.existsSync(path.join(webDist, 'index.html'))) {
  console.error('The web client is not built yet. Run "npm run build -w web" first, or use "npm run desktop".');
  process.exit(1);
}

fs.rmSync(dist, { recursive: true, force: true });

const common = { bundle: true, platform: 'node', sourcemap: 'linked', logLevel: 'warning', legalComments: 'none' };

await esbuild.build({
  ...common,
  entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts', webPreload: 'src/webPreload.ts', workerPreload: 'src/workerPreload.ts' },
  absWorkingDir: desktop,
  outdir: dist,
  outExtension: { '.js': '.cjs' },
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
});

// Optional accelerators and media helpers the chat libraries load only if present.
const optional = ['bufferutil', 'utf-8-validate', 'zlib-sync', 'erlpack', '@discordjs/opus', 'sharp', 'jimp', 'link-preview-js', 'audio-decode'];
const missing = optional.filter((name) => {
  try {
    createRequire(path.join(root, 'server', 'package.json')).resolve(name);
    return false;
  } catch {
    return true;
  }
});

await esbuild.build({
  ...common,
  entryPoints: [path.join(root, 'server', 'src', 'index.ts')],
  outfile: path.join(dist, 'server', 'index.mjs'),
  format: 'esm',
  target: 'node24',
  external: ['better-sqlite3', ...missing],
  // CommonJS dependencies inside an ES module bundle still expect these.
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

// Only this platform's native binary is needed.
const sqlite = path.dirname(require.resolve('better-sqlite3/package.json'));
const target = path.join(dist, 'server', 'node_modules', 'better-sqlite3');
for (const item of ['package.json', 'LICENSE', 'lib']) fs.cpSync(path.join(sqlite, item), path.join(target, item), { recursive: true });
fs.mkdirSync(path.join(target, 'prebuilds'), { recursive: true });
for (const file of fs.readdirSync(path.join(sqlite, 'prebuilds'))) {
  if (file.startsWith(process.platform)) fs.copyFileSync(path.join(sqlite, 'prebuilds', file), path.join(target, 'prebuilds', file));
}

// WhatsApp's protocol core loads its WebAssembly from a wasm folder beside the code that uses it,
// which is now the bundle. Without it the server stops at once (AOChat 0.3.1 and 0.4.0).
const serverRequire = createRequire(path.join(root, 'server', 'package.json'));
const baileysCore = path.dirname(createRequire(serverRequire.resolve('@whiskeysockets/baileys')).resolve('baileys-core'));
fs.cpSync(path.join(baileysCore, 'wasm'), path.join(dist, 'server', 'wasm'), { recursive: true });

// Every file the bundle loads from beside itself has to be there, or the server cannot start.
const bundle = fs.readFileSync(path.join(dist, 'server', 'index.mjs'), 'utf8');
const besideBundle = [...bundle.matchAll(/new URL\(\s*["'](\.\/[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)].map((m) => m[1]);
const absent = [...new Set(besideBundle)].filter((file) => !fs.existsSync(path.join(dist, 'server', file)));
if (absent.length) {
  console.error(`The server bundle loads files that the build did not copy next to it: ${absent.join(', ')}`);
  process.exit(1);
}

fs.cpSync(webDist, path.join(dist, 'web'), { recursive: true, filter: (f) => !f.endsWith('.map') });
fs.cpSync(path.join(desktop, 'assets'), path.join(dist, 'assets'), { recursive: true });

// The notes the in-app update shows: what CHANGELOG.md says about this version (see electron-builder.yml).
const { version } = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const notes = [];
let inSection = false;
for (const line of fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').replace(/\r/g, '').split('\n')) {
  if (line.startsWith('## ')) inSection = line === `## ${version}`;
  else if (inSection) notes.push(line);
}
fs.writeFileSync(path.join(dist, 'release-notes.md'), `${notes.join('\n').trim()}\n`);
console.log(`Desktop app built in ${path.relative(root, dist)}`);
