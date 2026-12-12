import { utilityProcess, type UtilityProcess } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const PREFERRED_PORT = 47821;
const START_TIMEOUT_MS = 60_000;

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function pickPort(): Promise<number> {
  for (let port = PREFERRED_PORT; port < PREFERRED_PORT + 20; port++) if (await portFree(port)) return port;
  throw new Error('No free network port was found for the AOChat server.');
}

export interface ServerOptions {
  /** Folder with server/ and web/. */
  resources: string;
  /** Folder for the database, the encryption key and an optional .env file. */
  userData: string;
  /** The key for stored tokens, unless the user set one. Undefined leaves it to the server. */
  secret: (dataDir: string) => string | undefined;
  onCrash: (restarting: boolean) => void;
}

/**
 * Runs the AOChat server as a child process that only this computer can reach.
 * It is restarted if it crashes, on the same port so the workspace reconnects.
 */
export class LocalServer {
  /** Lets the server recognise requests from the app's own window. New at every start. */
  readonly shellToken = crypto.randomBytes(32).toString('hex');
  private child: UtilityProcess | null = null;
  private port = 0;
  private stopping = false;
  private crashes: number[] = [];
  private readonly log: fs.WriteStream;

  constructor(private readonly opts: ServerOptions) {
    const logFile = path.join(opts.userData, 'logs', 'server.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    this.log = fs.createWriteStream(logFile, { flags: 'w' });
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    if (!this.port) this.port = await pickPort();
    const dataDir = path.join(this.opts.userData, 'workspace');
    const secret = this.ownSecret() ? undefined : this.opts.secret(dataDir);
    const child = utilityProcess.fork(path.join(this.opts.resources, 'server', 'index.mjs'), [], {
      serviceName: 'AOChat server',
      stdio: 'pipe',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(this.port),
        AOCHAT_DESKTOP: '1',
        AOCHAT_SHELL_TOKEN: this.shellToken,
        AOCHAT_ROOT: this.opts.userData,
        AOCHAT_DATA_DIR: dataDir,
        ...(secret ? { AOCHAT_SECRET: secret } : {}),
        AOCHAT_WEB_DIST: path.join(this.opts.resources, 'web'),
      },
    });
    this.child = child;
    child.stdout?.pipe(this.log, { end: false });
    child.stderr?.pipe(this.log, { end: false });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The AOChat server took too long to start.')), START_TIMEOUT_MS);
      child.on('message', (message: { type?: string }) => {
        if (message?.type !== 'ready') return;
        clearTimeout(timer);
        resolve();
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`The AOChat server stopped while starting (code ${code}).`));
        this.child = null;
      });
    });
    child.once('exit', () => void this.recover());
  }

  /** AOCHAT_SECRET set by the user, in the environment or in the .env file the server reads. */
  private ownSecret(): boolean {
    if (process.env.AOCHAT_SECRET) return true;
    return ['.env', '.env.local'].some((name) => {
      const file = path.join(this.opts.userData, name);
      return fs.existsSync(file) && /^\s*(export\s+)?AOCHAT_SECRET\s*=/m.test(fs.readFileSync(file, 'utf8'));
    });
  }

  private async recover(): Promise<void> {
    if (this.stopping) return;
    const now = Date.now();
    this.crashes = [...this.crashes.filter((t) => now - t < 60_000), now];
    const restarting = this.crashes.length <= 3;
    this.opts.onCrash(restarting);
    if (restarting) await this.start().catch(() => this.opts.onCrash(false));
  }

  /** Ask the server to close its database and connections, then make sure it is gone. */
  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 6000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.postMessage({ type: 'shutdown' });
    });
    this.child = null;
  }
}
