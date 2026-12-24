# AOChat

One workspace for all your chat and mail apps. Sign in to several Telegram, WhatsApp, Discord, Slack, Gmail, Outlook and other accounts, switch between them in one window, keep notes and tags on contacts, and get notifications in one place.

AOChat comes in two forms that share the same code:

- **Desktop app** (recommended): you sign in on each app's own page, as you would in a browser. No API keys or bot tokens. Works with 13 chat apps, 6 mail services and any other website.
- **Web app**: runs on a server and connects to Telegram, WhatsApp, Discord and Slack through their APIs.

## Features

| Area | What you get |
| --- | --- |
| Accounts | Any number of accounts per app, side by side, each with its own separate sign-in and, if you like, a proxy: one for the whole app, or its own. Rename, colour, disable, reconnect or remove each one, and drag them into the order you like. |
| Icons | Accounts connected through an API (Telegram, WhatsApp, Discord, Slack) show their own profile picture from the app, with its logo as a small badge. Or choose an icon per account: the app logo, initials, an emoji or your own picture. Three sidebar icon sizes. |
| Inbox | Unified chat list across every account, or one account at a time. Search, unread and archived filters, pin, mute, archive, mark as read. |
| Chat | History with infinite scroll, replies, edits and deletions from the platform, read receipts, photos with a lightbox, video, voice, files, emoji picker, drafts that survive a reload. |
| Contacts | Contacts imported from every account, with search, platform and tag filters, favourites, private notes, and a Message button that opens or creates the direct chat. |
| Notifications | In-app pop-ups, desktop notifications, sound, message previews, per-chat mute, do-not-disturb, unread count in the tab title. |
| Workspace users | Sign up, sign in, profile, password change, signed-in devices with remote sign-out, account deletion. Every user's accounts and chats are private to them. |
| Interface | Light, dark and system themes, five accent colours, compact density, phone layout, Ctrl/⌘ K command palette and keyboard shortcuts. |

## Desktop app

Requirements to build it: Node.js 22.12 or newer.

```bash
npm run setup          # install the dependencies
npm run desktop        # build and start
npm run desktop:dist   # build the Windows installer in desktop/release
npm run smoke -w desktop  # check that the built app's server starts
```

If the app cannot start, its message names the problem, and `logs\server.log` in the data folder (see "Where data is kept") has the server's whole output from the last start.

The installer needs no administrator rights. It is not code-signed, so Windows SmartScreen shows a warning the first time it runs. To avoid that for other people, sign it with a [code signing certificate](https://www.electron.build/code-signing). Only Windows has been built and tested.

### Signing in to chat apps

1. Create your AOChat account. It stays on this computer.
2. Choose an app with the **+** button.
3. Sign in on the page that opens:

| | Apps |
| --- | --- |
| Chat | Telegram, WhatsApp, Discord, Slack, Messenger, Instagram, Microsoft Teams, Google Chat, Google Messages, LinkedIn, X, Zalo, Element |
| Mail | Gmail, Outlook.com, Outlook for work, Yahoo Mail, Proton Mail, iCloud Mail |
| Anything else | **Another website**, by its https address |

Add the same app again for another account. Each account has its own browser storage, so they never share a sign-in. AOChat does not see your passwords; they go straight to the chat app's site.

Every enabled account keeps running in the background. When a chat app raises a notification, AOChat shows it, counts it and adds the message and sender to **All chats** and **Contacts**. Older conversations are on the app's own page.

For mail services that show their unread count in the page title, such as Gmail, AOChat also alerts you when that count goes up.

Right-click an account in the sidebar to rename it, change its icon, turn it off or remove it. Accounts signed in on the app's own page show the app's logo, because AOChat doesn't read the page; to see a face there, choose **Picture…** in the account's settings. Removing an account erases its sign-in from this computer. To change the order of the sidebar, drag an icon to its new place; without a mouse, select the icon and press **Ctrl+↑** or **Ctrl+↓**, or use **Move up** and **Move down** in its settings. AOChat keeps the order, and every window you have open shows it. The sidebar icon size is under **Settings → Appearance**; starting with Windows and running in the tray are under **Settings → Desktop**.

### Signing in with a PIN

Under **Settings → PIN**, set a PIN of 4 to 12 digits to open AOChat without your email and password. Setting it needs your password once.

- The PIN works only in the desktop app on this computer. Your password keeps working.
- After five wrong PINs in a row, AOChat asks for your password.
- AOChat keeps you signed in between starts. To be asked each time, turn on **Ask for the PIN every time AOChat starts**. Your accounts then connect, and messages arrive, once you have entered it.
- The PIN keeps others out of the AOChat window. It does not encrypt the files listed under [Where data is kept](#where-data-is-kept).

### Using a proxy

Browser sign-in accounts can connect through an HTTP, HTTPS or SOCKS5 proxy, with or without a user name and password. You can paste the whole line from your provider, such as `host:port:user:password`. **Check proxy** asks cloudflare.com which address it sees.

- **A default proxy for the whole app:** open **Settings → Proxy** and choose **Set a default proxy**. Every account without a proxy of its own connects through it, including accounts you add later. Saving or removing it opens those accounts again with the new setting.
- **A proxy for one account:** turn on **Connect through a proxy** (**Connect through its own proxy** once a default proxy is set) in the **Add an account** window, so the app's first page already opens through it, or use **Proxy** in the account's settings. An account's own proxy always wins over the default one. **Use the default proxy** in the account's settings removes its own proxy again.
- An account connects only through its proxy, its own or the default one. If the proxy is down, the account shows an error and does not fall back to your own address. Calls cannot reveal your address either, though they may not work.
- Accounts without a proxy, when no default proxy is set, use the connection of the computer, including a proxy set in Windows. Calls go past that Windows proxy, so an app can still see your own address; only a proxy set in AOChat prevents this.
- Links that open in your normal browser do not use the proxy.
- **Check the address each app uses:** **Settings → Proxy** lists every browser sign-in account with the address and country apps see, and when it was last checked. Use **Check** for one app, **Check all** for every app, or **Address apps see** in an account's settings. The check opens cloudflare.com's address page through the account's own connection, without its cookies. For an account with a proxy, nothing is sent unless that proxy is in place, so a check never shows or uses your own address instead.
  - **Hidden by its own proxy** or **by the default proxy**: apps see the proxy's address.
  - **Not hidden**: the account has no proxy, so apps see the address of this computer's connection.
  - **Same as your own address**: the account goes through a proxy, but apps see the same address as accounts without one, so the proxy hides nothing.
  - **Proxy not working**: the account has no connection at all, and does not fall back to your own.
  - AOChat checks only when you ask, and keeps the results only while it is running. Saving a proxy clears the results it changes.
- Choose a proxy you trust that keeps the same address, ideally in the country you normally use the app from. Apps may ask you to sign in again when the address jumps around, and shared or free proxies often have a worse reputation than your own connection.

### If you get no notifications

1. Open **Settings → Notifications** in AOChat and choose **Show a test notification**. If nothing appears, turn on AOChat under **System → Notifications** in Windows Settings and switch off Focus assist.
2. If the test works, check the notification settings inside the app itself. Muted chats and apps set to "mentions only" stay quiet. AOChat turns on Discord's desktop notifications once, because its web version starts with them off. Outlook needs its own switch: **Settings → General → Notifications**.
3. Apps usually raise no alert while you are looking at them.

### Where data is kept

`%APPDATA%\AOChat` for the installed app and `%APPDATA%\AOChat Dev` for `npm run desktop`. Set `AOCHAT_USER_DATA` to use another folder. Uninstalling keeps this folder; delete it to erase everything.

| In that folder | What it holds | Encrypted |
| --- | --- | --- |
| `Partitions\web-…` | One folder per browser sign-in account, with its cookies and site data. This is what keeps the account signed in. | Cookies: yes, with your Windows account. Site data: no. Telegram and WhatsApp, for example, keep their sign-ins there. |
| `workspace\aochat.db` | Your AOChat profile, contacts, notes and the messages in the inbox. | Passwords are hashed, and tokens of accounts connected through an API are encrypted. The rest is not. |
| `workspace\secret.protected` | The key to those tokens. | Yes, with your Windows account. |
| `desktop.json` | Window and tray settings, and proxies. | Proxy passwords: yes, with your Windows account. |

Nothing in the folder is sent to us unless you upload your accounts with [sync](#moving-your-accounts-to-another-computer), and then only encrypted, so that we cannot read it. Anyone who can read the folder can use the sign-ins that are not encrypted, and the app cannot encrypt them itself, because the browser engine inside writes them. To protect them if the computer is lost or stolen, turn on BitLocker or device encryption in Windows. Also lock Windows when you leave, and do not share or sync the folder. What is encrypted with your Windows account cannot be read on another computer or after an administrator resets your Windows password; you then sign in again.

### Moving your accounts to another computer

**Settings → Sync** moves your accounts to another computer, so you don't sign in to every app again. It is off until you create a sync account there, and it needs a sync server (ours is `sync.aochat.nexstrides.org`; **Change** under the sign-in form sets another).

1. On the computer that has your accounts, create a sync account with your email and a strong sync password, and keep the recovery code it shows once. Then choose **Upload my accounts**. AOChat restarts to pack them and uploads the package.
2. On the new computer, open **Settings → Sync**, sign in with the same email and sync password, and choose **Restore on this computer**. AOChat downloads the package and restarts to put it in place. What was on that computer before is kept aside in a `workspace-before-restore-…` folder, without its key.
3. The old computer signs the accounts out the next time AOChat runs there and can reach the sync server, and says where they went. Its workspace is kept in a `workspace-moved-…` folder, without its key. To move the accounts back, restore them there.

- **What moves:** each browser sign-in account with its cookies and site data, the AOChat workspace (profile, contacts, notes, the inbox and the key to API tokens), the accounts' order and icons, your proxies with their passwords, and the camera and microphone choices. Proxy passwords and the workspace key are encrypted again on the new computer for its Windows account. Caches are left out, and the AOChat window stays signed in.
- Some apps notice the new computer and ask you to confirm it or sign in once.
- **If you forget the sync password,** choose **Forgot password** and use the recovery code to set a new one. If you lose both, nobody can decrypt the package, not even us: you sign in to each app again.
- **Change sync password** signs your other computers out of sync. **Delete synced data** deletes your sync account and the package from the server; the accounts on the computer stay. **Sign out of sync** only signs this computer out.
- Packages can be up to 256 MB on our server. AOChat checks for a move every 30 minutes while it runs, and at each start.

### Privacy of sync

- **End-to-end encrypted.** The package is encrypted on your computer before it is uploaded, with AES-256-GCM and a key that only your sync password or your recovery code can open. The key comes from your password on your computer, through scrypt with a random salt. The sync server never receives your password, your recovery code or the key, so it cannot read your accounts, and neither can we. Signing in to the server uses a separate value derived from the password.
- **What the server keeps:** your email, the encrypted package with its size and upload time, the encrypted key, the names and systems (such as `win32`) of the computers you use sync on, with when each was first and last seen, and an activity log: sign-ins (and failed ones), sign-outs, uploads, downloads, moves, password and recovery changes, deletions and admins' actions, each with the time, the account, the computer and the **IP address**. A failed sign-in for an email that has no account is logged without the email.
- **How long:** log entries are deleted automatically after **90 days**. **Delete synced data** removes your account and package at once; the log entries about it follow after 90 days. Nightly backups of the server are kept for about a week.
- **Admins** see that metadata in a dashboard, to keep the service running and stop abuse. They can block an account, sign it out or delete its data, and each of those actions is logged. They never see what you synced.
- AOChat contacts the sync server only once you create a sync account or sign in. While signed in, it asks the server at each start and every 30 minutes whether your accounts moved, and uploads only when you choose **Upload my accounts**.

### Updates

The installed app looks for a new version when it starts and every 6 hours, by reading `https://nexstrides.org/downloads/aochat.yml`, which the website copies from the newest release. The request goes straight to nexstrides.org, not through your proxies, and carries nothing about you or your accounts: the random installation id electron-updater would add is removed. When there is a newer version, AOChat shows what is new in it, from `CHANGELOG.md`, and asks:

- **Update now** downloads the installer from the same folder, checks it against the SHA-512 in `aochat.yml`, and restarts into the new version without the installer's pages. The data folder stays as it is, with your accounts, sign-ins and settings.
- **Later** hides the notice until AOChat starts again.
- **Skip this version** does not show that version again. A newer one shows as before.

**Settings → About AOChat** shows the version and has **Check for updates**. AOChat downloads only from `https://nexstrides.org/downloads/`, only the installer `aochat.yml` names there, and only a version above its own. Local builds do not update themselves; to try it, start one with `AOCHAT_UPDATE_FEED` set to a test folder's address and `AOCHAT_UPDATE_CONFIG` to an `app-update.yml` like the one in a packaged app's `resources`.

### Releasing a new version

1. Add a section for the version to [`CHANGELOG.md`](CHANGELOG.md).
2. Raise `version` in `desktop/package.json`.
3. Merge the change into `main` through a pull request.

GitHub Actions ([`release.yml`](.github/workflows/release.yml)) runs the tests, builds the installer, publishes it as a GitHub release and puts it on the website. Pushes that keep the same version only update the website. Publish runs only for pushes that change the website, `CHANGELOG.md`, `desktop/package.json` or the publish scripts; to publish at other times, or to try a failed release again, run it from the Actions tab.

The release has four files: `AOChat-Setup.exe`, `AOChat-Setup.exe.sha256`, and for [updates](#updates) `aochat.yml` and `AOChat-Setup.exe.blockmap`. electron-builder writes `aochat.yml` with the installer's size and SHA-512 and the version's section of `CHANGELOG.md` as its release notes. Before releasing, Publish checks that it describes exactly this installer ([`check-update-files.mjs`](desktop/scripts/check-update-files.mjs)). nexstrides.org/downloads copies the files from the newest release, so installed apps find the new version there.

## Website

[`site/`](site) is <https://aochat.nexstrides.org>: the download page, all versions, and a contact form that emails `it@nexstrides.com`. The pages are plain HTML, CSS and JavaScript. [`deploy/build-site.mjs`](deploy/build-site.mjs) fills in the versions and download links when the site is published, from the list [`deploy/list-releases.sh`](deploy/list-releases.sh) makes of the GitHub releases. Until the Publish workflow serves the site, the server shows `site/` as it is in git: after each release, run `npm run site:versions` to write the versions, with their checksums, into `site/versions/index.html`, and commit it. When you add an app to `WEB_APPS`, add it to the lists in `site/index.html` and `site/contact/index.html` too.

The website and the installers are on our own server, so the repository can be private. To set up the server (Ubuntu 22.04 or later):

1. Point an A record for the subdomain at the server.
2. Copy the two files there and run the script. It asks for the password of the mailbox that sends the messages (`MAILBOX`), which stays on the server. The messages go to `CONTACT_TO`, `it@nexstrides.com` unless you set another.

   ```bash
   scp deploy/setup-server.sh deploy/contact.py USER@SERVER:
   ssh -t USER@SERVER sudo bash setup-server.sh
   ```

3. The key for GitHub is never shown: the script saves it in `/etc/aochat/DEPLOY_KEY`, which only root can read, and prints the one command that saves it as the Actions secret `DEPLOY_KEY` and then deletes the file. Run that command as yourself, where `gh` is signed in. The key can only send files into the website's folder.
4. Run the **Publish** workflow from the Actions tab, or merge a change to the website into `main`.

Run the script again to change the mailbox password or after changing the files in `deploy/`. On the server, `journalctl -u aochat-contact` shows whether messages were sent.

On a server that still runs the first setup, where a timer copies `site/` from `main`, [`deploy/setup-contact.sh`](deploy/setup-contact.sh) sets up only the contact form: `sudo bash deploy/setup-contact.sh` from a checkout of the repository. It installs `contact.py` as the `aochat-contact` service, asks for the sending mailbox's password without showing it, sends a test email, and adds the form's address `/contact/send` to the nginx site that serves the website, with its limit of six messages a minute per visitor. The page policy of that site gets permission for pages to send forms and requests to the site itself. Nothing else changes, and running it again changes nothing more. The full setup above replaces it. [`server-check.yml`](.github/workflows/server-check.yml) tries the scripts on a throwaway Ubuntu server whenever they change.

## Sync server

[`sync/`](sync) is the server behind **Settings → Sync**, at `https://sync.aochat.nexstrides.org` (Node.js, Express and SQLite). It keeps accounts, the encrypted packages and the activity log, and cannot read the packages. [`deploy/setup-sync.sh`](deploy/setup-sync.sh) installs it on an Ubuntu server behind nginx with HTTPS, and updates it when run again from a newer checkout:

1. Point an A record for the subdomain at the server.
2. From a checkout of the repository on the server, run `sudo bash deploy/setup-sync.sh`. It sets up the `aochat-sync` service on 127.0.0.1:4730, its settings in `/etc/aochat-sync/env` (only root can read them), the data in `/var/lib/aochat-sync` and nightly backups in `/var/backups/aochat-sync`, kept for seven days.
3. Make yourself an admin with `sudo aochat-sync-admin add <your email>`. It prints a password once; sign in at `https://<the address>/admin/` and change it under **Password**.

| Setting in `/etc/aochat-sync/env` | Default | What it does |
| --- | --- | --- |
| `SYNC_SIGNUP` | `open` | `closed` stops new sync accounts. |
| `SYNC_MAX_USERS` | `200` | The most sync accounts. |
| `SYNC_MAX_MB` | `256` | The largest package. |
| `SYNC_MAX_TOTAL_MB` | `20480` | All packages together. |
| `SYNC_SESSION_DAYS` | `180` | How long a computer stays signed in to sync without using it. |
| `SYNC_LOG_DAYS` | `90` | How long the activity log is kept. |

Restart the service after a change: `sudo systemctl restart aochat-sync`.

- **Admin dashboard** at `/admin/`: the sync accounts with their storage, last sync and computers, and the activity log with filters, pages and a CSV download. An admin can block or unblock an account, sign out all its computers or delete its data, each after a confirmation and logged. Admins are made only on the server: `sudo aochat-sync-admin add|reset|remove <email>`, or `list`. There is no sign-up for admins. The dashboard shows metadata only: the packages are encrypted and nobody can read them there.
- **Protection:** sign-in, sign-up, uploads and the dashboard are rate limited, and an account is locked for a while after repeated wrong passwords. The dashboard uses its own HttpOnly, SameSite=Strict session cookie, refuses requests from other sites and checks a token on every change.
- Run it locally with `npm run build -w sync && SYNC_DATA_DIR=./sync-data node sync/dist/index.mjs`, and point the app at `http://127.0.0.1:4730` under **Settings → Sync → Change**. `npm test -w sync` tests it, and the **Check server scripts** workflow sets it up on a throwaway server.

## Web app

Requirements: Node.js 22.12 or newer.

```bash
npm run setup
npm run dev
```

Open <http://127.0.0.1:5173>. The first person to sign up owns the workspace.

To look around without connecting real accounts, start in demo mode. It adds a simulated **Demo** platform with chats, replies and incoming messages:

```bash
npm run dev:demo
```

### Production

```bash
npm run build
NODE_ENV=production npm start
```

The server serves the built web app and the API on port 4000. Put it behind an HTTPS reverse proxy for anything beyond your own machine (see [Security](#security)).

## Connecting through APIs

The web app uses these connections. In the desktop app they are optional, under **Add account → Advanced**. They bring full history and replies into the unified inbox, but need more setup.

### Telegram

Telegram accounts sign in like an official client: phone number, then the login code Telegram sends to your other devices, then your two-step verification password if you use one.

Each workspace needs a Telegram API ID and hash. Create them at <https://my.telegram.org/apps> and either set `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` on the server, or enter them in the sign-in form.

### WhatsApp

WhatsApp links as a device, the same way as WhatsApp Web. Choose WhatsApp, then on your phone open **Settings → Linked devices → Link a device** and scan the QR code.

WhatsApp has no public API for personal accounts, so this uses the WhatsApp Web protocol through [Baileys](https://github.com/WhiskeySockets/Baileys). WhatsApp does not endorse unofficial clients and may restrict accounts that use them. Recent history arrives once, right after linking, and is kept in the workspace database.

### Discord

Discord only allows third-party apps to connect as a **bot**, not as your user account.

1. Create an application at <https://discord.com/developers/applications> and open **Bot**.
2. Turn on **Message Content Intent**.
3. Copy the bot token into AOChat.
4. If the bot is in no server yet, AOChat shows an invite link. Add it to the servers you want.

You then see the channels the bot can read, can post as the bot, and receive direct messages people send to the bot. Discord bots have no read state, so unread counts are tracked by AOChat.

### Slack

Slack connects as **you**, through a Slack app you install in your workspace.

1. Go to <https://api.slack.com/apps>, choose **Create New App → From a manifest**, and paste [`docs/slack-app-manifest.json`](docs/slack-app-manifest.json).
2. Install the app to your workspace and copy the **User OAuth Token** (`xoxp-…`).
3. Under **Basic Information → App-Level Tokens**, create a token with the `connections:write` scope (`xapp-…`).
4. Paste both tokens into AOChat.

The app uses Socket Mode, so the server needs no public URL. Removing the account in AOChat does not revoke the tokens; uninstall the app in Slack for that.

## Configuration

All settings are environment variables, optionally in a `.env` file at the repository root (web app) or in the data folder (desktop app). See [`.env.example`](.env.example) for the full list.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT`, `HOST` | `4000`, `127.0.0.1` | Where the server listens. |
| `AOCHAT_DATA_DIR` | `data` | Database, encryption key and media cache. |
| `AOCHAT_SECRET` | generated | Key for encrypting stored sessions and tokens. |
| `AOCHAT_SIGNUP` | `open` | `open`, `first-user` or `closed`. |
| `AOCHAT_PLATFORMS` | all | Comma-separated platforms to offer. |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | unset | Telegram API credentials for every user. |
| `AOCHAT_DEMO` | off | Enable the simulated Demo platform. |
| `AOCHAT_USER_DATA` | see [above](#where-data-is-kept) | Desktop app only: folder for all its data. |

## Security

- **Stored secrets.** Telegram sessions, WhatsApp keys and Discord and Slack tokens are encrypted at rest with AES-256-GCM. Back up `AOCHAT_SECRET` or `data/secret.key` together with the database. The desktop app encrypts this key with your Windows account.
- **Passwords** are hashed with scrypt. Sign-in, sign-up and password changes are rate limited.
- **PINs** are for the desktop app only. They are hashed, then encrypted with the key above. Five wrong tries in a row block the PIN until the next sign-in with the password, also after a restart.
- **Sessions** use an HttpOnly, SameSite=Lax cookie; only a SHA-256 hash of the token is stored. Changing your password signs out your other devices.
- **Cross-site requests.** State-changing API calls and realtime connections are rejected when the browser `Origin` does not match the host. Behind a reverse proxy, forward the original host, for example `proxy_set_header Host $host;` in nginx, or list your public origin in `AOCHAT_ALLOWED_ORIGINS`.
- **Media.** Files from chats are served with a sandboxing Content-Security-Policy and `nosniff`; only images, video and audio render inline.
- **HTTPS.** Run behind TLS when the server is reachable from other machines. Cookies become `Secure` automatically over HTTPS.

- **Desktop app.** Chat app pages run sandboxed, with no access to AOChat or your files, and can post to the inbox only from the app's own site. Links to other sites open in your browser. Pages must ask before using the microphone or camera, see no device names until you allow one, and cannot read your location or the addresses inside your network. The built-in server accepts connections from this computer only.
- **Sync** is end-to-end encrypted: see [Privacy of sync](#privacy-of-sync).
- **Chat app sign-ins** in the desktop app are stored like in any browser. The installed app encrypts cookies, but other site data (which Telegram and WhatsApp use for their sign-ins) is not encrypted. See [Where data is kept](#where-data-is-kept).

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl/⌘ K | Search chats, accounts and commands |
| Alt ↑ / Alt ↓ | Previous or next chat |
| Alt Shift ↓ | Next unread chat |
| / | Search the chat list |
| Esc | Close the chat, reply, menu or dialog |
| Enter / Shift Enter | Send / new line |
| ? | Show shortcuts |

These also work while a chat app's page is open in the desktop app:

| Keys | Action |
| --- | --- |
| Ctrl Shift Space | Search AOChat |
| Ctrl 1 | All chats |
| Ctrl 2 … 9 | First to eighth account |
| Ctrl + / Ctrl − / Ctrl 0 | Zoom the open page |
| Ctrl R | Reload the open page |

## Development

```bash
npm run dev          # server on :4000 and web client on :5173 with hot reload
npm run dev:demo     # same, with the Demo platform
npm run dev:desktop  # desktop app on top of the dev server and hot-reloading client
npm test             # server and desktop test suites (Vitest)
npm run typecheck    # all packages
npm run build        # production build of web and server
```

`npm run setup` installs the dependencies without their install scripts and then runs the one that is needed. A plain `npm install` in a fresh copy tries to compile the desktop app's SQLite package, which ships ready-made, and fails without Visual Studio.

`.npmrc` sets `legacy-peer-deps`, which works around an npm 10 resolver bug with Vitest's optional peer dependencies.

### Project layout

```
shared/   Types shared by server and client (DTOs, login steps, socket events)
server/   Express API, Socket.IO, SQLite storage, platform connectors
  src/connectors/   telegram, whatsapp, discord, slack, demo
  src/services/     account manager: live connectors, login flows, event ingestion
  src/auth/         users, sessions, passwords, rate limiting
  src/db/           migrations and data access
web/      React client (Vite, Tailwind CSS, Zustand)
desktop/  Electron shell: windows, tray, one isolated browser view per web account
sync/     Sync server for moving desktop accounts: Express, SQLite, admin dashboard
site/     Website at aochat.nexstrides.org
deploy/   Server setup, contact form service and website publishing
docs/     Slack app manifest
```

### Adding an app to the desktop version

Add its name, address and hosts to `WEB_APPS` in `shared/src/desktop.ts`, its id to `WebOnlyPlatform` in `shared/src/index.ts`, and a colour and icon to `web/src/components/PlatformIcon.tsx`.

### Adding an API connection

Every platform the server connects to implements the same small contract in `server/src/connectors/types.ts`:

- a **login flow** that returns steps (a form, a QR code, progress, done), which the web client renders without platform-specific code;
- a **connector** that lists chats, fetches and sends messages, marks chats read, lists contacts, and emits events for new, edited and deleted messages, read state and connection status.

Add the driver to `server/src/connectors/index.ts` and a name, colour and icon to `web/src/components/PlatformIcon.tsx`. Storage, realtime updates, notifications and the UI work unchanged.

## Known limitations

- Accounts added by browser sign-in fill the unified inbox from notifications only: no older messages, and you reply on the app's own page. If you turn off notifications inside a chat app, AOChat does not see its messages.
- Google accepts the sign-in page only when AOChat identifies itself truthfully, which it does. Google may still refuse some accounts, for example ones managed by an organisation.
- Chat apps can change their pages or stop supporting embedded browsers at any time, which may break their sign-in or unread counts.
- Proxies, including the default proxy, work for browser sign-in accounts, not for API connections.
- API connections: sending is text only; attachments can be viewed and downloaded but not uploaded yet.
- Slack thread replies appear in the main timeline as replies to their parent message.
- WhatsApp history beyond the initial sync is not fetched on demand.
- Discord unread counts start at zero, because bots have no read state.
