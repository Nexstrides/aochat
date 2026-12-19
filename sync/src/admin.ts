/**
 * The admin dashboard at /admin: accounts, their devices and the activity log.
 *
 * It shows what the server knows about accounts and nothing more. Synced data is encrypted on the
 * user's computer with keys the server never gets, so the dashboard can neither show nor decrypt it.
 * Admins are added on the server with `index.mjs admin add <email>`, never from the dashboard.
 */
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { syncPasswordProblem } from '@aochat/shared';
import type { SyncConfig } from './config.js';
import { bytes, csvCell, Html, html, STYLE, when } from './html.js';
import { hashPassword, newPassword, newToken, tokenHash, verifyPassword } from './keys.js';
import { RateLimiter } from './limits.js';
import type { PackageFiles } from './packages.js';
import { EVENT_TYPES, type AdminSessionRow, type EventFilter, type EventRow, type EventType, type Store, type UserRow, type UserSummary } from './store.js';

const PAGE_SIZE = 50;
const CSV_LIMIT = 100_000;
const DAY = 24 * 3600_000;

const ACTIONS = {
  disable: {
    title: 'Turn this account off',
    explain: 'Every device is signed out, and the account cannot sign in or sync until an admin turns it on again. Its synced data stays on the server.',
    button: 'Turn off',
    done: 'The account is turned off.',
    event: 'admin-disable',
  },
  enable: {
    title: 'Turn this account on',
    explain: 'The account can sign in and sync again.',
    button: 'Turn on',
    done: 'The account is turned on again.',
    event: 'admin-enable',
  },
  signout: {
    title: 'Sign out every device',
    explain: 'Every device of this account is signed out of sync and has to sign in again. Nothing is deleted.',
    button: 'Sign out every device',
    done: 'Every device is signed out.',
    event: 'admin-signout',
  },
  'delete-data': {
    title: 'Delete the synced data',
    explain: 'The encrypted package is deleted from the server, for good. The account stays, and the next upload starts afresh. Nothing on the user’s computers changes.',
    button: 'Delete the synced data',
    done: 'The synced data is deleted.',
    event: 'admin-delete-data',
  },
} as const satisfies Record<string, { title: string; explain: string; button: string; done: string; event: EventType }>;
type Action = keyof typeof ACTIONS;
const isAction = (value: string): value is Action => Object.hasOwn(ACTIONS, value);

class PageError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Signed {
  email: string;
  session: AdminSessionRow;
}

export interface AdminOptions {
  store: Store;
  files: PackageFiles;
  config: Pick<SyncConfig, 'maxUsers' | 'maxBytes' | 'maxTotalBytes' | 'logDays'>;
  now: () => number;
}

const cookieName = (req: Request) => (req.secure ? '__Host-aochat-sync-admin' : 'aochat-sync-admin');

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** Forms that change something must come from the dashboard's own pages. */
function sameOrigin(req: Request): boolean {
  const self = `${req.protocol}://${req.get('host')}`;
  const origin = req.get('origin');
  if (origin) return origin === self;
  if (req.get('sec-fetch-site')) return req.get('sec-fetch-site') === 'same-origin';
  try {
    return new URL(req.get('referer') ?? '').origin === self;
  } catch {
    return false;
  }
}

const text = (value: unknown, max = 200): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const pageOf = (value: unknown): number => Math.min(Math.max(Number.parseInt(text(value, 6), 10) || 1, 1), 100_000);
/** The start of a day given as YYYY-MM-DD, in UTC. */
const dayStart = (value: string): number | undefined => (/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) ? Date.parse(`${value}T00:00:00Z`) : undefined);

function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

function syncState(u: Pick<UserSummary, 'disabled_at' | 'sessions'>): Html {
  if (u.disabled_at !== null) return html`<span class="tag disabled">Turned off</span>`;
  return u.sessions > 0 ? html`<span class="tag on">On · ${u.sessions} signed in</span>` : html`<span class="tag off">Off</span>`;
}

export function adminRouter({ store, files, config, now }: AdminOptions): Router {
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 20 });
  const loginLimit = new RateLimiter(10, 15 * 60_000);
  // Requests per address to any dashboard page: plenty for a person, few for a script.
  // Sign-in also counts tries per address (loginLimit) and per admin (the lock).
  const limit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new PageError(429, 'Too many requests. Please wait a minute and try again.')),
  });

  router.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    });
    next();
  });

  const page = (res: Response, title: string, body: Html, signed: Signed | null, active = '', status = 200) => {
    const nav = signed
      ? html`<nav>
          <a href="/admin/" class="${active === 'accounts' ? 'on' : ''}">Accounts</a>
          <a href="/admin/activity" class="${active === 'activity' ? 'on' : ''}">Activity</a>
          <a href="/admin/password" class="${active === 'password' ? 'on' : ''}">Password</a>
          <form method="post" action="/admin/logout">
            <input type="hidden" name="csrf" value="${signed.session.csrf}" />
            <button class="plain" type="submit">Sign out ${signed.email}</button>
          </form>
        </nav>`
      : '';
    res
      .status(status)
      .type('html')
      .send(
        html`<!doctype html>
          <html lang="en">
            <head>
              <meta charset="utf-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1" />
              <meta name="robots" content="noindex" />
              <title>${title} · AOChat sync admin</title>
              <link rel="stylesheet" href="/admin/style.css" />
            </head>
            <body>
              ${signed ? html`<header><strong>AOChat sync · Admin</strong>${nav}</header>` : ''}
              <main>${body}</main>
            </body>
          </html>`.value,
      );
  };

  const signedIn = (req: Request): Signed | null => {
    const token = readCookie(req, cookieName(req));
    const session = token ? store.adminSession(tokenHash(token), now()) : undefined;
    if (!session || !store.admin(session.email)) return null;
    return { email: session.email, session };
  };

  /** Pages for admins: others go to the sign-in page. */
  const view = (fn: (req: Request, res: Response, signed: Signed) => void) => (req: Request, res: Response) => {
    const signed = signedIn(req);
    if (!signed) {
      res.redirect(303, '/admin/login');
      return;
    }
    fn(req, res, signed);
  };

  /** Forms that change something: an admin, from the dashboard's own page, with the session's form token. */
  const change = (fn: (req: Request, res: Response, signed: Signed) => Promise<void> | void) => async (req: Request, res: Response) => {
    const signed = signedIn(req);
    const csrf = text((req.body as Record<string, unknown> | undefined)?.csrf, 100);
    const valid = signed && csrf.length === signed.session.csrf.length && crypto.timingSafeEqual(Buffer.from(csrf), Buffer.from(signed.session.csrf));
    if (!signed || !sameOrigin(req) || !valid) throw new PageError(403, 'This form has expired. Go back, reload the page and try again.');
    await fn(req, res, signed);
  };

  const log = (req: Request, signed: Signed | null, type: EventType, user: Pick<UserRow, 'id' | 'email'> | null, detail: string | null = null) =>
    store.log({ type, user, ip: req.ip ?? null, actor: signed?.email ?? null, detail }, now());

  router.get('/style.css', limit, (_req, res) => {
    res.type('css').send(STYLE);
  });

  // ---- Signing in --------------------------------------------------------------

  const loginPage = (res: Response, error = '', status = 200) =>
    page(
      res,
      'Sign in',
      html`<form class="login" method="post" action="/admin/login">
        <h1>AOChat sync admin</h1>
        ${error ? html`<div class="note error">${error}</div>` : ''}
        <label>Email <input name="email" type="email" autocomplete="username" required autofocus /></label>
        <label>Password <input name="password" type="password" autocomplete="current-password" required /></label>
        <button type="submit">Sign in</button>
      </form>`,
      null,
      '',
      status,
    );

  router.get('/login', limit, (req, res) => {
    if (signedIn(req)) res.redirect(303, '/admin/');
    else loginPage(res);
  });

  router.post('/login', limit, form, async (req, res) => {
    if (!sameOrigin(req)) throw new PageError(403, 'Sign in from the sign-in page.');
    const wait = loginLimit.hit(`ip:${req.ip}`, now());
    if (wait) {
      res.set('Retry-After', String(wait));
      loginPage(res, 'Too many tries. Please wait a while and try again.', 429);
      return;
    }
    const body = req.body as Record<string, unknown>;
    const email = text(body.email, 254).toLowerCase();
    const password = text(body.password, 1024);
    const admin = email ? store.admin(email) : undefined;
    if (admin && admin.locked_until > now()) {
      store.log({ type: 'admin-login-failed', actor: admin.email, ip: req.ip ?? null, detail: 'Locked after too many wrong tries' }, now());
      loginPage(res, 'Too many wrong tries. Please wait 15 minutes and try again.', 429);
      return;
    }
    if (!(await verifyPassword(password, admin?.password_hash))) {
      if (admin) store.adminFailed(admin.email, now());
      store.log({ type: 'admin-login-failed', actor: admin?.email ?? null, ip: req.ip ?? null, detail: admin ? 'Wrong password' : 'Not an admin' }, now());
      loginPage(res, 'Wrong email or password.', 401);
      return;
    }
    store.adminSucceeded(admin!.email, now());
    const { token, hash } = newToken();
    store.createAdminSession(admin!.email, hash, crypto.randomBytes(24).toString('base64url'), now());
    store.log({ type: 'admin-login', actor: admin!.email, ip: req.ip ?? null }, now());
    res.append('Set-Cookie', `${cookieName(req)}=${token}; Path=/; HttpOnly; SameSite=Strict${req.secure ? '; Secure' : ''}`);
    res.redirect(303, '/admin/');
  });

  router.post(
    '/logout',
    limit,
    form,
    change((req, res, signed) => {
      store.deleteAdminSession(signed.session.token_hash);
      store.log({ type: 'admin-logout', actor: signed.email, ip: req.ip ?? null }, now());
      res.append('Set-Cookie', `${cookieName(req)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${req.secure ? '; Secure' : ''}`);
      res.redirect(303, '/admin/login');
    }),
  );

  // ---- Accounts ----------------------------------------------------------------

  const privacy = html`<div class="note">
    Synced data is encrypted on each person’s computer with keys made from their password. This dashboard shows accounts and activity only: it cannot show
    or decrypt anything they synced.
  </div>`;

  router.get(
    '/',
    limit,
    view((req, res, signed) => {
      const q = text(req.query.q, 254);
      const pageNo = pageOf(req.query.page);
      const t = now();
      const stats = store.stats(t);
      const { rows, total } = store.listUsers(q, PAGE_SIZE, (pageNo - 1) * PAGE_SIZE, t);
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const stat = (value: unknown, label: string) => html`<div class="stat"><b>${value}</b><span>${label}</span></div>`;
      page(
        res,
        'Accounts',
        html`<h1>Accounts</h1>
          ${privacy}
          <div class="stats">
            ${stat(`${stats.users} / ${config.maxUsers}`, 'Accounts / limit')} ${stat(stats.synced, 'With synced data')}
            ${stat(stats.signedIn, 'Signed in on a device')} ${stat(stats.disabled, 'Turned off')}
            ${stat(`${bytes(stats.bytes)}`, `Storage used of ${bytes(config.maxTotalBytes)}`)} ${stat(stats.signups7d, 'Sign-ups, last 7 days')}
            ${stat(stats.failed24h, 'Failed sign-ins, last 24 hours')}
          </div>
          <form class="filters" method="get" action="/admin/">
            <label>Email <input name="q" value="${q}" placeholder="Part of an email" /></label>
            <button type="submit">Search</button>
            ${q ? html`<a class="button secondary" href="/admin/">Show all</a>` : ''}
          </form>
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Signed up</th>
                <th>Last upload</th>
                <th>Last download</th>
                <th>Storage</th>
                <th>Devices</th>
                <th>Last seen</th>
                <th>Sync</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length
                ? rows.map(
                    (u) =>
                      html`<tr>
                        <td><a href="/admin/users/${u.id}">${u.email}</a></td>
                        <td>${when(u.created_at)}</td>
                        <td>${when(u.package_at)}</td>
                        <td>${when(u.download_at)}</td>
                        <td class="num">${bytes(u.package_size)}</td>
                        <td class="num">${u.devices}</td>
                        <td>${when(u.last_seen)}</td>
                        <td>${syncState(u)}</td>
                      </tr>`,
                  )
                : html`<tr>
                    <td colspan="8" class="muted">${q ? 'No account matches.' : 'No accounts yet.'}</td>
                  </tr>`}
            </tbody>
          </table>
          <div class="pages">
            ${pageNo > 1 ? html`<a href="/admin/${query({ q, page: pageNo - 1 })}">← Newer</a>` : ''}
            <span class="muted">Page ${pageNo} of ${pages} · ${total} accounts</span>
            ${pageNo < pages ? html`<a href="/admin/${query({ q, page: pageNo + 1 })}">Older →</a>` : ''}
          </div>`,
        signed,
        'accounts',
      );
    }),
  );

  const userOr404 = (id: unknown): UserRow => {
    const user = typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? store.user(id) : undefined;
    if (!user) throw new PageError(404, 'There is no such account. It may have been deleted.');
    return user;
  };

  router.get(
    '/users/:id',
    limit,
    view((req, res, signed) => {
      const u = userOr404(req.params.id);
      const t = now();
      const devices = store.devices(u.id, t);
      const sessions = new Set(devices.filter((d) => d.signed_in > 0).map((d) => d.id)).size;
      const recent = store.events({ user: u.id }, 20).rows;
      const done = text(req.query.done, 20);
      const action = (name: Action, danger = false) =>
        html`<a class="button ${danger ? 'danger' : 'secondary'}" href="/admin/users/${u.id}/confirm/${name}">${ACTIONS[name].button}</a>`;
      page(
        res,
        u.email,
        html`<p><a href="/admin/">← Accounts</a></p>
          <h1>${u.email}</h1>
          ${isAction(done) ? html`<div class="note done">${ACTIONS[done].done}</div>` : ''} ${privacy}
          <dl>
            <dt>Sync</dt>
            <dd>${syncState({ disabled_at: u.disabled_at, sessions })}${u.disabled_at ? html` <span class="muted">since ${when(u.disabled_at)}</span>` : ''}</dd>
            <dt>Signed up</dt>
            <dd>${when(u.created_at)}</dd>
            <dt>Storage used</dt>
            <dd>${bytes(u.package_size)}</dd>
            <dt>Last upload</dt>
            <dd>${u.package_at ? html`${when(u.package_at)} <span class="muted">from ${u.package_device_name}</span>` : '–'}</dd>
            <dt>Last download</dt>
            <dd>${when(u.download_at)}</dd>
            <dt>Accounts are on</dt>
            <dd>${u.active_device_name ?? '–'}${u.claim_at ? html` <span class="muted">since the move on ${when(u.claim_at)}</span>` : ''}</dd>
            <dt>Account ID</dt>
            <dd class="muted">${u.id}</dd>
          </dl>
          <h2>Actions</h2>
          <div class="actions">
            ${u.disabled_at ? action('enable') : action('disable', true)} ${sessions ? action('signout') : ''}
            ${u.package_size !== null ? action('delete-data', true) : ''}
          </div>
          <h2>Devices</h2>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Platform</th>
                <th>First seen</th>
                <th>Last seen</th>
                <th>Signed in</th>
              </tr>
            </thead>
            <tbody>
              ${devices.length
                ? devices.map(
                    (d) =>
                      html`<tr>
                        <td>${d.name}${d.id === u.active_device_id ? html` <span class="tag on">has the accounts</span>` : ''}</td>
                        <td>${d.platform ?? '–'}</td>
                        <td>${when(d.first_seen)}</td>
                        <td>${when(d.last_seen)}</td>
                        <td>${d.signed_in ? 'Yes' : 'No'}</td>
                      </tr>`,
                  )
                : html`<tr>
                    <td colspan="5" class="muted">No devices.</td>
                  </tr>`}
            </tbody>
          </table>
          <h2>Recent activity</h2>
          ${eventTable(recent, false)}
          <p><a href="/admin/activity${query({ user: u.id })}">All activity of this account →</a></p>`,
        signed,
        'accounts',
      );
    }),
  );

  router.get(
    '/users/:id/confirm/:action',
    limit,
    view((req, res, signed) => {
      const u = userOr404(req.params.id);
      const name = String(req.params.action);
      if (!isAction(name)) throw new PageError(404, 'There is no such action.');
      const a = ACTIONS[name];
      page(
        res,
        a.title,
        html`<p><a href="/admin/users/${u.id}">← ${u.email}</a></p>
          <h1>${a.title}?</h1>
          <form class="stack" method="post" action="/admin/users/${u.id}/${name}">
            <p><strong>${u.email}</strong></p>
            <p>${a.explain}</p>
            <p class="muted">This is recorded in the activity log, with your email.</p>
            <input type="hidden" name="csrf" value="${signed.session.csrf}" />
            <div class="actions">
              <button class="${name === 'enable' || name === 'signout' ? '' : 'danger'}" type="submit">${a.button}</button>
              <a class="button secondary" href="/admin/users/${u.id}">Cancel</a>
            </div>
          </form>`,
        signed,
        'accounts',
      );
    }),
  );

  router.post(
    '/users/:id/:action',
    limit,
    form,
    change((req, res, signed) => {
      const u = userOr404(req.params.id);
      const name = String(req.params.action);
      if (!isAction(name)) throw new PageError(404, 'There is no such action.');
      let detail: string | null = null;
      if (name === 'disable') store.setDisabled(u.id, now());
      else if (name === 'enable') store.setDisabled(u.id, null);
      else if (name === 'signout') detail = `${store.deleteSessions(u.id)} sessions`;
      else {
        detail = u.package_size !== null ? `${u.package_size} bytes` : null;
        files.remove(u.id);
        store.clearPackage(u.id, now());
      }
      log(req, signed, ACTIONS[name].event, u, detail);
      res.redirect(303, `/admin/users/${u.id}${query({ done: name })}`);
    }),
  );

  // ---- Activity ----------------------------------------------------------------

  const filterOf = (req: Request): { filter: EventFilter; values: Record<string, string> } => {
    const values = { user: text(req.query.user, 254), type: text(req.query.type, 40), from: text(req.query.from, 10), to: text(req.query.to, 10) };
    const to = dayStart(values.to);
    return {
      filter: {
        user: values.user || undefined,
        type: Object.hasOwn(EVENT_TYPES, values.type) ? values.type : undefined,
        from: dayStart(values.from),
        to: to === undefined ? undefined : to + DAY,
      },
      values,
    };
  };

  function eventTable(rows: EventRow[], withAccount = true): Html {
    return html`<table>
      <thead>
        <tr>
          <th>Time</th>
          <th>Event</th>
          ${withAccount ? html`<th>Account</th>` : ''}
          <th>Device</th>
          <th>IP address</th>
          <th>By</th>
          <th>Details</th>
        </tr>
      </thead>
      <tbody>
        ${rows.length
          ? rows.map(
              (e) =>
                html`<tr>
                  <td>${when(e.at, true)}</td>
                  <td>${EVENT_TYPES[e.type] ?? e.type}</td>
                  ${withAccount ? html`<td>${e.user_id ? html`<a href="/admin/users/${e.user_id}">${e.email}</a>` : (e.email ?? html`<span class="muted">–</span>`)}</td>` : ''}
                  <td>${e.device_name ?? '–'}</td>
                  <td>${e.ip ?? '–'}</td>
                  <td>${e.actor ?? ''}</td>
                  <td class="muted">${e.detail ?? ''}</td>
                </tr>`,
            )
          : html`<tr>
              <td colspan="${withAccount ? 7 : 6}" class="muted">Nothing recorded.</td>
            </tr>`}
      </tbody>
    </table>`;
  }

  router.get(
    '/activity',
    limit,
    view((req, res, signed) => {
      const { filter, values } = filterOf(req);
      const pageNo = pageOf(req.query.page);
      const { rows, total } = store.events(filter, PAGE_SIZE, (pageNo - 1) * PAGE_SIZE);
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      page(
        res,
        'Activity',
        html`<h1>Activity</h1>
          <div class="note">
            Sign-ins, uploads, downloads, moves, changes and admin actions, with the time, the device and the IP address. Entries are deleted automatically
            after ${config.logDays} days. Times are in UTC.
          </div>
          <form class="filters" method="get" action="/admin/activity">
            <label>Account <input name="user" value="${values.user}" placeholder="Part of an email" /></label>
            <label
              >Event
              <select name="type">
                <option value="">All events</option>
                ${Object.entries(EVENT_TYPES).map(([id, label]) => html`<option value="${id}" ${values.type === id ? html`selected` : ''}>${label}</option>`)}
              </select></label
            >
            <label>From <input type="date" name="from" value="${values.from}" /></label>
            <label>To <input type="date" name="to" value="${values.to}" /></label>
            <button type="submit">Show</button>
            <a class="button secondary" href="/admin/activity.csv${query(values)}">Download CSV</a>
          </form>
          ${eventTable(rows)}
          <div class="pages">
            ${pageNo > 1 ? html`<a href="/admin/activity${query({ ...values, page: pageNo - 1 })}">← Newer</a>` : ''}
            <span class="muted">Page ${pageNo} of ${pages} · ${total} entries</span>
            ${pageNo < pages ? html`<a href="/admin/activity${query({ ...values, page: pageNo + 1 })}">Older →</a>` : ''}
          </div>`,
        signed,
        'activity',
      );
    }),
  );

  router.get(
    '/activity.csv',
    limit,
    view((req, res, signed) => {
      const { filter, values } = filterOf(req);
      const { rows } = store.events(filter, CSV_LIMIT);
      log(req, signed, 'admin-export', null, `${rows.length} entries${Object.values(values).some(Boolean) ? `, filtered by ${query(values).slice(1)}` : ''}`);
      const head = ['time', 'type', 'event', 'email', 'account_id', 'device', 'device_id', 'ip', 'by', 'details'];
      const lines = rows.map((e) =>
        [new Date(e.at).toISOString(), e.type, EVENT_TYPES[e.type] ?? e.type, e.email, e.user_id, e.device_name, e.device_id, e.ip, e.actor, e.detail].map(csvCell).join(','),
      );
      res.set('Content-Disposition', `attachment; filename="aochat-sync-activity-${new Date(now()).toISOString().slice(0, 10)}.csv"`);
      res.type('text/csv').send(`${[head.join(','), ...lines].join('\r\n')}\r\n`);
    }),
  );

  // ---- The admin's own password -------------------------------------------------

  const passwordPage = (res: Response, signed: Signed, message: Html | '' = '', status = 200) =>
    page(
      res,
      'Password',
      html`<h1>Your password</h1>
        ${message}
        <form class="stack" method="post" action="/admin/password">
          <input type="hidden" name="csrf" value="${signed.session.csrf}" />
          <label>Current password <input name="current" type="password" autocomplete="current-password" required /></label>
          <label>New password <input name="next" type="password" autocomplete="new-password" minlength="12" required /></label>
          <label>New password again <input name="again" type="password" autocomplete="new-password" minlength="12" required /></label>
          <div><button type="submit">Change the password</button></div>
          <p class="muted">Your other sessions are signed out.</p>
        </form>`,
      signed,
      'password',
      status,
    );

  router.get(
    '/password',
    limit,
    view((req, res, signed) => passwordPage(res, signed, req.query.done ? html`<div class="note done">Your password is changed.</div>` : '')),
  );

  router.post(
    '/password',
    limit,
    form,
    change(async (req, res, signed) => {
      const body = req.body as Record<string, unknown>;
      const next = text(body.next, 1024);
      const admin = store.admin(signed.email)!;
      const problem = next !== text(body.again, 1024) ? 'The new passwords are not the same.' : syncPasswordProblem(next);
      if (problem) {
        passwordPage(res, signed, html`<div class="note error">${problem}</div>`, 400);
        return;
      }
      if (loginLimit.hit(`ip:${req.ip}`, now()) || !(await verifyPassword(text(body.current, 1024), admin.password_hash))) {
        store.adminFailed(admin.email, now());
        passwordPage(res, signed, html`<div class="note error">The current password is wrong.</div>`, 401);
        return;
      }
      store.setAdminPassword(admin.email, await hashPassword(next), signed.session.token_hash);
      log(req, signed, 'admin-password', null);
      res.redirect(303, '/admin/password?done=1');
    }),
  );

  router.use(limit, (_req, _res, next) => next(new PageError(404, 'There is no such page.')));
  router.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const known = err instanceof PageError ? err : null;
    // A form that is too large or malformed comes from express.urlencoded().
    const status = known?.status ?? ((err as { type?: string; status?: number }).type ? ((err as { status?: number }).status ?? 400) : 500);
    if (!known && status >= 500) console.error(err);
    const message = known?.message ?? (status < 500 ? 'The request was not understood.' : 'Something went wrong. Please try again.');
    page(res, 'Problem', html`<h1>${status === 404 ? 'Not found' : 'That did not work'}</h1><div class="note error">${message}</div><p><a href="/admin/">Accounts</a></p>`, signedIn(req), '', status);
  });
  return router;
}

/** For the server command: adds an admin, or gives one a new password. Returns the password, which is shown once. */
export async function setAdmin(store: Store, email: string, now: number): Promise<{ password: string; added: boolean }> {
  const password = newPassword();
  const hash = await hashPassword(password);
  const added = !store.admin(email);
  if (added) store.addAdmin(email, hash, now);
  else store.setAdminPassword(email, hash);
  store.log({ type: added ? 'admin-added' : 'admin-reset', actor: '(server command)', detail: email }, now);
  return { password, added };
}
