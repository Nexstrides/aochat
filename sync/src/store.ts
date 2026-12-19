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
  package_size: number | null;
  package_sha256: string | null;
  package_at: number | null;
  package_device_id: string | null;
  package_device_name: string | null;
  failures: number;
  locked_until: number;
  created_at: number;
  updated_at: number;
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

/** Wrong passwords in a row before the account waits LOCK_MS. */
export const MAX_FAILURES = 10;
export const LOCK_MS = 15 * 60_000;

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
      .prepare('UPDATE users SET active_device_id = ?, active_device_name = ?, claim_at = ?, claim_proof = ?, updated_at = ? WHERE id = ?')
      .run(claim.device.id, claim.device.name, claim.at, claim.proof, now, userId);
  }

  deleteUser(userId: string): void {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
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
  if (!u.active_device_id || u.claim_at === null || !u.claim_proof) return null;
  return { device: { id: u.active_device_id, name: u.active_device_name ?? '' }, at: u.claim_at, proof: u.claim_proof };
}
