import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  SYNC_API,
  SYNC_KDF_LIMITS,
  SYNC_KEY_BYTES,
  SYNC_SALT_BYTES,
  type SyncDevice,
  type SyncErrorBody,
  type SyncErrorCode,
  type SyncKdf,
  type SyncPackageInfo,
  type SyncSessionResponse,
  type SyncStatus,
} from '@aochat/shared';
import type { SyncConfig } from './config.js';
import { decodeKey, hashKey, madeUpSalt, newToken, tokenHash, verifyKey, verifyNothing } from './keys.js';
import { RateLimiter } from './limits.js';
import { PackageDamaged, PackageIncomplete, PackageTooLarge, type PackageFiles } from './packages.js';
import { adminRouter } from './admin.js';
import { activeDevice, claimOf, packageInfo, type NewEvent, type SessionRow, type Store, type UserRow } from './store.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: SyncErrorCode,
    message: string,
    readonly extra: Partial<SyncErrorBody> = {},
  ) {
    super(message);
  }
}

/** A session that came from the recovery code may set a new password without the old one, for this long. */
const RECOVERY_WINDOW_MS = 15 * 60_000;
/** A claim's time may differ this much from the server's clock. */
const CLAIM_SKEW_MS = 24 * 3600_000;

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address.' }));
const key = (bytes = SYNC_KEY_BYTES) =>
  z.string().transform((value, ctx) => {
    const buf = decodeKey(value, bytes);
    if (!buf) {
      ctx.addIssue({ code: 'custom', message: 'Malformed key' });
      return z.NEVER;
    }
    return buf;
  });
/** A key encrypted with AES-256-GCM: a 12-byte nonce, the 32-byte key and a 16-byte tag. */
const wrapped = z.string().regex(/^[A-Za-z0-9+/]{80}$/, 'Malformed wrapped key');
const kdf = z
  .object({ name: z.literal('scrypt'), N: z.number().int(), r: z.number().int(), p: z.number().int() })
  .refine(
    (k) => k.N >= SYNC_KDF_LIMITS.minN && k.N <= SYNC_KDF_LIMITS.maxN && (k.N & (k.N - 1)) === 0 && k.r === SYNC_KDF_LIMITS.r && k.p >= 1 && k.p <= SYNC_KDF_LIMITS.maxP,
    'Unsupported key settings',
  );
const device = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  name: z
    .string()
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80))
    .pipe(z.string().min(1)),
  platform: z
    .string()
    .regex(/^[a-z0-9]{1,16}$/)
    .optional(),
});

function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new HttpError(400, 'bad-request', result.error.issues[0]?.message ?? 'Invalid request');
  return result.data;
}

export interface AppOptions {
  store: Store;
  files: PackageFiles;
  config: SyncConfig;
  /** For tests. */
  now?: () => number;
}

interface Signed {
  user: UserRow;
  session: SessionRow;
  token: string;
}

export function createApp({ store, files, config, now = Date.now }: AppOptions): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // nginx on the same machine passes the visitor's address.
  app.set('trust proxy', 'loopback');

  const ttlMs = config.sessionDays * 24 * 3600_000;
  const limits = {
    prelogin: new RateLimiter(60, 10 * 60_000),
    login: new RateLimiter(20, 10 * 60_000),
    recover: new RateLimiter(10, 60 * 60_000),
    signup: new RateLimiter(5, 60 * 60_000),
    upload: new RateLimiter(30, 24 * 3600_000),
    download: new RateLimiter(60, 24 * 3600_000),
  };
  const limit = (limiter: RateLimiter, key: string) => {
    const wait = limiter.hit(key, now());
    if (wait) throw new HttpError(429, 'rate-limited', 'Too many tries. Please wait a while and try again.', { retryAfter: wait });
  };

  const json = express.json({ limit: '16kb' });
  const api = express.Router();

  /** Adds to the activity log, with the address the request came from. */
  const log = (req: Request, event: NewEvent) => store.log({ ip: req.ip ?? null, ...event }, now());
  const disabled = () => new HttpError(403, 'disabled', 'This sync account is turned off. To ask why, write to admin@nexstrides.com.');

  const signedIn = (req: Request): Signed => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const session = token ? store.session(tokenHash(token), now(), ttlMs) : undefined;
    const user = session ? store.user(session.user_id) : undefined;
    if (!session || !user) throw new HttpError(401, 'unauthorized', 'Please sign in to sync again.');
    if (user.disabled_at !== null) throw disabled();
    store.touchDevice(user.id, session.device_id, now());
    return { user, session, token };
  };
  const deviceOf = (session: SessionRow): SyncDevice => ({ id: session.device_id, name: session.device_name });

  /** Checks a key against a stored hash, counting wrong ones towards the lock, and logs the result. */
  const check = async (req: Request, user: UserRow | undefined, key: Buffer, which: 'auth_hash' | 'recovery_hash', dev: SyncDevice | null): Promise<UserRow> => {
    const failed = which === 'auth_hash' ? 'login-failed' : 'recover-failed';
    const wrong = () => new HttpError(401, 'wrong-password', which === 'auth_hash' ? 'Wrong email or password.' : 'Wrong email or recovery code.');
    if (!user) {
      await verifyNothing();
      // The email someone typed is kept only when it has an account.
      log(req, { type: failed, device: dev, detail: 'No account with that email' });
      throw wrong();
    }
    if (user.locked_until > now()) {
      log(req, { type: failed, user, device: dev, detail: 'Locked after too many wrong tries' });
      throw new HttpError(429, 'rate-limited', 'Too many wrong tries. Please wait a while and try again.', { retryAfter: Math.ceil((user.locked_until - now()) / 1000) });
    }
    if (!(await verifyKey(key, user[which]))) {
      store.failed(user.id, now());
      log(req, { type: failed, user, device: dev, detail: which === 'auth_hash' ? 'Wrong password' : 'Wrong recovery code' });
      throw wrong();
    }
    store.succeeded(user.id);
    // Only someone who knows the password learns that the account is turned off.
    if (user.disabled_at !== null) {
      log(req, { type: failed, user, device: dev, detail: 'The account is turned off' });
      throw disabled();
    }
    return user;
  };

  const startSession = (user: UserRow, dev: SyncDevice, viaRecovery: boolean): string => {
    const { token, hash } = newToken();
    store.deleteExpiredSessions(now());
    store.createSession(user.id, hash, dev, viaRecovery, now(), ttlMs);
    store.seeDevice(user.id, dev, now());
    return token;
  };

  api.get('/health', (_req, res) => {
    res.json({ ok: true, release: config.release });
  });

  api.post('/prelogin', json, (req, res) => {
    limit(limits.prelogin, `ip:${req.ip}`);
    const body = parse(z.object({ email }), req.body);
    const user = store.userByEmail(body.email);
    res.json(user ? { salt: user.salt, kdf: JSON.parse(user.kdf) as SyncKdf } : { salt: madeUpSalt(config.secret, body.email), kdf: { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 } });
  });

  api.post('/signup', json, async (req, res) => {
    limit(limits.signup, `ip:${req.ip}`);
    const body = parse(
      z.object({ email, salt: key(SYNC_SALT_BYTES), kdf, authKey: key(), wrappedKey: wrapped, recovery: z.object({ authKey: key(), wrappedKey: wrapped }), device }),
      req.body,
    );
    if (!config.signup || store.countUsers() >= config.maxUsers) {
      throw new HttpError(403, 'signup-closed', 'This sync server takes no new accounts at the moment.');
    }
    if (store.userByEmail(body.email)) throw new HttpError(409, 'exists', 'An account with this email already exists. Sign in instead.');
    const [authHash, recoveryHash] = await Promise.all([hashKey(body.authKey), hashKey(body.recovery.authKey)]);
    let id: string;
    try {
      id = store.createUser(
        { email: body.email, salt: body.salt.toString('base64'), kdf: body.kdf, authHash, wrappedKey: body.wrappedKey, recoveryHash, recoveryKey: body.recovery.wrappedKey },
        now(),
      );
    } catch (err) {
      if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new HttpError(409, 'exists', 'An account with this email already exists. Sign in instead.');
      throw err;
    }
    const user = store.user(id)!;
    const answer: SyncSessionResponse = { token: startSession(user, body.device, false), wrappedKey: user.wrapped_key };
    log(req, { type: 'signup', user, device: body.device });
    res.status(201).json(answer);
  });

  api.post('/login', json, async (req, res) => {
    limit(limits.login, `ip:${req.ip}`);
    const body = parse(z.object({ email, authKey: key(), device }), req.body);
    const user = await check(req, store.userByEmail(body.email), body.authKey, 'auth_hash', body.device);
    const answer: SyncSessionResponse = { token: startSession(user, body.device, false), wrappedKey: user.wrapped_key };
    log(req, { type: 'login', user, device: body.device });
    res.json(answer);
  });

  api.post('/recover', json, async (req, res) => {
    limit(limits.recover, `ip:${req.ip}`);
    const body = parse(z.object({ email, authKey: key(), device }), req.body);
    const user = await check(req, store.userByEmail(body.email), body.authKey, 'recovery_hash', body.device);
    const answer: SyncSessionResponse = { token: startSession(user, body.device, true), wrappedKey: user.recovery_key };
    log(req, { type: 'recover', user, device: body.device });
    res.json(answer);
  });

  api.post('/logout', (req, res) => {
    const { user, session, token } = signedIn(req);
    store.deleteSession(tokenHash(token));
    log(req, { type: 'logout', user, device: deviceOf(session) });
    res.status(204).end();
  });

  api.post('/password', json, async (req, res) => {
    const { user, session, token } = signedIn(req);
    const body = parse(z.object({ currentAuthKey: key().optional(), salt: key(SYNC_SALT_BYTES), kdf, authKey: key(), wrappedKey: wrapped }), req.body);
    if (body.currentAuthKey) {
      limit(limits.login, `ip:${req.ip}`);
      await check(req, user, body.currentAuthKey, 'auth_hash', deviceOf(session));
    } else if (!(session.via_recovery === 1 && now() - session.created_at < RECOVERY_WINDOW_MS)) {
      throw new HttpError(401, 'wrong-password', 'Enter your current password.');
    }
    store.setPassword(user.id, { salt: body.salt.toString('base64'), kdf: body.kdf, authHash: await hashKey(body.authKey), wrappedKey: body.wrappedKey }, now());
    store.keepOnlySession(user.id, tokenHash(token));
    log(req, { type: 'password', user, device: deviceOf(session), detail: body.currentAuthKey ? 'With the current password' : 'With the recovery code' });
    res.status(204).end();
  });

  api.get('/status', (req, res) => {
    const { user } = signedIn(req);
    const status: SyncStatus = { email: user.email, package: packageInfo(user), active: activeDevice(user), claim: claimOf(user), maxBytes: config.maxBytes };
    res.json(status);
  });

  api.put('/package', async (req, res) => {
    const { user, session } = signedIn(req);
    limit(limits.upload, `user:${user.id}`);
    const dev = deviceOf(session);
    const active = activeDevice(user);
    if (active && active.id !== dev.id) {
      log(req, { type: 'upload-refused', user, device: dev, detail: `The accounts are on ${active.name}` });
      throw new HttpError(409, 'moved', `Your accounts are on ${active.name} now. Restore them on this computer before uploading from it.`, { active });
    }
    const declared = req.get('content-length');
    const size = declared && /^\d+$/.test(declared) ? Number(declared) : NaN;
    if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(411, 'bad-request', 'The upload needs its length.');
    if (size > config.maxBytes) throw new HttpError(413, 'too-large', `The package is larger than this server takes (${Math.round(config.maxBytes / 1024 / 1024)} MB).`);
    if (store.totalPackageBytes() - (user.package_size ?? 0) + size > config.maxTotalBytes) {
      throw new HttpError(507, 'full', 'The sync server is full at the moment. Please try again later.');
    }
    const expected = (req.get('x-aochat-sha256') ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) throw new HttpError(400, 'bad-request', 'The upload needs its SHA-256.');
    try {
      // The package that was there stays until this one has arrived whole.
      await files.save(user.id, req, size, expected);
    } catch (err) {
      if (err instanceof PackageTooLarge || err instanceof PackageIncomplete || err instanceof PackageDamaged) {
        throw new HttpError(400, 'bad-request', 'The upload did not arrive whole. Please try again.');
      }
      throw err;
    }
    store.setPackage(user.id, { size, sha256: expected, device: dev }, now());
    log(req, { type: 'upload', user, device: dev, detail: `${size} bytes` });
    const info: SyncPackageInfo = packageInfo(store.user(user.id)!)!;
    res.json(info);
  });

  api.get('/package', (req, res) => {
    const { user, session } = signedIn(req);
    limit(limits.download, `user:${user.id}`);
    const info = packageInfo(user);
    const stream = info && info.size > 0 ? files.open(user.id) : null;
    if (!info || !stream) throw new HttpError(404, 'not-found', 'Nothing has been uploaded yet.');
    store.markDownload(user.id, now());
    log(req, { type: 'download', user, device: deviceOf(session), detail: `${info.size} bytes` });
    res.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(info.size), 'X-AOChat-SHA256': info.sha256, 'Cache-Control': 'no-store' });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  api.post('/claim', json, (req, res) => {
    const { user, session } = signedIn(req);
    const body = parse(z.object({ at: z.number().int(), sha256: z.string().regex(/^[0-9a-f]{64}$/), proof: key() }), req.body);
    if (!packageInfo(user)) throw new HttpError(404, 'not-found', 'Nothing has been uploaded yet.');
    if (Math.abs(body.at - now()) > CLAIM_SKEW_MS) throw new HttpError(400, 'bad-request', "This computer's clock is wrong. Set the date and time, then try again.");
    // The other computer signs out for the package it uploaded, so a move must be of the newest one.
    if (body.sha256 !== user.package_sha256) throw new HttpError(409, 'changed', 'A newer package was uploaded in the meantime. Please restore again.');
    const before = activeDevice(user);
    store.setClaim(user.id, { device: deviceOf(session), at: body.at, sha256: body.sha256, proof: body.proof.toString('base64') }, now());
    log(req, { type: 'move', user, device: deviceOf(session), detail: before && before.id !== session.device_id ? `From ${before.name}` : null });
    const u = store.user(user.id)!;
    const status: SyncStatus = { email: u.email, package: packageInfo(u), active: activeDevice(u), claim: claimOf(u), maxBytes: config.maxBytes };
    res.json(status);
  });

  api.delete('/account', json, async (req, res) => {
    const { user, session } = signedIn(req);
    limit(limits.login, `ip:${req.ip}`);
    const body = parse(z.object({ authKey: key() }), req.body);
    await check(req, user, body.authKey, 'auth_hash', deviceOf(session));
    files.remove(user.id);
    store.deleteUser(user.id);
    log(req, { type: 'delete-account', user, device: deviceOf(session) });
    res.status(204).end();
  });

  app.use(SYNC_API, api);
  app.use('/admin', adminRouter({ store, files, config, now }));
  app.use((_req, _res, next) => next(new HttpError(404, 'not-found', 'Not found')));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const known = err instanceof HttpError ? err : null;
    const body: SyncErrorBody = known
      ? { error: known.message, code: known.code, ...known.extra }
      : { error: 'Something went wrong on the sync server. Please try again later.', code: 'unavailable' };
    // A body that is not valid JSON, or too large, comes from express.json().
    const status = known?.status ?? ((err as { status?: number; type?: string }).type ? ((err as { status?: number }).status ?? 400) : 500);
    if (!known && status >= 500) console.error(err);
    if (!known && status < 500) {
      body.code = status === 413 ? 'too-large' : 'bad-request';
      body.error = 'Invalid request';
    }
    if (body.retryAfter) res.set('Retry-After', String(body.retryAfter));
    res.status(status).json(body);
  });
  return app;
}
