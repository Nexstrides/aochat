/**
 * Starts the AOChat server the way the desktop app runs it, from a built or packaged folder,
 * and checks that it answers. Fails when it cannot start, for example because a file the
 * bundle needs was not copied next to it.
 *
 *   node scripts/smoke.mjs [folder]
 *
 * The folder holds server/ and web/: dist (the default) after "npm run build", or
 * release/<platform>-unpacked/resources after electron-builder.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resources = path.resolve(desktop, process.argv[2] ?? 'dist');
const entry = path.join(resources, 'server', 'index.mjs');
const TIMEOUT_MS = 60_000;

if (!fs.existsSync(entry)) {
  console.error(`No server in ${resources}. Build the desktop app first ("npm run build -w desktop").`);
  process.exit(1);
}

const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aochat-smoke-'));
const child = spawn(process.execPath, [entry], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    AOCHAT_DESKTOP: '1',
    AOCHAT_ROOT: root,
    AOCHAT_DATA_DIR: path.join(root, 'workspace'),
    AOCHAT_WEB_DIST: path.join(resources, 'web'),
  },
});

let output = '';
child.stdout.on('data', (chunk) => (output += chunk));
child.stderr.on('data', (chunk) => (output += chunk));

const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));

/** Asks /api/health until the server answers, it stops, or time runs out. */
async function healthy() {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return `the server stopped while starting (code ${child.exitCode})`;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      const body = await res.json();
      if (res.ok && body?.ok === true) return null;
      return `/api/health answered ${res.status} ${JSON.stringify(body)}`;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return `the server did not answer within ${TIMEOUT_MS / 1000} seconds`;
}

const problem = await healthy();
child.kill();
await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
try {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
} catch {
  // Windows may still hold the database for a moment; the folder is in the temp folder anyway.
}

if (problem) {
  console.error(`The AOChat server in ${resources} failed: ${problem}.\n--- server output\n${output.trimEnd()}`);
  process.exit(1);
}
console.log(`The AOChat server in ${resources} started and answered.`);
