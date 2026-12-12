import crypto from 'node:crypto';
import { newId } from '../crypto.js';
import type { DB } from '../db/index.js';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: number;
  updated_at: number;
}

export interface SessionRow {
  id: string;
  token_hash: string;
  user_id: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
  user_agent: string | null;
  ip: string | null;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  createdAt: number;
}

export interface PublicSession {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  userAgent: string | null;
  ip: string | null;
  current: boolean;
}

/** User id that owned workspace data before sign-in existed (milestone 1). */
export const LEGACY_USER_ID = 'local';

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, name: row.name, createdAt: row.created_at };
}

export class AuthStore {
  constructor(private readonly db: DB) {}

  countUsers(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as { n: number }).n;
  }

  findUserByEmail(email: string): UserRow | undefined {
    return this.db.prepare(`SELECT * FROM users WHERE email = ?`).get(email.trim()) as UserRow | undefined;
  }

  getUser(id: string): UserRow | undefined {
    return this.db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRow | undefined;
  }

  createUser(input: { email: string; name: string; passwordHash: string }): UserRow {
    const now = Date.now();
    const id = newId();
    this.db
      .prepare(`INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, input.email.trim().toLowerCase(), input.name.trim(), input.passwordHash, now, now);
    return this.getUser(id)!;
  }

  updateUser(id: string, patch: { name?: string; passwordHash?: string }): void {
    if (patch.name !== undefined) this.db.prepare(`UPDATE users SET name = ?, updated_at = ? WHERE id = ?`).run(patch.name.trim(), Date.now(), id);
    if (patch.passwordHash !== undefined) {
      this.db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(patch.passwordHash, Date.now(), id);
    }
  }

  deleteUser(id: string): void {
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM settings WHERE user_id = ?`).run(id);
      this.db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
    })();
  }

  /** Move data created before sign-in existed to the first real user. Returns true if anything moved. */
  claimLegacyData(userId: string): boolean {
    let moved = 0;
    this.db.transaction(() => {
      moved += this.db.prepare(`UPDATE accounts SET user_id = ? WHERE user_id = ?`).run(userId, LEGACY_USER_ID).changes;
      moved += this.db.prepare(`UPDATE settings SET user_id = ? WHERE user_id = ?`).run(userId, LEGACY_USER_ID).changes;
    })();
    return moved > 0;
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  createSession(userId: string, ttlMs: number, meta: { userAgent?: string | null; ip?: string | null }): { token: string; session: SessionRow } {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at, last_seen_at, user_agent, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, hashToken(token), userId, now, now + ttlMs, now, meta.userAgent?.slice(0, 300) ?? null, meta.ip ?? null);
    return { token, session: this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as SessionRow };
  }

  /** Resolve a session token, sliding its expiry. Returns undefined if missing or expired. */
  resolveSession(token: string, ttlMs: number): { session: SessionRow; user: UserRow } | undefined {
    const session = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(hashToken(token)) as SessionRow | undefined;
    if (!session) return undefined;
    const now = Date.now();
    if (session.expires_at <= now) {
      this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(session.id);
      return undefined;
    }
    const user = this.getUser(session.user_id);
    if (!user) return undefined;
    if (now - session.last_seen_at > TOUCH_INTERVAL_MS) {
      this.db.prepare(`UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?`).run(now, now + ttlMs, session.id);
    }
    return { session, user };
  }

  listSessions(userId: string, currentId: string | null): PublicSession[] {
    const rows = this.db
      .prepare(`SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC`)
      .all(userId, Date.now()) as SessionRow[];
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      userAgent: r.user_agent,
      ip: r.ip,
      current: r.id === currentId,
    }));
  }

  deleteSession(id: string, userId?: string): boolean {
    const res = userId
      ? this.db.prepare(`DELETE FROM sessions WHERE id = ? AND user_id = ?`).run(id, userId)
      : this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  /** Delete every session of a user except one. Returns the removed session ids. */
  deleteOtherSessions(userId: string, keepId: string | null): string[] {
    const rows = this.db
      .prepare(`DELETE FROM sessions WHERE user_id = ? AND id <> COALESCE(?, '') RETURNING id`)
      .all(userId, keepId) as { id: string }[];
    return rows.map((r) => r.id);
  }

  purgeExpired(): void {
    this.db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(Date.now());
  }
}
