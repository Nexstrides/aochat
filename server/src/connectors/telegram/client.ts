import { TelegramClient } from 'telegram';
import { Logger, LogLevel } from 'telegram/extensions/Logger.js';
import type { StringSession } from 'telegram/sessions/index.js';

export interface TelegramApiConfig {
  apiId: number | null;
  apiHash: string | null;
}

export function createClient(session: StringSession, apiId: number, apiHash: string): TelegramClient {
  return new TelegramClient(session, apiId, apiHash, {
    connectionRetries: 5,
    autoReconnect: true,
    deviceModel: 'AOChat Workspace',
    appVersion: '0.1.0',
    systemVersion: process.platform,
    baseLogger: new Logger(LogLevel.ERROR),
  });
}

/** Telegram RPC error code such as PHONE_CODE_INVALID, if this is one. */
export function rpcError(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'errorMessage' in err) {
    const msg = (err as { errorMessage?: unknown }).errorMessage;
    if (typeof msg === 'string') return msg;
  }
  return undefined;
}

const AUTH_ERRORS = new Set([
  'AUTH_KEY_UNREGISTERED',
  'AUTH_KEY_INVALID',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'USER_DEACTIVATED',
  'USER_DEACTIVATED_BAN',
]);

export function isAuthError(err: unknown): boolean {
  const code = rpcError(err);
  return code !== undefined && AUTH_ERRORS.has(code);
}
