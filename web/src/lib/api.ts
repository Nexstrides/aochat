import type {
  AccountDTO,
  AccountIcon,
  AuthConfigDTO,
  PinProfileDTO,
  SessionDTO,
  UserDTO,
  ChatDTO,
  ContactDTO,
  LoginSessionDTO,
  MessageDTO,
  Platform,
  PlatformInfo,
  UserSettings,
} from '@aochat/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Called when any request comes back 401, so the app can show the sign-in screen. */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.();
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') search.set(k, String(v));
  const s = search.toString();
  return s ? `?${s}` : '';
}

export const authApi = {
  config: () => request<AuthConfigDTO>('GET', '/api/auth/config'),
  me: () => request<{ user: UserDTO }>('GET', '/api/auth/me'),
  session: () => request<{ user: UserDTO | null }>('GET', '/api/auth/session'),
  signup: (body: { name: string; email: string; password: string }) =>
    request<{ user: UserDTO }>('POST', '/api/auth/signup', body),
  login: (body: { email: string; password: string }) => request<{ user: UserDTO }>('POST', '/api/auth/login', body),
  /** People who can sign in with a PIN. Fails outside the desktop app. */
  pins: () => request<PinProfileDTO[]>('GET', '/api/auth/pin'),
  pinLogin: (body: { userId: string; pin: string }) => request<{ user: UserDTO }>('POST', '/api/auth/pin/login', body),
  setPin: (body: { password: string; pin: string }) => request<PinProfileDTO[]>('PUT', '/api/auth/pin', body),
  updatePin: (body: { atStart: boolean }) => request<PinProfileDTO[]>('PATCH', '/api/auth/pin', body),
  removePin: () => request<PinProfileDTO[]>('DELETE', '/api/auth/pin'),
  logout: () => request<void>('POST', '/api/auth/logout'),
  updateProfile: (body: { name: string }) => request<{ user: UserDTO }>('PATCH', '/api/auth/me', body),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    request<{ ok: true }>('POST', '/api/auth/password', body),
  sessions: () => request<SessionDTO[]>('GET', '/api/auth/sessions'),
  revokeSession: (id: string) => request<void>('DELETE', `/api/auth/sessions/${id}`),
  revokeOtherSessions: () => request<{ revoked: number }>('POST', '/api/auth/sessions/revoke-others'),
  deleteAccount: (password: string) => request<void>('DELETE', '/api/auth/me', { password }),
};

export const api = {
  platforms: () => request<PlatformInfo[]>('GET', '/api/platforms'),

  accounts: () => request<AccountDTO[]>('GET', '/api/accounts'),
  addWebAccount: (input: { platform: Platform; url?: string; name?: string; enabled?: boolean }) => request<AccountDTO>('POST', '/api/accounts/web', input),
  webNotification: (id: string, body: { title: string; body: string }) =>
    request<ChatDTO>('POST', `/api/accounts/${id}/notifications`, body),
  markAccountRead: (id: string) => request<void>('POST', `/api/accounts/${id}/read`),
  updateAccount: (id: string, patch: { displayName?: string | null; color?: string | null; icon?: AccountIcon; enabled?: boolean }) =>
    request<AccountDTO>('PATCH', `/api/accounts/${id}`, patch),
  removeAccount: (id: string) => request<void>('DELETE', `/api/accounts/${id}`),
  /** Put the accounts in this order in the sidebar. Accounts left out keep their order and come last. */
  reorderAccounts: (ids: string[]) => request<AccountDTO[]>('PUT', '/api/accounts/order', { ids }),
  reconnectAccount: (id: string) => request<void>('POST', `/api/accounts/${id}/reconnect`),
  syncAccount: (id: string) => request<void>('POST', `/api/accounts/${id}/sync`),

  beginLogin: (platform: Platform) => request<LoginSessionDTO>('POST', '/api/logins', { platform }),
  submitLogin: (loginId: string, values: Record<string, string>) =>
    request<LoginSessionDTO>('POST', `/api/logins/${loginId}`, { values }),
  cancelLogin: (loginId: string) => request<void>('DELETE', `/api/logins/${loginId}`),

  chats: (params: { filter?: 'all' | 'unread' | 'archived'; accountId?: string } = {}) =>
    request<ChatDTO[]>('GET', `/api/chats${qs({ ...params, limit: 1000 })}`),
  updateChat: (id: string, patch: { pinned?: boolean; muted?: boolean; archived?: boolean }) =>
    request<ChatDTO>('PATCH', `/api/chats/${id}`, patch),
  markRead: (id: string) => request<ChatDTO>('POST', `/api/chats/${id}/read`),
  messages: (chatId: string, params: { before?: string; limit?: number } = {}) =>
    request<{ messages: MessageDTO[]; source: 'live' | 'cache' }>('GET', `/api/chats/${chatId}/messages${qs(params)}`),
  send: (chatId: string, body: { text: string; replyToId?: string }) =>
    request<MessageDTO>('POST', `/api/chats/${chatId}/messages`, body),

  contacts: (params: { q?: string; platform?: Platform; accountId?: string; tag?: string; favorite?: boolean } = {}) =>
    request<ContactDTO[]>('GET', `/api/contacts${qs(params)}`),
  contactTags: () => request<string[]>('GET', '/api/contacts/tags'),
  syncContacts: (accountId?: string) =>
    request<{ synced: number; failed: string[] }>('POST', '/api/contacts/sync', { accountId }),
  updateContact: (id: string, patch: { notes?: string; tags?: string[]; favorite?: boolean }) =>
    request<ContactDTO>('PATCH', `/api/contacts/${id}`, patch),
  openContactChat: (id: string) => request<ChatDTO>('POST', `/api/contacts/${id}/chat`),

  settings: () => request<UserSettings>('GET', '/api/settings'),
  saveSettings: (settings: UserSettings) => request<UserSettings>('PUT', '/api/settings', settings),
};

export const urls = {
  accountAvatar: (accountId: string) => `/api/accounts/${accountId}/avatar`,
  chatAvatar: (chatId: string) => `/api/chats/${chatId}/avatar`,
  contactAvatar: (contactId: string) => `/api/contacts/${contactId}/avatar`,
  media: (chatId: string, messageId: string) => `/api/chats/${chatId}/messages/${messageId}/media`,
};
