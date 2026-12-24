# CLAUDE.md

Guidance for AI coding agents working in this repository. README.md has the full details.

## What this is

AOChat brings chat and mail accounts into one window.

| Path | What it is |
|---|---|
| `desktop/` | The Windows desktop app (Electron). `version` in `desktop/package.json` is the released version |
| `web/`, `server/` | A browser version that connects through the chat apps' APIs: React + Vite client, Node + Express + Socket.IO server |
| `shared/` | Types shared by server and client, and the list of web apps (`WEB_APPS` in `shared/src/desktop.ts`) |
| `sync/` | The sync server behind Settings → Sync, with its admin dashboard (Express, SQLite). The desktop side is in `desktop/src/sync/` |
| `site/` | The website at aochat.nexstrides.org (plain HTML, CSS and JavaScript) |
| `deploy/` | Server setup, publishing, the site build and the contact-form service |

## Commands

- `npm run setup`: install dependencies
- `npm run desktop`: build and start the desktop app
- `npm run desktop:dist`: build the Windows installer into `desktop/release`
- `npm run dev`: server on :4000 and web client on :5173, with hot reload
- `npm test` and `npm run typecheck`: run both before opening a pull request

## Releases and deploys: read before pushing

- Every merge to `main` that changes the website changes the live site. Until the `DEPLOY_KEY` secret exists, a timer on the server pulls `site/` from `main` every two minutes. After that, the **Publish** workflow republishes the site. It runs only for merges that change `site/`, `CHANGELOG.md`, `desktop/package.json`, the publish scripts in `deploy/` or `release.yml`; for anything else, run it from the Actions tab.
- To release, add the version's section to `CHANGELOG.md`, raise `version` in `desktop/package.json`, and merge to `main`. Publish then builds the installer and creates the GitHub release, with an `AOChat-Setup.exe.sha256` file. The website's versions page and the release notes are built from `CHANGELOG.md`. If the installer build fails, merge the fix, then run Publish from the Actions tab: a fix that touches none of its paths does not start it.
- Until Publish serves the website, the server shows `site/` as it is in git, so the versions page lists only what is committed. After each release, run `npm run site:versions` (needs `gh` and `jq`) and open a pull request with the updated `site/versions/index.html`.
- Changes under `deploy/` are tested on a throwaway server by the **Check server scripts** workflow.
- The installer is not code-signed. The installed app updates itself from `https://nexstrides.org/downloads/aochat.yml` (`desktop/src/updates`), which Publish makes with each release, with `AOChat-Setup.exe.blockmap`, and checks before releasing. A release whose installer and `aochat.yml` don't match stops. The update shows the version's `CHANGELOG.md` section, so write it for the people who install it.

## Rules

- When you add a web app, follow the README: `WEB_APPS` in `shared/src/desktop.ts`, `WebOnlyPlatform` in `shared/src/index.ts`, an icon in `web/src/components/PlatformIcon.tsx`, and the lists in `site/index.html` and `site/contact/index.html`.
- Users sign in on each chat app's own page. Never add code that captures, stores or sends their passwords or codes.
- Never commit secrets. `.env` (see `.env.example`) stays local; server secrets stay on the server.
- Sync is end-to-end encrypted: the sync server must never receive the sync password, the recovery code, the data key or anything from a package unencrypted, and its dashboard shows metadata only. When you change what the server stores or logs, or how long, update **Privacy of sync** in the README and the site's FAQ in the same pull request. Sync moves sign-in cookies and site data, never passwords or codes.
- `main` is protected. Work on a branch and open a pull request; it needs the **PR title**, **Typecheck**, **Tests (Linux)** and **Tests (Windows)** checks to pass. **Tests (Windows)** runs only when the pull request changes `desktop/`, `shared/`, `server/`, `web/`, the package files or `ci.yml`; otherwise it shows as skipped, which counts as passed. CI does not run again after the merge, so keep the checks green on the pull request. GitHub Actions minutes are limited, especially on Windows, which counts double. Use Conventional Commit messages: the pull request title becomes the commit message. See the [contributing guide](https://github.com/Nexstrides/.github/blob/main/CONTRIBUTING.md).
- **Tests (Linux)** builds the desktop app and starts its server from the bundle (`npm run smoke -w desktop`), and Publish does the same with the packaged installer folder before it makes a release. A file the bundle loads from beside itself (like baileys-core's `wasm/`) has to be copied by `desktop/scripts/build.mjs` and listed in `desktop/electron-builder.yml`. The checks don't start the app itself: test it by hand before merging changes that can break it at runtime, such as a major Electron update from Dependabot.
- `overrides` in `package.json` give electron-builder the fixed versions of `tar`, `node-gyp`, `minimatch`, `semver` and `@electron/asar` (which brings the fixed `glob`), because electron-builder 26 still asks for the vulnerable ones. Remove each one once electron-builder asks for that version itself. After changing them, build the installer (`npm run desktop:dist`) before merging: the checks don't.
