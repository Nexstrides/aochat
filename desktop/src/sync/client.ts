/** Talks to the sync server. Every failure becomes a SyncError with a message for the user. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  SYNC_API,
  type SyncClaimRequest,
  type SyncErrorBody,
  type SyncErrorCode,
  type SyncLoginRequest,
  type SyncPackageInfo,
  type SyncPasswordRequest,
  type SyncPreloginResponse,
  type SyncRecoverRequest,
  type SyncSessionResponse,
  type SyncSignupRequest,
  type SyncStatus,
} from '@aochat/shared';

export class SyncError extends Error {
  constructor(
    readonly code: SyncErrorCode,
    message: string,
    readonly body?: SyncErrorBody,
  ) {
    super(message);
  }
}

export const UNAVAILABLE = 'The sync server is not available. Check your internet connection, or try again later.';
const STRANGE = 'The sync server gave an answer this app does not understand. Check its address in Settings.';
/** A transfer that has not moved for this long is given up. */
const STALL_MS = 60_000;

/** The server's address as it should be stored, or null when this app does not use it. Plain HTTP only reaches this computer. */
export function serverAddress(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return null;
  return url.origin;
}

function unavailable(err: unknown): SyncError {
  const name = (err as { name?: string })?.name;
  return new SyncError('unavailable', name === 'TimeoutError' || name === 'AbortError' ? 'The sync server did not answer in time. Please try again.' : UNAVAILABLE);
}

async function answer<T>(status: number, type: string, text: string): Promise<T> {
  let json: unknown = null;
  if (type.includes('application/json')) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (status >= 200 && status < 300) {
    if (status === 204) return undefined as T;
    if (json === null) throw new SyncError('unavailable', STRANGE);
    return json as T;
  }
  const body = json as Partial<SyncErrorBody> | null;
  if (body && typeof body.code === 'string' && typeof body.error === 'string') throw new SyncError(body.code, body.error, body as SyncErrorBody);
  if (status === 429) throw new SyncError('rate-limited', 'Too many tries. Please wait a while and try again.');
  // nginx answers like this while the service is down or being updated.
  if (status >= 500) throw new SyncError('unavailable', UNAVAILABLE);
  throw new SyncError('unavailable', STRANGE);
}

export class SyncClient {
  constructor(
    readonly server: string,
    private token: string | null = null,
    private readonly timeoutMs = 30_000,
  ) {}

  setToken(token: string | null): void {
    this.token = token;
  }

  private url(route: string): string {
    return `${this.server}${SYNC_API}${route}`;
  }

  private auth(): Record<string, string> {
    return this.token ? { authorization: `Bearer ${this.token}` } : {};
  }

  private async call<T>(method: string, route: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(route), {
        method,
        headers: { ...this.auth(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A captive portal or a moved server must not get the request.
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw unavailable(err);
    }
    let text: string;
    try {
      text = await res.text();
    } catch (err) {
      throw unavailable(err);
    }
    return answer<T>(res.status, res.headers.get('content-type') ?? '', text);
  }

  prelogin(email: string): Promise<SyncPreloginResponse> {
    return this.call('POST', '/prelogin', { email });
  }
  signup(body: SyncSignupRequest): Promise<SyncSessionResponse> {
    return this.call('POST', '/signup', body);
  }
  login(body: SyncLoginRequest): Promise<SyncSessionResponse> {
    return this.call('POST', '/login', body);
  }
  recover(body: SyncRecoverRequest): Promise<SyncSessionResponse> {
    return this.call('POST', '/recover', body);
  }
  logout(): Promise<void> {
    return this.call('POST', '/logout');
  }
  password(body: SyncPasswordRequest): Promise<void> {
    return this.call('POST', '/password', body);
  }
  status(): Promise<SyncStatus> {
    return this.call('GET', '/status');
  }
  claim(body: SyncClaimRequest): Promise<SyncStatus> {
    return this.call('POST', '/claim', body);
  }
  deleteAccount(authKey: string): Promise<void> {
    return this.call('DELETE', '/account', { authKey });
  }

  /** Uploads an encrypted package from a file, with its length and checksum. */
  upload(file: string, size: number, sha256: string, onProgress?: (done: number, total: number) => void): Promise<SyncPackageInfo> {
    return new Promise((resolve, reject) => {
      const url = new URL(this.url('/package'));
      const request = url.protocol === 'https:' ? https.request : http.request;
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err instanceof SyncError ? err : unavailable(err));
      };
      const req = request(url, {
        method: 'PUT',
        headers: { ...this.auth(), 'content-type': 'application/octet-stream', 'content-length': String(size), 'x-aochat-sha256': sha256 },
        timeout: STALL_MS,
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('Stalled'), { name: 'TimeoutError' })));
      req.on('error', fail);
      req.on('response', (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', fail);
        res.on('end', () => {
          answer<SyncPackageInfo>(res.statusCode ?? 0, String(res.headers['content-type'] ?? ''), Buffer.concat(chunks).toString('utf8')).then(
            (info) => {
              if (settled) return;
              settled = true;
              resolve(info);
            },
            fail,
          );
        });
      });
      const source = fs.createReadStream(file);
      let sent = 0;
      source.on('data', (c) => {
        sent += c.length;
        onProgress?.(sent, size);
      });
      source.on('error', (err) => {
        req.destroy();
        fail(err);
      });
      source.pipe(req);
    });
  }

  /** Downloads the package into a file, and checks that it is the one the server described. */
  async download(file: string, expected: SyncPackageInfo, onProgress?: (done: number, total: number) => void): Promise<void> {
    const controller = new AbortController();
    let stall = setTimeout(() => controller.abort(), STALL_MS);
    const awake = () => {
      clearTimeout(stall);
      stall = setTimeout(() => controller.abort(), STALL_MS);
    };
    try {
      let res: Response;
      try {
        res = await fetch(this.url('/package'), { headers: this.auth(), redirect: 'error', signal: controller.signal });
      } catch (err) {
        throw unavailable(err);
      }
      if (!res.ok || !res.body) await answer(res.status, res.headers.get('content-type') ?? '', await res.text().catch(() => ''));
      if (res.headers.get('x-aochat-sha256') !== expected.sha256) {
        await res.body?.cancel();
        throw new SyncError('changed', 'A newer package was uploaded in the meantime. Please try again.');
      }
      const hash = crypto.createHash('sha256');
      let got = 0;
      try {
        await pipeline(
          Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
          async function* (source: AsyncIterable<Buffer>) {
            for await (const chunk of source) {
              awake();
              got += chunk.length;
              if (got > expected.size) throw new SyncError('unavailable', 'The download was larger than expected. Please try again.');
              hash.update(chunk);
              onProgress?.(got, expected.size);
              yield chunk;
            }
          },
          fs.createWriteStream(file, { mode: 0o600 }),
        );
      } catch (err) {
        throw err instanceof SyncError ? err : unavailable(err);
      }
      if (got !== expected.size || hash.digest('hex') !== expected.sha256) throw new SyncError('unavailable', 'The download did not arrive whole. Please try again.');
    } finally {
      clearTimeout(stall);
    }
  }
}
