/**
 * Encrypted sync: the desktop app moves its accounts to another computer through an AOChat
 * sync server. Everything is encrypted on the computer with a key made from the sync password;
 * the server stores only ciphertext and never sees the password or the key.
 *
 * Binary values (salts, keys, wrapped keys, proofs) travel as base64.
 */

/** The sync server the desktop app uses unless the user sets another one. */
export const SYNC_DEFAULT_SERVER = 'https://sync.aochat.nexstrides.org';
/** Every route of the sync service starts with this. */
export const SYNC_API = '/api/sync';

/** How the password becomes a key on the user's computer (memory-hard). Stored per account. */
export interface SyncKdf {
  name: 'scrypt';
  /** Cost: a power of two. */
  N: number;
  r: number;
  p: number;
}
/** 128 MiB of memory per try. */
export const SYNC_KDF: SyncKdf = { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 };
/** What the server accepts, so a client cannot store settings that make the key weak or unusable. */
export const SYNC_KDF_LIMITS = { minN: 2 ** 15, maxN: 2 ** 20, r: 8, maxP: 4 } as const;

/** Bytes of a salt, a key or a key that is sent to the server to sign in. */
export const SYNC_KEY_BYTES = 32;
export const SYNC_SALT_BYTES = 16;

/** Sync passwords need at least this many characters, and more variety when they are short. */
export const SYNC_PASSWORD_MIN = 12;

/**
 * What is wrong with a password for sync, or null. The password protects every sign-in in the
 * package, so it has to be hard to guess: 12 characters with three kinds of characters, or a
 * passphrase of 20 characters or more.
 */
export function syncPasswordProblem(password: string): string | null {
  if (password.length < SYNC_PASSWORD_MIN) return `Use at least ${SYNC_PASSWORD_MIN} characters.`;
  if (password.length >= 20) return /^(.)\1*$/.test(password) ? 'Use more than one character.' : null;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter((re) => re.test(password)).length;
  if (kinds < 3) return 'Mix lowercase and capital letters, digits and symbols (three of the four), or use 20 characters or more.';
  return null;
}

/** A computer that uses sync. The id is made once per installation; the name is the computer's. */
export interface SyncDevice {
  id: string;
  name: string;
  /** The operating system, as Node.js names it (win32, darwin, linux). Shown to the server's admins. */
  platform?: string;
}

export interface SyncPreloginRequest {
  email: string;
}
/** The salt and settings to make the key from the password. Unknown emails get made-up ones that look the same. */
export interface SyncPreloginResponse {
  salt: string;
  kdf: SyncKdf;
}

export interface SyncSignupRequest {
  email: string;
  salt: string;
  kdf: SyncKdf;
  /** Made from the password, separately from the encryption key: proves the password to the server. */
  authKey: string;
  /** The key that encrypts the packages, encrypted with the key made from the password. */
  wrappedKey: string;
  /** The same for the recovery code. */
  recovery: { authKey: string; wrappedKey: string };
  device: SyncDevice;
}

export interface SyncLoginRequest {
  email: string;
  authKey: string;
  device: SyncDevice;
}

export interface SyncRecoverRequest {
  email: string;
  /** Made from the recovery code. */
  authKey: string;
  device: SyncDevice;
}

/** A signed-in session. wrappedKey is the package key, encrypted with the password's key (or the recovery code's, after recovery). */
export interface SyncSessionResponse {
  token: string;
  wrappedKey: string;
}

/** Sets a new password. Needs the current one, unless the session came from the recovery code a moment ago. */
export interface SyncPasswordRequest {
  currentAuthKey?: string;
  salt: string;
  kdf: SyncKdf;
  authKey: string;
  wrappedKey: string;
}

/** Deleting the account and its package needs the password again. */
export interface SyncDeleteRequest {
  authKey: string;
}

export interface SyncPackageInfo {
  size: number;
  sha256: string;
  uploadedAt: number;
  device: SyncDevice;
}

/**
 * A computer that restored the package says it has the accounts now. The proof is an HMAC that
 * only holders of the package key can make, so the other computer can trust it, not the server.
 * It names the package that was restored: the computer that uploaded that package signs out.
 */
export interface SyncClaim {
  device: SyncDevice;
  at: number;
  /** The restored package's SHA-256. */
  sha256: string;
  proof: string;
}

/** What a computer sends after it restored the package. The server takes it only for its newest package. */
export interface SyncClaimRequest {
  at: number;
  sha256: string;
  proof: string;
}

export interface SyncStatus {
  email: string;
  package: SyncPackageInfo | null;
  /** The computer that has the accounts: the one that uploaded first, or restored last. */
  active: SyncDevice | null;
  claim: SyncClaim | null;
  /** The largest package the server takes. */
  maxBytes: number;
}

/** Why the server refused. */
export type SyncErrorCode =
  | 'bad-request'
  | 'unauthorized'
  | 'wrong-password'
  | 'exists'
  | 'signup-closed'
  | 'rate-limited'
  | 'moved'
  | 'too-large'
  | 'full'
  | 'not-found'
  | 'disabled'
  | 'changed'
  | 'unavailable';

export interface SyncErrorBody {
  error: string;
  code: SyncErrorCode;
  /** Seconds to wait, with rate-limited. */
  retryAfter?: number;
  /** With moved: the computer that has the accounts now. */
  active?: SyncDevice;
}

/** Text the HMAC in a claim covers. */
export function syncClaimMessage(deviceId: string, at: number, sha256: string): string {
  return `aochat-sync/claim/v2|${deviceId}|${at}|${sha256}`;
}

// ---- What the desktop app's Settings show ---------------------------------------

export interface SyncProgress {
  step: 'packing' | 'uploading' | 'downloading' | 'unpacking';
  done: number;
  total: number;
}

export interface SyncView {
  /** False when this computer cannot keep keys safely (no system key store): sync is then off. */
  available: boolean;
  server: string;
  defaultServer: string;
  device: SyncDevice;
  /** The sync account this computer is signed in to. */
  account: { email: string } | null;
  /** What the server said at the last check; null before one, or when it could not be reached. */
  remote: { package: SyncPackageInfo | null; active: SyncDevice | null; maxBytes: number; checkedAt: number } | null;
  /** The package this computer's accounts came from or went into, by SHA-256. */
  holding: string | null;
  /** Packed at the last start and not uploaded yet. */
  outbox: { size: number; at: number } | null;
  /** The accounts moved to another computer and were signed out here. */
  movedTo: { name: string; at: number } | null;
  /** The accounts were restored here from another computer. */
  restored: { from: string; at: number } | null;
  progress: SyncProgress | null;
  /** The last thing that went wrong in the background. */
  problem: string | null;
}

export type SyncResult = { ok: true; recoveryCode?: string } | { ok: false; error: string };
