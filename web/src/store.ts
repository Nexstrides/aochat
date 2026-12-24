import {
  DEFAULT_SETTINGS,
  messagePreview,
  type AccountDTO,
  type AddressCheck,
  type ChatDTO,
  type LoginSessionDTO,
  type MessageDTO,
  type NewMessageEvent,
  type Platform,
  type PlatformInfo,
  type ProxySettings,
  type UserDTO,
  type UserSettings,
  type WebNotification,
  type WebViewState,
  webAppOf,
} from '@aochat/shared';
import { create } from 'zustand';
import { api, ApiError, authApi } from './lib/api';
import { desktop } from './lib/desktop';
import { isDnd, playChime, showDesktop } from './lib/notify';
import { inOrder, moveTo } from './lib/order';
import { connectSocket, type AppSocket } from './lib/socket';

export interface MessagesState {
  items: MessageDTO[];
  loading: boolean;
  hasMore: boolean;
  loaded: boolean;
  error: string | null;
  source: 'live' | 'cache' | null;
}

export interface Toast {
  id: string;
  kind: 'message' | 'error' | 'info';
  title: string;
  body?: string;
  chatId?: string;
}

/** The items of the Settings page. PIN, proxy, sync and desktop exist only in the desktop app. */
export type SettingsSection = 'appearance' | 'notifications' | 'shortcuts' | 'pin' | 'proxy' | 'sync' | 'desktop' | 'about';

export type Dialog =
  /** In the desktop app, accounts sign in through the browser unless a platform is given here. */
  | { type: 'addAccount'; platform?: Platform }
  | { type: 'account'; accountId: string }
  /** A page over the whole workspace rather than a dialog: going to a chat or an account closes it. */
  | { type: 'settings'; section?: SettingsSection }
  | { type: 'profile' }
  | null;

export type ChatFilter = 'all' | 'unread' | 'archived';

const PAGE = 50;

const emptyMessages = (): MessagesState => ({
  items: [],
  loading: false,
  hasMore: true,
  loaded: false,
  error: null,
  source: null,
});

interface AppState {
  /** Signed-in workspace user; null when signed out. */
  user: UserDTO | null;
  ready: boolean;
  online: boolean;
  platforms: PlatformInfo[];
  accounts: AccountDTO[];
  chats: Record<string, ChatDTO>;
  messages: Record<string, MessagesState>;
  drafts: Record<string, string>;
  replyTo: Record<string, MessageDTO | null>;
  view: 'chats' | 'contacts';
  scope: string;
  filter: ChatFilter;
  search: string;
  activeChatId: string | null;
  /** Unread count of the active chat at the moment it was opened (for the "new messages" divider). */
  openedUnread: number;
  settings: UserSettings;
  toasts: Toast[];
  dialog: Dialog;
  login: LoginSessionDTO | null;
  /** Live state of browser-based accounts, reported by the desktop app. */
  webStates: Record<string, WebViewState>;
  /** The last address check of each browser-based account, and whether one is running now. */
  addresses: Record<string, { check: AddressCheck | null; checking: boolean }>;

  init(): Promise<void>;
  teardown(): void;
  setUser(user: UserDTO | null): void;
  signOut(): Promise<void>;
  /** The server no longer accepts our session (signed out elsewhere, expired, password changed). */
  sessionEnded(): void;
  refreshChats(): Promise<void>;
  setView(view: 'chats' | 'contacts'): void;
  setScope(scope: string): void;
  setFilter(filter: ChatFilter): void;
  setSearch(search: string): void;
  openChat(chatId: string | null): void;
  loadMessages(chatId: string, older?: boolean): Promise<void>;
  send(chatId: string, text: string): Promise<void>;
  retry(chatId: string, pendingId: string): Promise<void>;
  setDraft(chatId: string, text: string): void;
  setReplyTo(chatId: string, message: MessageDTO | null): void;
  markRead(chatId: string): void;
  updateChat(chatId: string, patch: { pinned?: boolean; muted?: boolean; archived?: boolean }): Promise<void>;
  setDialog(dialog: Dialog): void;
  setLogin(login: LoginSessionDTO | null): void;
  /** Add an account that signs in on the app's own page, and open it. Resolves to an error message, or null. */
  addWebAccount(input: { platform: Platform; url?: string; name?: string }, proxy?: ProxySettings | null): Promise<string | null>;
  setWebState(state: WebViewState): void;
  replaceWebStates(states: WebViewState[]): void;
  receiveWebNotification(n: WebNotification): Promise<void>;
  /** Clear the unread marks of an account whose web app does not report its own count. */
  settleWebUnread(accountId: string): void;
  upsertAccount(account: AccountDTO): void;
  removeAccountLocal(id: string): void;
  /** Move an account to a new place in the sidebar, counted from 0, and keep it there. */
  moveAccount(id: string, index: number): Promise<void>;
  /** Show the accounts in the order another window chose. */
  applyAccountOrder(ids: string[]): void;
  /** Find out which address a running browser-based account connects from (desktop app only). */
  checkAddress(accountId: string): Promise<void>;
  /** Check every running browser-based account, a few at a time. */
  checkAllAddresses(): Promise<void>;
  /** Drop the address checks of these accounts, or of all, once their proxy changed. */
  forgetAddresses(accountIds?: string[]): void;
  saveSettings(settings: UserSettings): Promise<void>;
  toast(t: Omit<Toast, 'id'>): void;
  dismissToast(id: string): void;
  reportError(err: unknown): void;
}

let socket: AppSocket | null = null;
const readTimers = new Map<string, number>();
/** The web notification behind each chat row, so opening the row opens that conversation. */
const webNotificationIds = new Map<string, string>();
/** When each browser-based account last raised an alert of its own. */
const lastWebAlert = new Map<string, number>();

function isVisible(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

function sortMessages(items: MessageDTO[]): MessageDTO[] {
  return items.sort((a, b) => a.timestamp - b.timestamp || a.externalId.length - b.externalId.length || (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0));
}

/** Merge messages into a list, replacing by id, keeping time order. */
function mergeMessages(existing: MessageDTO[], incoming: MessageDTO[]): MessageDTO[] {
  const map = new Map(existing.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return sortMessages([...map.values()]);
}

/** Everything that belongs to one signed-in workspace; cleared on sign-out. */
const workspaceDefaults = () => ({
  ready: false,
  online: false,
  platforms: [] as PlatformInfo[],
  accounts: [] as AccountDTO[],
  chats: {} as Record<string, ChatDTO>,
  messages: {} as Record<string, MessagesState>,
  drafts: {} as Record<string, string>,
  replyTo: {} as Record<string, MessageDTO | null>,
  view: 'chats' as const,
  scope: 'all',
  filter: 'all' as ChatFilter,
  search: '',
  activeChatId: null as string | null,
  openedUnread: 0,
  settings: DEFAULT_SETTINGS,
  toasts: [] as Toast[],
  dialog: null as Dialog,
  login: null as LoginSessionDTO | null,
  webStates: {} as Record<string, WebViewState>,
  addresses: {} as Record<string, { check: AddressCheck | null; checking: boolean }>,
});

export const useApp = create<AppState>()((set, get) => ({
  user: null,
  ...workspaceDefaults(),

  async init() {
    const [platforms, accounts, settings] = await Promise.all([api.platforms(), api.accounts(), api.settings()]);
    set({ platforms, accounts, settings, drafts: loadDrafts() });
    await get().refreshChats();
    set({ ready: true });

    socket?.disconnect();
    socket = connectSocket();
    socket.on('connect', () => {
      const wasOffline = !get().online;
      set({ online: true });
      // Catch up on anything missed while disconnected.
      if (wasOffline && get().ready) {
        void api.accounts().then((a) => set({ accounts: a }));
        void get().refreshChats();
        const active = get().activeChatId;
        if (active) void get().loadMessages(active);
      }
    });
    socket.on('disconnect', (reason) => {
      set({ online: false });
      // The server closes sockets whose session was signed out.
      if (reason === 'io server disconnect') void checkSession();
    });
    socket.on('connect_error', (err) => {
      if (err.message === 'unauthorized') void checkSession();
    });
    socket.on('account:updated', (a) => get().upsertAccount(a));
    socket.on('account:removed', ({ id }) => get().removeAccountLocal(id));
    socket.on('accounts:reordered', ({ ids }) => get().applyAccountOrder(ids));
    socket.on('chats:synced', () => void get().refreshChats());
    socket.on('chat:updated', (chat) => set((s) => ({ chats: { ...s.chats, [chat.id]: chat } })));
    socket.on('message:new', (e) => handleNewMessage(e));
    socket.on('message:updated', (m) =>
      set((s) => {
        const list = s.messages[m.chatId];
        if (!list) return {};
        return { messages: { ...s.messages, [m.chatId]: { ...list, items: mergeMessages(list.items, [m]) } } };
      }),
    );
    socket.on('message:deleted', ({ chatId, ids }) =>
      set((s) => {
        const list = s.messages[chatId];
        if (!list) return {};
        const drop = new Set(ids);
        return { messages: { ...s.messages, [chatId]: { ...list, items: list.items.filter((m) => !drop.has(m.id)) } } };
      }),
    );
    socket.on('login:update', (login) => {
      if (get().login?.loginId === login.loginId) set({ login });
    });
  },

  teardown() {
    socket?.disconnect();
    socket = null;
  },

  setUser(user) {
    set({ user });
  },

  async signOut() {
    await authApi.logout().catch(() => undefined);
    get().sessionEnded();
  },

  sessionEnded() {
    get().teardown();
    for (const t of readTimers.values()) window.clearTimeout(t);
    readTimers.clear();
    webNotificationIds.clear();
    set({ user: null, ...workspaceDefaults() });
  },

  async refreshChats() {
    const [active, archived] = await Promise.all([api.chats({ filter: 'all' }), api.chats({ filter: 'archived' })]);
    const chats: Record<string, ChatDTO> = {};
    for (const c of [...active, ...archived]) chats[c.id] = c;
    set({ chats });
  },

  setView(view) {
    set({ view, ...leaveSettings(get().dialog) });
  },

  setScope(scope) {
    set({ scope, view: 'chats', ...leaveSettings(get().dialog) });
  },

  setFilter(filter) {
    set({ filter });
  },

  setSearch(search) {
    set({ search });
  },

  openChat(chatId) {
    const { accounts, chats, scope } = get();
    const chat = chatId ? chats[chatId] : undefined;
    if (chat) set(leaveSettings(get().dialog));
    const account = chat && accounts.find((a) => a.id === chat.accountId);
    if (chat && account?.kind === 'web') {
      // The conversation itself lives in the chat app's page.
      set({ scope: account.id, view: 'chats' });
      const notificationId = webNotificationIds.get(chat.id);
      if (desktop && notificationId) desktop.web.openNotification(account.id, notificationId);
      if (chat.unreadCount > 0) get().markRead(chat.id);
      return;
    }
    // A browser-based account fills the window, so step back to the inbox to show another chat.
    if (chat && accounts.find((a) => a.id === scope)?.kind === 'web') set({ scope: 'all' });
    set({ activeChatId: chatId, view: 'chats', openedUnread: chatId ? (get().chats[chatId]?.unreadCount ?? 0) : 0 });
    if (!chatId) return;
    // Always fetch the newest page: it fills an empty chat or refreshes a cached one.
    void get().loadMessages(chatId);
    if ((get().chats[chatId]?.unreadCount ?? 0) > 0) get().markRead(chatId);
  },

  async loadMessages(chatId, older = false) {
    const current = get().messages[chatId] ?? emptyMessages();
    if (current.loading || (older && !current.hasMore)) return;
    const before = older ? current.items.find((m) => !m.id.startsWith('pending-'))?.id : undefined;
    set((s) => ({ messages: { ...s.messages, [chatId]: { ...current, loading: true, error: null } } }));
    try {
      const { messages, source } = await api.messages(chatId, { before, limit: PAGE });
      set((s) => {
        const prev = s.messages[chatId] ?? emptyMessages();
        return {
          messages: {
            ...s.messages,
            [chatId]: {
              items: mergeMessages(prev.items, messages),
              loading: false,
              loaded: true,
              error: null,
              source,
              hasMore: older || !prev.loaded ? messages.length >= PAGE : prev.hasMore,
            },
          },
        };
      });
    } catch (err) {
      set((s) => ({
        messages: {
          ...s.messages,
          [chatId]: { ...(s.messages[chatId] ?? emptyMessages()), loading: false, error: (err as Error).message },
        },
      }));
    }
  },

  async send(chatId, text) {
    const body = text.trim();
    if (!body) return;
    const replyTo = get().replyTo[chatId] ?? null;
    const pendingId = `pending-${crypto.randomUUID()}`;
    const pending: MessageDTO = {
      id: pendingId,
      chatId,
      externalId: pendingId,
      senderId: null,
      senderName: null,
      text: body,
      outgoing: true,
      timestamp: Date.now(),
      editedAt: null,
      status: 'pending',
      kind: 'text',
      media: null,
      replyTo: replyTo ? { externalId: replyTo.externalId, senderName: replyTo.outgoing ? 'You' : replyTo.senderName, text: messagePreview(replyTo) } : null,
    };
    set((s) => {
      const list = s.messages[chatId] ?? { ...emptyMessages(), loaded: true };
      return {
        messages: { ...s.messages, [chatId]: { ...list, items: [...list.items, pending] } },
        drafts: { ...s.drafts, [chatId]: '' },
        replyTo: { ...s.replyTo, [chatId]: null },
      };
    });
    await deliver(chatId, pendingId, body, replyTo?.id);
  },

  async retry(chatId, pendingId) {
    const pending = get().messages[chatId]?.items.find((m) => m.id === pendingId);
    if (!pending) return;
    set((s) => {
      const list = s.messages[chatId]!;
      return {
        messages: {
          ...s.messages,
          [chatId]: { ...list, items: list.items.map((m) => (m.id === pendingId ? { ...m, status: 'pending' } : m)) },
        },
      };
    });
    await deliver(chatId, pendingId, pending.text);
  },

  setDraft(chatId, text) {
    set((s) => ({ drafts: { ...s.drafts, [chatId]: text } }));
    saveDrafts();
  },

  setReplyTo(chatId, message) {
    set((s) => ({ replyTo: { ...s.replyTo, [chatId]: message } }));
  },

  markRead(chatId) {
    // Optimistic: clear the badge now, debounce the request.
    set((s) => {
      const chat = s.chats[chatId];
      return chat ? { chats: { ...s.chats, [chatId]: { ...chat, unreadCount: 0 } } } : {};
    });
    window.clearTimeout(readTimers.get(chatId));
    readTimers.set(
      chatId,
      window.setTimeout(() => {
        readTimers.delete(chatId);
        api.markRead(chatId).catch(() => undefined);
      }, 400),
    );
  },

  async updateChat(chatId, patch) {
    try {
      const chat = await api.updateChat(chatId, patch);
      set((s) => ({ chats: { ...s.chats, [chat.id]: chat } }));
    } catch (err) {
      get().reportError(err);
    }
  },

  setDialog(dialog) {
    set({ dialog });
  },

  setLogin(login) {
    set({ login });
  },

  async addWebAccount(input, proxy) {
    try {
      // With a proxy the account stays off until the proxy is in place, so it never connects without it.
      let account = await api.addWebAccount(proxy ? { ...input, enabled: false } : input);
      if (proxy) {
        const problem = await desktop!.web.setProxy(account.id, proxy).catch(() => 'The proxy could not be saved. Please try again.');
        if (problem) {
          await api.removeAccount(account.id);
          return problem;
        }
        account = await api.updateAccount(account.id, { enabled: true });
      }
      get().upsertAccount(account);
      set({ dialog: null });
      get().setScope(account.id);
      const app = webAppOf(account);
      if (app?.alerts) get().toast({ kind: 'info', title: `To get alerts from ${app.name}`, body: app.alerts });
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  },

  setWebState(state) {
    const prev = get().webStates[state.accountId];
    set((s) => ({ webStates: { ...s.webStates, [state.accountId]: state } }));
    const hadUnread = prev && ((prev.unread ?? 0) > 0 || prev.attention);
    // The user caught up inside the app, so the inbox rows are read too.
    if (hadUnread && state.unread === 0 && !state.attention) clearWebUnread(state.accountId);
    if (prev && prev.unread !== null && (state.unread ?? 0) > prev.unread) mailArrived(state.accountId, state.unread! - prev.unread);
  },

  replaceWebStates(states) {
    set({ webStates: Object.fromEntries(states.map((s) => [s.accountId, s])) });
  },

  async receiveWebNotification(n) {
    lastWebAlert.set(n.accountId, Date.now());
    try {
      // The server files it and answers with a realtime event, which raises the alert.
      const chat = await api.webNotification(n.accountId, { title: n.title, body: n.body });
      webNotificationIds.set(chat.id, n.notificationId);
    } catch {
      // The account was just removed or turned off, or the server is restarting.
    }
  },

  settleWebUnread(accountId) {
    const state = get().webStates[accountId];
    if (!state || state.unread === null) clearWebUnread(accountId);
  },

  upsertAccount(account) {
    set((s) => {
      const idx = s.accounts.findIndex((a) => a.id === account.id);
      const accounts = idx >= 0 ? s.accounts.map((a) => (a.id === account.id ? account : a)) : [...s.accounts, account];
      return { accounts };
    });
  },

  async moveAccount(id, index) {
    const before = get().accounts.map((a) => a.id);
    const ids = moveTo(before, id, index);
    if (ids.every((x, i) => x === before[i])) return;
    // Show it at once; the server tells every other window.
    get().applyAccountOrder(ids);
    try {
      await api.reorderAccounts(ids);
    } catch (err) {
      get().reportError(err);
      // Show what the server has instead.
      void api.accounts().then((a) => set({ accounts: a }), () => undefined);
    }
  },

  applyAccountOrder(ids) {
    set((s) => ({ accounts: inOrder(s.accounts, ids) }));
  },

  async checkAddress(accountId) {
    if (!desktop || get().addresses[accountId]?.checking) return;
    const mark = (entry: { check?: AddressCheck | null; checking: boolean }) =>
      set((s) => ({ addresses: { ...s.addresses, [accountId]: { check: s.addresses[accountId]?.check ?? null, ...entry } } }));
    mark({ checking: true });
    try {
      mark({ check: await desktop.web.checkAddress(accountId), checking: false });
    } catch (err) {
      mark({ checking: false });
      get().reportError(err);
    }
  },

  forgetAddresses(accountIds) {
    // A check still running keeps its place: it reports the route it found.
    const keep = (id: string, a: { checking: boolean }) => a.checking || (accountIds !== undefined && !accountIds.includes(id));
    set((s) => ({ addresses: Object.fromEntries(Object.entries(s.addresses).filter(([id, a]) => keep(id, a))) }));
  },

  async checkAllAddresses() {
    const ids = get()
      .accounts.filter((a) => a.kind === 'web' && a.enabled)
      .map((a) => a.id);
    const next = () => ids.shift();
    const worker = async () => {
      for (let id = next(); id; id = next()) await get().checkAddress(id);
    };
    await Promise.all([worker(), worker(), worker()]);
  },

  removeAccountLocal(id) {
    if (get().accounts.find((a) => a.id === id)?.kind === 'web') void desktop?.web.forget(id);
    set((s) => {
      const chats = Object.fromEntries(Object.entries(s.chats).filter(([, c]) => c.accountId !== id));
      const activeGone = s.activeChatId && !chats[s.activeChatId];
      return {
        accounts: s.accounts.filter((a) => a.id !== id),
        chats,
        scope: s.scope === id ? 'all' : s.scope,
        activeChatId: activeGone ? null : s.activeChatId,
        dialog: s.dialog?.type === 'account' && s.dialog.accountId === id ? null : s.dialog,
      };
    });
  },

  async saveSettings(settings) {
    const prev = get().settings;
    set({ settings });
    try {
      set({ settings: await api.saveSettings(settings) });
    } catch (err) {
      set({ settings: prev });
      get().reportError(err);
    }
  },

  toast(t) {
    if (desktop && webAppOnScreen()) {
      // A web app's page covers the corner where pop-ups appear.
      desktop.notify({ title: t.title, body: t.body ?? '', chatId: t.chatId });
      return;
    }
    const id = crypto.randomUUID();
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...t, id }] }));
    window.setTimeout(() => get().dismissToast(id), t.kind === 'error' ? 7000 : 5000);
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  reportError(err) {
    const message = err instanceof ApiError || err instanceof Error ? err.message : String(err);
    get().toast({ kind: 'error', title: 'Something went wrong', body: message });
  },
}));

// ---- Drafts are kept per user in this browser, so a reload does not lose them ----

function draftsKey(): string | null {
  const user = useApp.getState().user;
  return user ? `aochat:drafts:${user.id}` : null;
}

function loadDrafts(): Record<string, string> {
  const key = draftsKey();
  if (!key) return {};
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

let draftTimer: number | undefined;
function saveDrafts(): void {
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    const key = draftsKey();
    if (!key) return;
    const drafts = Object.fromEntries(Object.entries(useApp.getState().drafts).filter(([, v]) => v.trim()));
    try {
      localStorage.setItem(key, JSON.stringify(drafts));
    } catch {
      // Storage full or blocked: drafts simply stay in memory.
    }
  }, 400);
}

/** Confirm with the server whether our session still exists; sign out locally if not. */
async function checkSession(): Promise<void> {
  try {
    const { user } = await authApi.session();
    if (!user && useApp.getState().user) useApp.getState().sessionEnded();
  } catch {
    // Server unreachable: keep the workspace and let the socket reconnect.
  }
}

async function deliver(chatId: string, pendingId: string, text: string, replyToId?: string): Promise<void> {
  const { setState } = useApp;
  try {
    const sent = await api.send(chatId, { text, replyToId });
    setState((s) => {
      const list = s.messages[chatId];
      if (!list) return {};
      const without = list.items.filter((m) => m.id !== pendingId);
      return { messages: { ...s.messages, [chatId]: { ...list, items: mergeMessages(without, [sent]) } } };
    });
  } catch (err) {
    setState((s) => {
      const list = s.messages[chatId];
      if (!list) return {};
      return {
        messages: {
          ...s.messages,
          [chatId]: { ...list, items: list.items.map((m) => (m.id === pendingId ? { ...m, status: 'failed' } : m)) },
        },
      };
    });
    useApp.getState().reportError(err);
  }
}

/** The Settings page covers the chats, so going to a chat or an account leaves it. */
function leaveSettings(dialog: Dialog): { dialog?: null } {
  return dialog?.type === 'settings' ? { dialog: null } : {};
}

/** Whether a chat app's own page currently fills the workspace. */
export function webAppOnScreen(): boolean {
  const { accounts, scope, view } = useApp.getState();
  return view === 'chats' && accounts.find((a) => a.id === scope)?.kind === 'web';
}

/** Mail sites often raise no alerts until asked to, so a growing unread count raises one instead. */
function mailArrived(accountId: string, added: number): void {
  const account = useApp.getState().accounts.find((a) => a.id === accountId);
  if (!desktop || !account || webAppOf(account)?.kind !== 'mail') return;
  const bridge = desktop;
  window.setTimeout(() => {
    const { settings, accounts } = useApp.getState();
    const { notifications } = settings;
    if (!notifications.enabled || !notifications.desktop || isDnd(notifications)) return;
    if (!accounts.some((a) => a.id === accountId && a.enabled) || Date.now() - (lastWebAlert.get(accountId) ?? 0) < 10_000) return;
    bridge.notify({ title: account.displayName, body: added === 1 ? 'New email' : `${added} new emails`, accountId });
  }, 3000);
}

function clearWebUnread(accountId: string): void {
  const unread = Object.values(useApp.getState().chats).some((c) => c.accountId === accountId && c.unreadCount > 0);
  if (unread) void api.markAccountRead(accountId).catch(() => undefined);
}

function handleNewMessage({ message, chat, notify }: NewMessageEvent): void {
  const state = useApp.getState();
  const isActive = state.activeChatId === chat.id;

  useApp.setState((s) => {
    const next: Partial<AppState> = { chats: { ...s.chats, [chat.id]: chat } };
    const list = s.messages[chat.id];
    if (list?.loaded) {
      let items = list.items;
      if (message.outgoing) {
        // Replace the optimistic copy if the realtime event wins the race with the HTTP response.
        const pendingIdx = items.findIndex((m) => m.status === 'pending' && m.text === message.text);
        if (pendingIdx >= 0) items = items.filter((_, i) => i !== pendingIdx);
      }
      next.messages = { ...s.messages, [chat.id]: { ...list, items: mergeMessages(items, [message]) } };
    }
    return next;
  });

  if (message.outgoing) return;
  const visibleHere = isActive && state.view === 'chats' && isVisible() && !webAppOnScreen();
  if (visibleHere) {
    state.markRead(chat.id);
    return;
  }
  if (!notify) return;

  const { notifications } = state.settings;
  if (!notifications.enabled || isDnd(notifications)) return;
  const account = state.accounts.find((a) => a.id === chat.accountId);
  const title = chat.type === 'private' ? chat.title : `${message.senderName ?? 'Someone'} · ${chat.title}`;
  const body = notifications.showPreview ? messagePreview(message) || 'New message' : 'New message';
  const label = account ? `${account.displayName}` : undefined;

  const toastBody = label ? `${body}\n${label}` : body;
  if (desktop) {
    // Either a pop-up in the workspace or a system notification, whichever the user can see.
    if (document.hasFocus() && !webAppOnScreen()) state.toast({ kind: 'message', title, body: toastBody, chatId: chat.id });
    else if (notifications.desktop) desktop.notify({ title, body: toastBody, chatId: chat.id });
    // Web apps play their own sounds.
    if (notifications.sound && account?.kind !== 'web') playChime();
    return;
  }

  state.toast({ kind: 'message', title, body: toastBody, chatId: chat.id });
  if (notifications.sound) playChime();
  if (notifications.desktop && document.visibilityState !== 'visible') {
    showDesktop(title, body, chat.id, () => useApp.getState().openChat(chat.id));
  }
}

// ---- Selectors ------------------------------------------------------------

export function selectVisibleChats(
  s: Pick<AppState, 'chats' | 'accounts' | 'scope' | 'filter' | 'search'>,
): ChatDTO[] {
  const q = s.search.trim().toLowerCase();
  const enabled = new Set(s.accounts.filter((a) => a.enabled).map((a) => a.id));
  return Object.values(s.chats)
    .filter((c) => enabled.has(c.accountId))
    .filter((c) => s.scope === 'all' || c.accountId === s.scope)
    .filter((c) => (s.filter === 'archived' ? c.archived : !c.archived))
    .filter((c) => s.filter !== 'unread' || c.unreadCount > 0)
    .filter((c) => !q || c.title.toLowerCase().includes(q))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0) || a.title.localeCompare(b.title),
    );
}

export function unreadTotal(chats: Record<string, ChatDTO>, accountId?: string): number {
  let n = 0;
  for (const c of Object.values(chats)) {
    if (c.muted || c.archived) continue;
    if (accountId && c.accountId !== accountId) continue;
    n += c.unreadCount;
  }
  return n;
}

export interface Unread {
  count: number;
  /** Something is unread but the app gives no number. */
  attention: boolean;
}

type UnreadState = Pick<AppState, 'chats' | 'webStates' | 'scope' | 'view'>;

/** Unread badge of one account. Web apps know their own count better than the inbox does. */
export function accountUnread(s: UnreadState, account: AccountDTO): Unread {
  const listed = unreadTotal(s.chats, account.id);
  if (account.kind !== 'web') return { count: listed, attention: false };
  const web = s.webStates[account.id];
  if (!web || web.unread === null) {
    // While its page is open the app shows what is unread itself.
    const open = s.scope === account.id && s.view === 'chats';
    return { count: open ? 0 : listed, attention: false };
  }
  if (web.unread > 0) return { count: web.unread, attention: false };
  return { count: web.attention ? listed : 0, attention: web.attention };
}

export function totalUnread(s: UnreadState & Pick<AppState, 'accounts'>): Unread {
  const all = s.accounts.filter((a) => a.enabled).map((a) => accountUnread(s, a));
  return { count: all.reduce((n, u) => n + u.count, 0), attention: all.some((u) => u.attention) };
}

// Development aid: inspect state from the browser console.
if (import.meta.env.DEV) (window as unknown as { __aochat: typeof useApp }).__aochat = useApp;
