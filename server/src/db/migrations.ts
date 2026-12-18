/**
 * Ordered schema migrations. The index of each entry + 1 is stored in
 * PRAGMA user_version, so never edit or reorder an entry once shipped.
 */
export const migrations: string[] = [
  // 1: core workspace schema
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    external_id TEXT NOT NULL,
    profile_name TEXT NOT NULL,
    username TEXT,
    display_name TEXT,
    color TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    credentials TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'disconnected',
    status_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (user_id, platform, external_id)
  );
  CREATE INDEX accounts_user ON accounts (user_id);

  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    unread_count INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER,
    last_message_preview TEXT,
    last_message_sender TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    muted INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    has_avatar INTEGER NOT NULL DEFAULT 0,
    can_send INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    UNIQUE (account_id, external_id)
  );
  CREATE INDEX chats_account_last ON chats (account_id, last_message_at DESC);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    sender_id TEXT,
    sender_name TEXT,
    text TEXT NOT NULL DEFAULT '',
    outgoing INTEGER NOT NULL DEFAULT 0,
    timestamp INTEGER NOT NULL,
    edited_at INTEGER,
    status TEXT NOT NULL DEFAULT 'sent',
    kind TEXT NOT NULL DEFAULT 'text',
    media TEXT,
    reply_to TEXT,
    UNIQUE (chat_id, external_id)
  );
  CREATE INDEX messages_chat_ts ON messages (chat_id, timestamp DESC);

  CREATE TABLE contacts (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    name TEXT NOT NULL,
    username TEXT,
    phone TEXT,
    notes TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    favorite INTEGER NOT NULL DEFAULT 0,
    has_avatar INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    UNIQUE (account_id, external_id)
  );

  CREATE TABLE settings (
    user_id TEXT PRIMARY KEY,
    data TEXT NOT NULL
  );
  `,
  // 2: encrypted per-account key/value storage for connectors (for example WhatsApp signal keys)
  `
  CREATE TABLE account_kv (
    account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
  ) WITHOUT ROWID;
  `,
  // 3: workspace users and sign-in sessions
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    user_agent TEXT,
    ip TEXT
  );
  CREATE INDEX sessions_user ON sessions (user_id);
  `,
  // 4: accounts signed in through the platform's web app (desktop app)
  `
  ALTER TABLE accounts ADD COLUMN kind TEXT NOT NULL DEFAULT 'api';
  `,
  // 5: account icon chosen by the user (JSON; NULL is the chat app's logo)
  `
  ALTER TABLE accounts ADD COLUMN icon TEXT;
  `,
  // 6: address of a website the user added as an account (desktop app)
  `
  ALTER TABLE accounts ADD COLUMN web_url TEXT;
  `,
  // 7: PIN in place of the password (desktop app)
  `
  CREATE TABLE pins (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    pin TEXT NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    at_start INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 8: order of the accounts in the sidebar, chosen by the user (oldest first until then)
  `
  ALTER TABLE accounts ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
  UPDATE accounts SET position = (
    SELECT COUNT(*) FROM accounts AS earlier
    WHERE earlier.user_id = accounts.user_id
      AND (earlier.created_at < accounts.created_at OR (earlier.created_at = accounts.created_at AND earlier.id < accounts.id))
  );
  `,
];
