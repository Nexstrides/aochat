import type { PinProfileDTO } from '@aochat/shared';
import type { SecretBox } from '../crypto.js';
import type { DB } from '../db/index.js';
import { hashPassword, verifyPassword } from './passwords.js';

/** Wrong PINs in a row before only the password works. A PIN is short, so guessing has to end quickly. */
export const PIN_TRIES = 5;

interface PinRow {
  user_id: string;
  pin: string;
  failures: number;
  at_start: number;
}

export function pinProblem(pin: string): string | null {
  if (!/^\d{4,12}$/.test(pin)) return 'Use 4 to 12 digits.';
  const steps = new Set([...pin].slice(1).map((d, i) => Number(d) - Number(pin[i])));
  // 0000, 1234, 9876
  if (steps.size === 1 && Math.abs([...steps][0]!) <= 1) return 'This PIN is too easy to guess. Mix the digits.';
  return null;
}

/** PINs that stand in for the password on this computer. Hashed, then encrypted with the server's key. */
export class PinStore {
  constructor(
    private readonly db: DB,
    private readonly box: SecretBox,
  ) {}

  list(): PinProfileDTO[] {
    const rows = this.db.prepare(`SELECT p.*, u.name FROM pins p JOIN users u ON u.id = p.user_id ORDER BY u.created_at`).all() as Array<PinRow & { name: string }>;
    return rows.map((r) => ({ userId: r.user_id, name: r.name, blocked: r.failures >= PIN_TRIES, atStart: r.at_start === 1 }));
  }

  async set(userId: string, pin: string): Promise<void> {
    const sealed = this.box.encrypt(await hashPassword(pin));
    this.db
      .prepare(`INSERT INTO pins (user_id, pin) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET pin = excluded.pin, failures = 0`)
      .run(userId, sealed);
  }

  setAtStart(userId: string, atStart: boolean): void {
    this.db.prepare(`UPDATE pins SET at_start = ? WHERE user_id = ?`).run(atStart ? 1 : 0, userId);
  }

  remove(userId: string): void {
    this.db.prepare(`DELETE FROM pins WHERE user_id = ?`).run(userId);
  }

  /** Tries left after a wrong PIN, or true when it is right. Every try counts before it is checked, so many at once gain nothing. */
  async check(userId: string, pin: string): Promise<true | number> {
    const row = this.db
      .prepare(`UPDATE pins SET failures = failures + 1 WHERE user_id = ? AND failures < ? RETURNING *`)
      .get(userId, PIN_TRIES) as PinRow | undefined;
    if (!row) return 0;
    let hash = '';
    try {
      hash = this.box.decrypt<string>(row.pin);
    } catch {
      // Made with a key this computer no longer has: only the password can help.
    }
    if (!(await verifyPassword(pin, hash))) return PIN_TRIES - row.failures;
    this.unblock(userId);
    return true;
  }

  unblock(userId: string): void {
    this.db.prepare(`UPDATE pins SET failures = 0 WHERE user_id = ?`).run(userId);
  }

  /** Sign out everyone who wants to be asked for the PIN at every start. */
  endSessions(): void {
    this.db.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM pins WHERE at_start = 1)`).run();
  }
}
