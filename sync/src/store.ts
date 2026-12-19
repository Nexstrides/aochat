import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import type { SyncClaim, SyncDevice, SyncKdf, SyncPackageInfo } from '@aochat/shared';

export type DB = Database.Database;

const MIGRATIONS = [
  // 1: accounts and their sessions. Everything about a package except its bytes, which are a file.
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL,
    kdf TEXT NOT NULL,
    auth_hash TEXT NOT NULL,
    wrapped_key TEXT NOT NULL,
    recovery_hash TEXT NOT NULL,
    recovery_key TEXT NOT NULL,
    active_device_id TEXT,
    active_device_name TEXT,
    claim_at INTEGER,
    claim_proof TEXT,
    package_size INTEGER,
    package_sha256 TEXT,
    package_at INTEGER,
    package_device_id TEXT,
    package_device_name TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    via_recovery INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  `,
  // 2: the admin dashboard. Devices, the activity log, accounts an admin turned off, and the admins.
  `
  ALTER TABLE users ADD COLUMN disabled_at INTEGER;
  ALTER TABLE users ADD COLUMN download_at INTEGER;
  CREATE TABLE devices (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    platform TEXT,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  );
  -- Only ever added to, and emptied of entries older than SYNC_LOG_DAYS. It keeps the email,
  -- because entries stay until then even when the account is deleted.
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    user_id TEXT,
    email TEXT,
    device_id TEXT,
    device_name TEXT,
    ip TEXT,
    actor TEXT,
    detail TEXT
  );
  CREATE INDEX events_at ON events(at);
  CREATE INDEX events_user ON events(user_id, at);
  CREATE INDEX events_type ON events(type, at);
  CREATE TABLE admins (
    email TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );
  CREATE TABLE admin_sessions (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL REFERENCES admins(email) ON DELETE CASCADE,
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );
  `,
  // 3: a move names the package that was restored.
  `
  ALTER TABLE users ADD COLUMN claim_sha256 TEXT;
  `,
];

export function openDatabase(file: string): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]!);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
  return db;
}

export interface UserRow {
  id: string;
  email: string;
  salt: string;
  kdf: string;
  auth_hash: string;
  wrapped_key: string;
  recovery_hash: string;
  recovery_key: string;
  active_device_id: string | null;
  active_device_name: string | null;
  claim_at: number | null;
  claim_proof: string | null;
  claim_sha256: string | null;
  package_size: number | null;
  package_sha256: string | null;
  package_at: number | null;
  package_device_id: string | null;
  package_device_name: string | null;
  failures: number;
  locked_until: number;
  created_at: number;
  updated_at: number;
  disabled_at: number | null;
  download_at: number | null;
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  device_id: string;
  device_name: string;
  via_recovery: number;
  created_at: number;
  last_used_at: number;
  expires_at: number;
}

export interface DeviceRow {
  user_id: string;
  id: string;
  name: string;
  platform: string | null;
  first_seen: number;
  last_seen: number;
}

/** What the activity log records. */
export const EVENT_TYPES = {
  signup: 'Signed up',
  login: 'Signed in',
  'login-failed': 'Sign-in failed',
  recover: 'Signed in with the recovery code',
  'recover-failed': 'Recovery code failed',
  logout: 'Signed out',
  password: 'Changed the password',
  upload: 'Uploaded',
  'upload-refused': 'Upload refused',
  download: 'Downloaded',
  move: 'Moved to a new computer',
  'delete-account': 'Deleted the account',
  'admin-login': 'Admin signed in',
  'admin-login-failed': 'Admin sign-in failed',
  'admin-logout': 'Admin signed out',
  'admin-password': 'Admin changed their password',
  'admin-disable': 'Admin turned the account off',
  'admin-enable': 'Admin turned the account on',
  'admin-signout': 'Admin signed out every device',
  'admin-delete-data': 'Admin deleted the synced data',
  'admin-export': 'Admin exported the activity',
  'admin-added': 'Admin added',
  'admin-reset': 'Admin password reset',
  'admin-removed': 'Admin removed',
} as const;
export type EventType = keyof typeof EVENT_TYPES;

export interface EventRow {
  id: number;
  at: number;
  type: EventType;
  user_id: string | null;
  email: string | null;
  device_id: string | null;
  device_name: string | null;
  ip: string | null;
  actor: string | null;
  detail: string | null;
}

export interface NewEvent {
  type: EventType;
  user?: { id: string; email: string } | null;
  device?: SyncDevice | null;
  ip?: string | null;
  actor?: string | null;
  detail?: string | null;
}

export interface EventFilter {
  /** Part of an email, or a user's id. */
  user?: string;
  type?: string;
  from?: number;
  to?: number;
}

/** A row of the dashboard's account list. */
export interface UserSummary {
  id: string;
  email: string;
  created_at: number;
  package_size: number | null;
  package_at: number | null;
  download_at: number | null;
  disabled_at: number | null;
  /** Devices signed in now. */
  sessions: number;
  devices: number;
  last_seen: number | null;
}

export interface AdminRow {
  email: string;
  password_hash: string;
  failures: number;
  locked_until: number;
  created_at: number;
  last_login_at: number | null;
}

export interface AdminSessionRow {
  token_hash: string;
  email: string;
  csrf: string;
  created_at: number;
  last_used_at: number;
}

/** Wrong passwords in a row before the account waits LOCK_MS. */
export const MAX_FAILURES = 10;
export const LOCK_MS = 15 * 60_000;
/** Admins get fewer tries. */
export const ADMIN_MAX_FAILURES = 5;
/** An admin session ends after this long without use, and after ADMIN_SESSION_MS at the latest. */
export const ADMIN_IDLE_MS = 2 * 3600_000;
export const ADMIN_SESSION_MS = 12 * 3600_000;
/** A device's last-seen time is written at most this often. */
const SEEN_EVERY_MS = 5 * 60_000;

/** For LIKE: the text matches as typed. */
const likeText = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export class Store {
  constructor(readonly db: DB) {}

  userByEmail(email: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
  }

  user(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  countUsers(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  totalPackageBytes(): number {
    return (this.db.prepare('SELECT COALESCE(SUM(package_size), 0) AS n FROM users').get() as { n: number }).n;
  }

  createUser(input: { email: string; salt: string; kdf: SyncKdf; authHash: string; wrappedKey: string; recoveryHash: string; recoveryKey: string }, now: number): string {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO users (id, email, salt, kdf, auth_hash, wrapped_key, recovery_hash, recovery_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.email, input.salt, JSON.stringify(input.kdf), input.authHash, input.wrappedKey, input.recoveryHash, input.recoveryKey, now, now);
    return id;
  }

  setPassword(userId: string, input: { salt: string; kdf: SyncKdf; authHash: string; wrappedKey: string }, now: number): void {
    this.db
      .prepare('UPDATE users SET salt = ?, kdf = ?, auth_hash = ?, wrapped_key = ?, failures = 0, locked_until = 0, updated_at = ? WHERE id = ?')
      .run(input.salt, JSON.stringify(input.kdf), input.authHash, input.wrappedKey, now, userId);
  }

  /** Counts a wrong password; enough of them in a row lock the account for a while. */
  failed(userId: string, now: number): void {
    this.db
      .prepare(
        `UPDATE users SET failures = failures + 1,
           locked_until = CASE WHEN failures + 1 >= ? THEN ? ELSE locked_until END
         WHERE id = ?`,
      )
      .run(MAX_FAILURES, now + LOCK_MS, userId);
  }

  succeeded(userId: string): void {
    this.db.prepare('UPDATE users SET failures = 0, locked_until = 0 WHERE id = ?').run(userId);
  }

  createSession(userId: string, tokenHash: string, device: SyncDevice, viaRecovery: boolean, now: number, ttlMs: number): void {
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, device_id, device_name, via_recovery, created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(tokenHash, userId, device.id, device.name, viaRecovery ? 1 : 0, now, now, now + ttlMs);
  }

  /** The session for a token that has not expired. Using it keeps it alive for another ttlMs. */
  session(tokenHash: string, now: number, ttlMs: number): SessionRow | undefined {
    const row = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?').get(tokenHash, now) as SessionRow | undefined;
    if (row && now - row.last_used_at > 3600_000) {
      this.db.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?').run(now, now + ttlMs, tokenHash);
    }
    return row;
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  /** Signs out every other computer, after the password changed. */
  keepOnlySession(userId: string, tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, tokenHash);
    this.db.prepare('UPDATE sessions SET via_recovery = 0 WHERE token_hash = ?').run(tokenHash);
  }

  deleteExpiredSessions(now: number): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  }

  /** A new package from a device. The first one to upload becomes the computer that has the accounts. */
  setPackage(userId: string, info: { size: number; sha256: string; device: SyncDevice }, now: number): void {
    this.db
      .prepare(
        `UPDATE users SET package_size = ?, package_sha256 = ?, package_at = ?, package_device_id = ?, package_device_name = ?,
           active_device_id = COALESCE(active_device_id, ?), active_device_name = COALESCE(active_device_name, ?), updated_at = ?
         WHERE id = ?`,
      )
      .run(info.size, info.sha256, now, info.device.id, info.device.name, info.device.id, info.device.name, now, userId);
  }

  setClaim(userId: string, claim: SyncClaim, now: number): void {
    this.db
      .prepare('UPDATE users SET active_device_id = ?, active_device_name = ?, claim_at = ?, claim_proof = ?, claim_sha256 = ?, updated_at = ? WHERE id = ?')
      .run(claim.device.id, claim.device.name, claim.at, claim.proof, claim.sha256, now, userId);
  }

  deleteUser(userId: string): void {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }

  // ---- Devices -------------------------------------------------------------------

  /** A device signed in: adds it, or updates its name and platform. */
  seeDevice(userId: string, device: SyncDevice, now: number): void {
    this.db
      .prepare(
        `INSERT INTO devices (user_id, id, name, platform, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, id) DO UPDATE SET name = excluded.name, platform = COALESCE(excluded.platform, platform), last_seen = excluded.last_seen`,
      )
      .run(userId, device.id, device.name, device.platform ?? null, now, now);
  }

  /** A signed-in device was used. */
  touchDevice(userId: string, deviceId: string, now: number): void {
    this.db.prepare('UPDATE devices SET last_seen = ? WHERE user_id = ? AND id = ? AND last_seen < ?').run(now, userId, deviceId, now - SEEN_EVERY_MS);
  }

  devices(userId: string, now: number): Array<DeviceRow & { signed_in: number }> {
    return this.db
      .prepare(
        `SELECT d.*, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = d.user_id AND s.device_id = d.id AND s.expires_at > ?) AS signed_in
         FROM devices d WHERE d.user_id = ? ORDER BY d.last_seen DESC`,
      )
      .all(now, userId) as Array<DeviceRow & { signed_in: number }>;
  }

  markDownload(userId: string, now: number): void {
    this.db.prepare('UPDATE users SET download_at = ? WHERE id = ?').run(now, userId);
  }

  // ---- What admins change --------------------------------------------------------

  /** Turns an account off (a time) or on again (null). Turning it off signs out every device. */
  setDisabled(userId: string, at: number | null): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(at, userId);
      if (at !== null) this.deleteSessions(userId);
    })();
  }

  deleteSessions(userId: string): number {
    return this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes;
  }

  /** Forgets the package; its file is removed by the caller. The next upload starts afresh. */
  clearPackage(userId: string, now: number): void {
    this.db
      .prepare(
        `UPDATE users SET package_size = NULL, package_sha256 = NULL, package_at = NULL, package_device_id = NULL, package_device_name = NULL,
           active_device_id = NULL, active_device_name = NULL, claim_at = NULL, claim_proof = NULL, claim_sha256 = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, userId);
  }

  // ---- The dashboard's lists -----------------------------------------------------

  listUsers(query: string, limit: number, offset: number, now: number): { rows: UserSummary[]; total: number } {
    const where = query ? 'WHERE u.email LIKE ? ESCAPE \'\\\'' : '';
    const args = query ? [likeText(query.toLowerCase())] : [];
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM users u ${where}`).get(...args) as { n: number }).n;
    const rows = this.db
      .prepare(
        `SELECT u.id, u.email, u.created_at, u.package_size, u.package_at, u.download_at, u.disabled_at,
           (SELECT COUNT(DISTINCT s.device_id) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessions,
           (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id) AS devices,
           (SELECT MAX(d.last_seen) FROM devices d WHERE d.user_id = u.id) AS last_seen
         FROM users u ${where} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(now, ...args, limit, offset) as UserSummary[];
    return { rows, total };
  }

  stats(now: number): { users: number; synced: number; signedIn: number; disabled: number; bytes: number; signups7d: number; failed24h: number } {
    const one = (sql: string, ...args: unknown[]) => (this.db.prepare(sql).get(...args) as { n: number }).n;
    return {
      users: this.countUsers(),
      synced: one('SELECT COUNT(*) AS n FROM users WHERE package_size IS NOT NULL'),
      signedIn: one('SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE expires_at > ?', now),
      disabled: one('SELECT COUNT(*) AS n FROM users WHERE disabled_at IS NOT NULL'),
      bytes: this.totalPackageBytes(),
      signups7d: one('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', now - 7 * 24 * 3600_000),
      failed24h: one("SELECT COUNT(*) AS n FROM events WHERE type IN ('login-failed', 'recover-failed') AND at > ?", now - 24 * 3600_000),
    };
  }

  // ---- The activity log ----------------------------------------------------------

  log(event: NewEvent, now: number): void {
    this.db
      .prepare('INSERT INTO events (at, type, user_id, email, device_id, device_name, ip, actor, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        now,
        event.type,
        event.user?.id ?? null,
        event.user?.email ?? null,
        event.device?.id ?? null,
        event.device?.name ?? null,
        event.ip ?? null,
        event.actor ?? null,
        event.detail ?? null,
      );
  }

  private eventWhere(filter: EventFilter): { sql: string; args: unknown[] } {
    const parts: string[] = [];
    const args: unknown[] = [];
    if (filter.user) {
      parts.push("(user_id = ? OR email LIKE ? ESCAPE '\\')");
      args.push(filter.user, likeText(filter.user.toLowerCase()));
    }
    if (filter.type) {
      parts.push('type = ?');
      args.push(filter.type);
    }
    if (filter.from !== undefined) {
      parts.push('at >= ?');
      args.push(filter.from);
    }
    if (filter.to !== undefined) {
      parts.push('at < ?');
      args.push(filter.to);
    }
    return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
  }

  events(filter: EventFilter, limit: number, offset = 0): { rows: EventRow[]; total: number } {
    const { sql, args } = this.eventWhere(filter);
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM events ${sql}`).get(...args) as { n: number }).n;
    const rows = this.db.prepare(`SELECT * FROM events ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as EventRow[];
    return { rows, total };
  }

  /** Deletes log entries from before this time. Returns how many. */
  purgeEvents(before: number): number {
    return this.db.prepare('DELETE FROM events WHERE at < ?').run(before).changes;
  }

  // ---- Admins --------------------------------------------------------------------

  admin(email: string): AdminRow | undefined {
    return this.db.prepare('SELECT * FROM admins WHERE email = ?').get(email) as AdminRow | undefined;
  }

  admins(): AdminRow[] {
    return this.db.prepare('SELECT * FROM admins ORDER BY email').all() as AdminRow[];
  }

  addAdmin(email: string, passwordHash: string, now: number): void {
    this.db.prepare('INSERT INTO admins (email, password_hash, created_at) VALUES (?, ?, ?)').run(email, passwordHash, now);
  }

  /** Sets a new password and ends the admin's sessions, except the one given. */
  setAdminPassword(email: string, passwordHash: string, keepSession: string | null = null): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE admins SET password_hash = ?, failures = 0, locked_until = 0 WHERE email = ?').run(passwordHash, email);
      this.db.prepare('DELETE FROM admin_sessions WHERE email = ? AND token_hash IS NOT ?').run(email, keepSession);
    })();
  }

  removeAdmin(email: string): boolean {
    return this.db.prepare('DELETE FROM admins WHERE email = ?').run(email).changes > 0;
  }

  adminFailed(email: string, now: number): void {
    this.db
      .prepare(
        `UPDATE admins SET failures = failures + 1,
           locked_until = CASE WHEN failures + 1 >= ? THEN ? ELSE locked_until END
         WHERE email = ?`,
      )
      .run(ADMIN_MAX_FAILURES, now + LOCK_MS, email);
  }

  adminSucceeded(email: string, now: number): void {
    this.db.prepare('UPDATE admins SET failures = 0, locked_until = 0, last_login_at = ? WHERE email = ?').run(now, email);
  }

  createAdminSession(email: string, tokenHash: string, csrf: string, now: number): void {
    this.db.prepare('DELETE FROM admin_sessions WHERE last_used_at <= ? OR created_at <= ?').run(now - ADMIN_IDLE_MS, now - ADMIN_SESSION_MS);
    this.db.prepare('INSERT INTO admin_sessions (token_hash, email, csrf, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(tokenHash, email, csrf, now, now);
  }

  /** The admin session for a token, while it is still valid. Using it keeps it alive. */
  adminSession(tokenHash: string, now: number): AdminSessionRow | undefined {
    const row = this.db
      .prepare('SELECT * FROM admin_sessions WHERE token_hash = ? AND last_used_at > ? AND created_at > ?')
      .get(tokenHash, now - ADMIN_IDLE_MS, now - ADMIN_SESSION_MS) as AdminSessionRow | undefined;
    if (row) this.db.prepare('UPDATE admin_sessions SET last_used_at = ? WHERE token_hash = ?').run(now, tokenHash);
    return row;
  }

  deleteAdminSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
  }

  /** What runs every hour: the log's retention, and sessions that ended. */
  housekeeping(now: number, logDays: number): { events: number } {
    this.deleteExpiredSessions(now);
    this.db.prepare('DELETE FROM admin_sessions WHERE last_used_at <= ? OR created_at <= ?').run(now - ADMIN_IDLE_MS, now - ADMIN_SESSION_MS);
    return { events: this.purgeEvents(now - logDays * 24 * 3600_000) };
  }
}

export function packageInfo(u: UserRow): SyncPackageInfo | null {
  if (u.package_size === null || !u.package_sha256 || u.package_at === null || !u.package_device_id) return null;
  return { size: u.package_size, sha256: u.package_sha256, uploadedAt: u.package_at, device: { id: u.package_device_id, name: u.package_device_name ?? '' } };
}

export function activeDevice(u: UserRow): SyncDevice | null {
  return u.active_device_id ? { id: u.active_device_id, name: u.active_device_name ?? '' } : null;
}

export function claimOf(u: UserRow): SyncClaim | null {
  if (!u.active_device_id || u.claim_at === null || !u.claim_proof || !u.claim_sha256) return null;
  return { device: { id: u.active_device_id, name: u.active_device_name ?? '' }, at: u.claim_at, sha256: u.claim_sha256, proof: u.claim_proof };
}
