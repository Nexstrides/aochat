# What's new in AOChat

The website's versions page and the release notes are made from this file. Add a section for each version before you raise `version` in `desktop/package.json`. Changes not released yet are listed under "Unreleased": rename that heading to the new version when you release it.

## Unreleased

- AOChat updates itself. When a new version comes out, it shows what is new and asks: Update now, Later or Skip this version. Update now downloads the new version, checks it and restarts into it, with your accounts, sign-ins and settings as they were. Settings has a new page, About AOChat, with your version and a Check for updates button. This is the last version you need to download and install yourself.

## 0.6.0

- Settings is now a page of its own, like in other chat apps. The settings are listed in groups on the left, and the one you choose fills the rest of the window. Esc or the back arrow takes you back to the chat you were in. In a narrow window the list comes first, and each setting opens on its own.

## 0.5.0

- Move your accounts to another computer, in Settings, under Sync. Upload them on one computer and restore them on the other, signed in as before; the first computer then signs them out. Your sign-ins, the AOChat workspace and your proxies are encrypted on your computer with your sync password before they leave it, so the sync server cannot read them. Some apps may ask you to confirm the new computer.
- Accounts connected through an API (Telegram, WhatsApp, Discord and Slack) now show their own profile picture in the sidebar, with the app's logo as a small badge. Without one, the logo shows as before. To keep the logo, choose it in the account's settings. Accounts signed in on the app's own page keep the logo, or a picture you choose.

## 0.4.1

- Fixed: AOChat 0.3.1 and 0.4.0 could not start, with the message "The AOChat server stopped while starting (code 1)". The installer was missing files that the WhatsApp connection needs.
- If AOChat cannot start, its message now says why.

## 0.4.0

- A default proxy for the whole app, in Settings, under Proxy. Every account without a proxy of its own connects through it, including new ones, and never without it. An account's own proxy still wins.
- See which address each app uses, and whether a proxy hides yours, in Settings, under Proxy: check one app or all of them. An account's settings show it too.
- Drag the accounts in the sidebar into the order you like. Without a mouse, press Ctrl+↑ or Ctrl+↓ on a selected icon, or use Move up and Move down in the account's settings. The order is kept.

## 0.3.1

- Security fixes.
- Each installer now comes with a checksum file, AOChat-Setup.exe.sha256, so you can check that your download is complete and unchanged. The versions page lists the checksum of every version.

## 0.3.0

- Each account can connect through its own HTTP, HTTPS or SOCKS5 proxy. Set it before you sign in, or later in the account's settings. The account never connects without it.
- A button to check a proxy and see which address apps will see.
- You can sign in to AOChat with a PIN instead of your email and password. Set it in Settings, under PIN.
- Proxy passwords, and the key to stored tokens, are now encrypted with your Windows account.
- Chat apps can no longer see addresses inside your network, or the names of your cameras and microphones before you allow one.
- A newer browser engine, with the latest fixes.
- Slack now has its own logo.

## 0.2.0

- Windows notifications now appear for Telegram and other apps that send them in the background.
- Fifteen more chat and mail apps, including Gmail, Outlook, Messenger and Teams, plus any other website you add yourself.
- A button in Settings to show a test notification.
- A new shield icon.
