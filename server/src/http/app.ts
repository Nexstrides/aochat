import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { ACCENTS, SIDEBAR_SIZES, WEB_APPS, type Platform } from '@aochat/shared';
import { z } from 'zod';
import { UserFacingError, type MediaFile } from '../connectors/types.js';
import type { Store } from '../db/store.js';
import type { Logger } from '../logger.js';
import { HttpError, type AccountManager } from '../services/accountManager.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId: string;
    }
  }
}

export interface AppDeps {
  manager: AccountManager;
  store: Store;
  logger: Logger;
  /** Resolves the workspace user for a request, or null when not signed in. */
  resolveUser: (req: Request) => string | null;
  /** Built web client to serve, if present. */
  webDist?: string;
  /** Extra routers mounted before the authenticated API (for example auth routes). */
  publicRouters?: express.Router[];
  /** Middleware run for every /api request before routing (for example the origin check). */
  guards?: express.RequestHandler[];
}

const API_PLATFORMS = ['telegram', 'discord', 'slack', 'whatsapp', 'demo'] as const;
const PLATFORMS = [...API_PLATFORMS, ...(Object.keys(WEB_APPS) as Platform[]), 'website'] as [Platform, ...Platform[]];

const iconSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('app') }),
  z.object({ type: z.literal('avatar') }),
  z.object({ type: z.literal('initials') }),
  z.object({ type: z.literal('emoji'), value: z.string().trim().min(1, 'Choose an emoji').max(16, 'Use a single emoji') }),
  z.object({
    type: z.literal('image'),
    value: z
      .string()
      .max(200_000, 'This picture is too large')
      .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/, 'Use a PNG, JPEG or WebP picture'),
  }),
]);

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new HttpError(400, `${where}${issue?.message ?? 'Invalid request'}`);
  }
  return result.data;
}

const INLINE_MIME = /^(image\/(png|jpeg|gif|webp|svg\+xml)|video\/(mp4|webm|quicktime)|audio\/(mpeg|ogg|mp4|webm|wav|x-wav))$/i;

/** Send platform media. Untrusted files are sandboxed and only safe types render inline. */
function sendMedia(res: Response, file: MediaFile, cacheSeconds: number): void {
  const inline = INLINE_MIME.test(file.mime);
  res.setHeader('Content-Type', inline ? file.mime : 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Cache-Control', `private, max-age=${cacheSeconds}`);
  const name = (file.name ?? 'file').replace(/[^\w.\- ]+/g, '_');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}"`);
  res.end(file.data);
}

/**
 * Content Security Policy for the web client: only its own files may run, plus
 * the inline script in index.html that paints the theme early (by its hash).
 */
function clientPolicy(html: string): string {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${crypto.createHash('sha256').update(m[1]!).digest('base64')}'`,
  );
  return [
    "default-src 'self'",
    ["script-src 'self'", ...hashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function createApp(deps: AppDeps): express.Express {
  const { manager, store, logger } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  for (const guard of deps.guards ?? []) app.use('/api', guard);

  for (const router of deps.publicRouters ?? []) app.use('/api', router);

  const api = express.Router();
  api.use((req, _res, next) => {
    const userId = deps.resolveUser(req);
    if (!userId) throw new HttpError(401, 'Please sign in.');
    req.userId = userId;
    next();
  });

  // ---- Platforms & accounts ------------------------------------------------

  api.get('/platforms', (_req, res) => {
    res.json(manager.platforms());
  });

  api.get('/accounts', (req, res) => {
    res.json(manager.listAccounts(req.userId));
  });

  /** Put the accounts in the order the user chose for the sidebar. Accounts left out of the list keep their order and come last. */
  api.put('/accounts/order', (req, res) => {
    const body = parse(z.object({ ids: z.array(z.string().min(1).max(64)).max(1000) }), req.body);
    res.json(manager.reorderAccounts(req.userId, body.ids));
  });

  /** Add an account that signs in through the platform's own web app (desktop app). */
  api.post('/accounts/web', (req, res) => {
    const body = parse(
      z.object({ platform: z.enum(PLATFORMS), url: z.string().max(2000).optional(), name: z.string().max(80).optional(), enabled: z.boolean().optional() }),
      req.body,
    );
    res.status(201).json(manager.addWebAccount(req.userId, body));
  });

  api.post('/accounts/:id/notifications', (req, res) => {
    // Web apps control this text, so cut it to size instead of rejecting it.
    const text = (max: number) => z.string().transform((s) => s.slice(0, max));
    const body = parse(z.object({ title: text(200), body: text(4000) }), req.body);
    res.status(201).json(manager.ingestWebNotification(req.userId, req.params.id!, body));
  });

  api.post('/accounts/:id/read', (req, res) => {
    manager.markWebAccountRead(req.userId, req.params.id!);
    res.status(204).end();
  });

  api.patch('/accounts/:id', async (req, res) => {
    const body = parse(
      z.object({
        displayName: z.string().max(80).nullable().optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #3b82f6')
          .nullable()
          .optional(),
        icon: iconSchema.optional(),
        enabled: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await manager.updateAccount(req.userId, req.params.id!, body));
  });

  api.delete('/accounts/:id', async (req, res) => {
    await manager.removeAccount(req.userId, req.params.id!);
    res.status(204).end();
  });

  api.post('/accounts/:id/reconnect', async (req, res) => {
    await manager.reconnect(req.userId, req.params.id!);
    res.status(202).json({ ok: true });
  });

  api.post('/accounts/:id/sync', async (req, res) => {
    if (!store.getAccountRowForUser(req.userId, req.params.id!)) throw new HttpError(404, 'Account not found');
    await manager.syncChats(req.params.id!);
    res.json({ ok: true });
  });

  // ---- Login flows ---------------------------------------------------------

  // Each step talks to the chat app's servers, so a signed-in user gets a fair number per minute.
  const loginFlowLimit = rateLimit({
    windowMs: 60_000,
    limit: 30,
    keyGenerator: (req) => req.userId,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many tries to connect an account. Please wait a minute and try again.' },
  });

  api.post('/logins', loginFlowLimit, async (req, res) => {
    const body = parse(z.object({ platform: z.enum(API_PLATFORMS) }), req.body);
    res.status(201).json(await manager.beginLogin(req.userId, body.platform));
  });

  api.get('/logins/:id', (req, res) => {
    res.json(manager.getLogin(req.userId, req.params.id!));
  });

  api.post('/logins/:id', loginFlowLimit, async (req, res) => {
    const body = parse(z.object({ values: z.record(z.string(), z.string().max(4096)) }), req.body);
    res.json(await manager.submitLogin(req.userId, req.params.id!, body.values));
  });

  api.delete('/logins/:id', loginFlowLimit, async (req, res) => {
    await manager.cancelLogin(req.userId, req.params.id!);
    res.status(204).end();
  });

  // ---- Chats & messages ----------------------------------------------------

  api.get('/chats', (req, res) => {
    const q = parse(
      z.object({
        accountId: z.string().optional(),
        q: z.string().max(200).optional(),
        filter: z.enum(['all', 'unread', 'archived']).optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
      }),
      req.query,
    );
    res.json(store.listChats(req.userId, q));
  });

  api.get('/chats/:id', (req, res) => {
    const chat = store.getChatForUser(req.userId, req.params.id!);
    if (!chat) throw new HttpError(404, 'Chat not found');
    res.json(chat);
  });

  api.patch('/chats/:id', (req, res) => {
    const body = parse(
      z.object({ pinned: z.boolean().optional(), muted: z.boolean().optional(), archived: z.boolean().optional() }),
      req.body,
    );
    res.json(manager.setChatFlags(req.userId, req.params.id!, body));
  });

  api.post('/chats/:id/read', async (req, res) => {
    res.json(await manager.markRead(req.userId, req.params.id!));
  });

  api.get('/chats/:id/messages', async (req, res) => {
    const q = parse(
      z.object({ before: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
      req.query,
    );
    res.json(await manager.fetchMessages(req.userId, req.params.id!, { beforeId: q.before, limit: q.limit }));
  });

  api.post('/chats/:id/messages', async (req, res) => {
    const body = parse(
      z.object({
        text: z.string().trim().min(1, 'Message is empty').max(4096, 'Message is too long'),
        replyToId: z.string().optional(),
      }),
      req.body,
    );
    res.status(201).json(await manager.sendMessage(req.userId, req.params.id!, body));
  });

  api.get('/accounts/:id/avatar', async (req, res) => {
    sendMedia(res, await manager.accountAvatar(req.userId, req.params.id!), 3600);
  });

  api.get('/chats/:id/avatar', async (req, res) => {
    sendMedia(res, await manager.chatAvatar(req.userId, req.params.id!), 3600);
  });

  api.get('/chats/:id/messages/:messageId/media', async (req, res) => {
    sendMedia(res, await manager.downloadMedia(req.userId, req.params.id!, req.params.messageId!), 86400);
  });

  // ---- Contacts ------------------------------------------------------------

  api.get('/contacts', (req, res) => {
    const q = parse(
      z.object({
        q: z.string().max(200).optional(),
        platform: z.enum(PLATFORMS).optional(),
        accountId: z.string().optional(),
        tag: z.string().max(50).optional(),
        favorite: z
          .enum(['true', 'false'])
          .transform((v) => v === 'true')
          .optional(),
      }),
      req.query,
    );
    res.json(store.listContacts(req.userId, q));
  });

  api.get('/contacts/tags', (req, res) => {
    res.json(store.listContactTags(req.userId));
  });

  api.post('/contacts/sync', async (req, res) => {
    const body = parse(z.object({ accountId: z.string().optional() }), req.body ?? {});
    res.json(await manager.syncContacts(req.userId, body.accountId));
  });

  api.patch('/contacts/:id', (req, res) => {
    const body = parse(
      z.object({
        notes: z.string().max(5000).optional(),
        tags: z.array(z.string().max(40)).max(30).optional(),
        favorite: z.boolean().optional(),
      }),
      req.body,
    );
    if (!store.getContactForUser(req.userId, req.params.id!)) throw new HttpError(404, 'Contact not found');
    store.updateContact(req.params.id!, body);
    res.json(store.getContactForUser(req.userId, req.params.id!));
  });

  api.post('/contacts/:id/chat', async (req, res) => {
    res.json(await manager.openContactChat(req.userId, req.params.id!));
  });

  api.get('/contacts/:id/avatar', async (req, res) => {
    sendMedia(res, await manager.contactAvatar(req.userId, req.params.id!), 3600);
  });

  // ---- Settings ------------------------------------------------------------

  api.get('/settings', (req, res) => {
    res.json(store.getSettings(req.userId));
  });

  api.put('/settings', (req, res) => {
    const body = parse(
      z.object({
        theme: z.enum(['system', 'light', 'dark']),
        accent: z.enum(ACCENTS).default('indigo'),
        density: z.enum(['comfortable', 'compact']).default('comfortable'),
        sidebarSize: z.enum(SIDEBAR_SIZES).default('small'),
        notifications: z.object({
          enabled: z.boolean(),
          desktop: z.boolean(),
          sound: z.boolean(),
          showPreview: z.boolean(),
          dndUntil: z.number().int().nullable(),
        }),
      }),
      req.body,
    );
    res.json(store.saveSettings(req.userId, body));
  });

  app.use('/api', api);
  app.use('/api', (_req, _res) => {
    throw new HttpError(404, 'Not found');
  });

  // ---- Web client ----------------------------------------------------------

  if (deps.webDist && fs.existsSync(path.join(deps.webDist, 'index.html'))) {
    // Browsers hash inline scripts with plain line feeds, whatever the file uses.
    const html = fs.readFileSync(path.join(deps.webDist, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
    const policy = clientPolicy(html);
    app.use(express.static(deps.webDist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/|\/socket\.io\/).*/, (_req, res) => {
      res.setHeader('Content-Security-Policy', policy);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(html);
    });
  }

  // ---- Errors --------------------------------------------------------------

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError || err instanceof UserFacingError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON body' });
      return;
    }
    logger.error('Unhandled request error', err);
    res.status(500).json({ error: 'Something went wrong. Check the server logs for details.' });
  });

  return app;
}
