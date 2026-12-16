import crypto from 'node:crypto';
import type http from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Logger } from '../logger.js';
import { HttpError, type AccountManager } from '../services/accountManager.js';
import { AuthStore, LEGACY_USER_ID, toPublicUser, type SessionRow, type UserRow } from './authStore.js';
import { dummyPasswordHash, hashPassword, passwordProblem, verifyPassword } from './passwords.js';
import { pinProblem, PinStore } from './pins.js';
import { RateLimiter } from './rateLimit.js';

export type SignupMode = 'open' | 'first-user' | 'closed';

export interface AuthOptions {
  store: AuthStore;
  manager: AccountManager;
  logger: Logger;
  signup: SignupMode;
  sessionTtlMs: number;
  /** 'auto' marks cookies Secure when the request arrived over HTTPS. */
  secureCookies: 'auto' | boolean;
  /** Extra browser origins allowed to make state-changing requests. */
  allowedOrigins?: string[];
  /** Called with session ids that were signed out, to close their realtime connections. */
  onSessionsEnded?: (sessionIds: string[]) => void;
  /**
   * Signing in with a PIN, for the desktop app only. Requests must carry the
   * token that the app's window sends, so that no other program on the
   * computer can try PINs or see who uses AOChat.
   */
  pins?: { store: PinStore; token: string };
}

export const SHELL_HEADER = 'x-aochat-shell';

export const SESSION_COOKIE = 'aochat_session';

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address');

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new HttpError(400, issue?.message ?? 'Invalid request');
  }
  return result.data;
}

export class Auth {
  private readonly loginLimiter = new RateLimiter(10, 15 * 60 * 1000);
  /** Caps attempts from one address across all emails. */
  private readonly ipLimiter = new RateLimiter(50, 15 * 60 * 1000);
  private readonly signupLimiter = new RateLimiter(5, 60 * 60 * 1000);
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly opts: AuthOptions) {
    this.sweeper = setInterval(() => opts.store.purgeExpired(), 60 * 60 * 1000);
    this.sweeper.unref();
    opts.pins?.store.endSessions();
  }

  close(): void {
    clearInterval(this.sweeper);
  }

  /** Resolve the signed-in user from a request's session cookie. */
  resolve(req: http.IncomingMessage): { user: UserRow; session: SessionRow } | null {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return null;
    return this.opts.store.resolveSession(token, this.opts.sessionTtlMs) ?? null;
  }

  resolveUserId = (req: http.IncomingMessage): string | null => this.resolve(req)?.user.id ?? null;

  /** Whether a browser Origin header may act on this server (blocks cross-site requests). */
  originAllowed(req: http.IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser clients and same-origin GETs send none.
    if (this.opts.allowedOrigins?.includes(origin)) return true;
    const forwarded = req.headers['x-forwarded-host'];
    const host = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.headers.host;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  originCheck = (req: Request, _res: Response, next: NextFunction): void => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !this.originAllowed(req)) {
      throw new HttpError(403, 'Cross-site request blocked.');
    }
    next();
  };

  private signupAllowed(): boolean {
    if (this.opts.signup === 'open') return true;
    if (this.opts.signup === 'first-user') return this.opts.store.countUsers() === 0;
    return false;
  }

  private setCookie(req: Request, res: Response, token: string): void {
    const secure = this.opts.secureCookies === 'auto' ? req.secure : this.opts.secureCookies;
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: this.opts.sessionTtlMs,
    });
  }

  private clearCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  private startSession(req: Request, res: Response, user: UserRow): void {
    const { token } = this.opts.store.createSession(user.id, this.opts.sessionTtlMs, {
      userAgent: req.get('user-agent') ?? null,
      ip: req.ip ?? null,
    });
    this.setCookie(req, res, token);
  }

  private requireAuth(req: Request): { user: UserRow; session: SessionRow } {
    const resolved = this.resolve(req);
    if (!resolved) throw new HttpError(401, 'Please sign in.');
    return resolved;
  }

  private pins(req: Request): PinStore {
    const { pins } = this.opts;
    const digest = (text: string) => crypto.createHash('sha256').update(text).digest();
    if (!pins || !crypto.timingSafeEqual(digest(req.get(SHELL_HEADER) ?? ''), digest(pins.token))) throw new HttpError(404, 'Not found');
    return pins.store;
  }

  private limited(limiter: RateLimiter, key: string): void {
    const wait = limiter.hit(key);
    if (wait > 0) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`);
  }

  router(): express.Router {
    const r = express.Router();
    const { store, manager, logger } = this.opts;
    // Requests per address to these routes together: plenty for a person, few for a script.
    // The password and PIN checks also count attempts per account (RateLimiter above).
    const limit = rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Please wait a minute and try again.' },
    });

    r.get('/auth/config', limit, (_req, res) => {
      res.json({ signup: this.opts.signup, signupAllowed: this.signupAllowed(), hasUsers: store.countUsers() > 0 });
    });

    // Session probe for page loads: 200 either way, so signed-out visits do not log errors.
    r.get('/auth/session', limit, (req, res) => {
      const resolved = this.resolve(req);
      res.json({ user: resolved ? toPublicUser(resolved.user) : null });
    });

    r.get('/auth/me', limit, (req, res) => {
      const { user } = this.requireAuth(req);
      res.json({ user: toPublicUser(user) });
    });

    r.post('/auth/signup', limit, async (req, res) => {
      this.limited(this.signupLimiter, `signup:${req.ip}`);
      if (!this.signupAllowed()) throw new HttpError(403, 'Sign-up is closed on this server. Ask the owner for an account.');
      const body = parse(
        z.object({
          name: z.string().trim().min(1, 'Enter your name').max(80, 'Name is too long'),
          email: emailSchema,
          password: z.string(),
        }),
        req.body,
      );
      const problem = passwordProblem(body.password);
      if (problem) throw new HttpError(400, problem);
      if (store.findUserByEmail(body.email)) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');

      const isFirst = store.countUsers() === 0;
      const user = store.createUser({ email: body.email, name: body.name, passwordHash: await hashPassword(body.password) });
      if (isFirst && store.claimLegacyData(user.id)) {
        manager.reassignUser(LEGACY_USER_ID, user.id);
        logger.info(`Moved existing workspace data to the first user ${user.email}`);
      }
      this.startSession(req, res, user);
      res.status(201).json({ user: toPublicUser(user) });
    });

    r.post('/auth/login', limit, async (req, res) => {
      const body = parse(z.object({ email: emailSchema, password: z.string().max(500) }), req.body);
      const key = `login:${req.ip}:${body.email}`;
      this.limited(this.ipLimiter, `ip:${req.ip}`);
      this.limited(this.loginLimiter, key);
      const user = store.findUserByEmail(body.email);
      // Hash even for unknown emails so response time does not reveal which emails exist.
      const ok = await verifyPassword(body.password, user?.password_hash ?? (await dummyPasswordHash()));
      if (!user || !ok) throw new HttpError(401, 'Email or password is incorrect.');
      this.loginLimiter.reset(key);
      this.opts.pins?.store.unblock(user.id);
      this.startSession(req, res, user);
      res.json({ user: toPublicUser(user) });
    });

    r.get('/auth/pin', limit, (req, res) => {
      res.json(this.pins(req).list());
    });

    r.post('/auth/pin/login', limit, async (req, res) => {
      const pins = this.pins(req);
      const body = parse(z.object({ userId: z.string().max(100), pin: z.string().max(100) }), req.body);
      const result = await pins.check(body.userId, body.pin);
      const user = store.getUser(body.userId);
      if (result !== true || !user) {
        throw new HttpError(401, result ? `This PIN is not right. You have ${result} ${result === 1 ? 'try' : 'tries'} left.` : 'Too many wrong PINs. Please sign in with your password.');
      }
      this.startSession(req, res, user);
      res.json({ user: toPublicUser(user) });
    });

    // The password is needed, so that nobody can give themselves a PIN on a computer left unattended.
    r.put('/auth/pin', limit, async (req, res) => {
      const pins = this.pins(req);
      const { user } = this.requireAuth(req);
      const body = parse(z.object({ password: z.string().max(500), pin: z.string().max(100) }), req.body);
      const problem = pinProblem(body.pin);
      if (problem) throw new HttpError(400, problem);
      this.limited(this.loginLimiter, `password:${user.id}`);
      if (!(await verifyPassword(body.password, user.password_hash))) throw new HttpError(400, 'Your password is incorrect.');
      this.loginLimiter.reset(`password:${user.id}`);
      await pins.set(user.id, body.pin);
      res.json(pins.list());
    });

    r.patch('/auth/pin', limit, (req, res) => {
      const pins = this.pins(req);
      const { user } = this.requireAuth(req);
      pins.setAtStart(user.id, parse(z.object({ atStart: z.boolean() }), req.body).atStart);
      res.json(pins.list());
    });

    r.delete('/auth/pin', limit, (req, res) => {
      const pins = this.pins(req);
      pins.remove(this.requireAuth(req).user.id);
      res.json(pins.list());
    });

    r.post('/auth/logout', limit, (req, res) => {
      const resolved = this.resolve(req);
      if (resolved) {
        store.deleteSession(resolved.session.id);
        this.opts.onSessionsEnded?.([resolved.session.id]);
      }
      this.clearCookie(res);
      res.status(204).end();
    });

    r.patch('/auth/me', limit, (req, res) => {
      const { user } = this.requireAuth(req);
      const body = parse(z.object({ name: z.string().trim().min(1, 'Enter your name').max(80) }), req.body);
      store.updateUser(user.id, { name: body.name });
      res.json({ user: toPublicUser(store.getUser(user.id)!) });
    });

    r.post('/auth/password', limit, async (req, res) => {
      const { user, session } = this.requireAuth(req);
      this.limited(this.loginLimiter, `password:${user.id}`);
      const body = parse(z.object({ currentPassword: z.string(), newPassword: z.string() }), req.body);
      if (!(await verifyPassword(body.currentPassword, user.password_hash))) throw new HttpError(400, 'Your current password is incorrect.');
      const problem = passwordProblem(body.newPassword);
      if (problem) throw new HttpError(400, problem);
      store.updateUser(user.id, { passwordHash: await hashPassword(body.newPassword) });
      // A new password signs out every other device.
      this.opts.onSessionsEnded?.(store.deleteOtherSessions(user.id, session.id));
      res.json({ ok: true });
    });

    r.get('/auth/sessions', limit, (req, res) => {
      const { user, session } = this.requireAuth(req);
      res.json(store.listSessions(user.id, session.id));
    });

    r.post('/auth/sessions/revoke-others', limit, (req, res) => {
      const { user, session } = this.requireAuth(req);
      const ended = store.deleteOtherSessions(user.id, session.id);
      this.opts.onSessionsEnded?.(ended);
      res.json({ revoked: ended.length });
    });

    r.delete('/auth/sessions/:id', limit, (req, res) => {
      const { user } = this.requireAuth(req);
      if (!store.deleteSession(req.params.id!, user.id)) throw new HttpError(404, 'Session not found');
      this.opts.onSessionsEnded?.([req.params.id!]);
      res.status(204).end();
    });

    r.delete('/auth/me', limit, async (req, res) => {
      const { user } = this.requireAuth(req);
      this.limited(this.loginLimiter, `password:${user.id}`);
      const body = parse(z.object({ password: z.string().max(500) }), req.body);
      if (!(await verifyPassword(body.password, user.password_hash))) throw new HttpError(400, 'Your password is incorrect.');
      await manager.removeAllAccounts(user.id);
      const ended = store.deleteOtherSessions(user.id, null);
      store.deleteUser(user.id);
      this.opts.onSessionsEnded?.(ended);
      this.clearCookie(res);
      logger.info(`Deleted user ${user.email}`);
      res.status(204).end();
    });

    return r;
  }
}

export { AuthStore, PinStore };
