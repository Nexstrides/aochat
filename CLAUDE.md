# CLAUDE.md

Guidance for AI coding agents working in this repository. README.md has the full details.

## What this is

AOChat brings chat and mail accounts into one window.

| Path | What it is |
|---|---|
| `desktop/` | The Windows desktop app (Electron). `version` in `desktop/package.json` is the released version |
| `web/`, `server/` | A browser version that connects through the chat apps' APIs: React + Vite client, Node + Express + Socket.IO server |
| `shared/` | Types shared by server and client, and the list of web apps (`WEB_APPS` in `shared/src/desktop.ts`) |
| `site/` | The website at aochat.nexstrides.org (plain HTML, CSS and JavaScript) |
| `deploy/` | Server setup, publishing, the site build and the contact-form service |

## Commands

- `npm run setup`: install dependencies
- `npm run desktop`: build and start the desktop app
- `npm run desktop:dist`: build the Windows installer into `desktop/release`
- `npm run dev`: server on :4000 and web client on :5173, with hot reload
- `npm test` and `npm run typecheck`: run both before opening a pull request

## Releases and deploys: read before pushing

- Every merge to `main` changes the live website. The **Publish** workflow republishes it once the `DEPLOY_KEY` secret exists; until then, a timer on the server pulls `site/` from `main` every two minutes.
- To release, add the version's section to `CHANGELOG.md`, raise `version` in `desktop/package.json`, and merge to `main`. Publish then builds the installer and creates the GitHub release, with an `AOChat-Setup.exe.sha256` file. The website's versions page and the release notes are built from `CHANGELOG.md`.
- Until Publish serves the website, the server shows `site/` as it is in git, so the versions page lists only what is committed. After each release, run `npm run site:versions` (needs `gh` and `jq`) and open a pull request with the updated `site/versions/index.html`.
- Changes under `deploy/` are tested on a throwaway server by the **Check server scripts** workflow.
- The installer is not code-signed, and the app does not update itself.

## Rules

- When you add a web app, follow the README: `WEB_APPS` in `shared/src/desktop.ts`, `WebOnlyPlatform` in `shared/src/index.ts`, an icon in `web/src/components/PlatformIcon.tsx`, and the lists in `site/index.html` and `site/contact/index.html`.
- Users sign in on each chat app's own page. Never add code that captures, stores or sends their passwords or codes.
- Never commit secrets. `.env` (see `.env.example`) stays local; server secrets stay on the server.
- `main` is protected. Work on a branch and open a pull request; it needs the **PR title**, **Typecheck**, **Tests (Linux)** and **Tests (Windows)** checks to pass. Use Conventional Commit messages: the pull request title becomes the commit message. See the [contributing guide](https://github.com/Nexstrides/.github/blob/main/CONTRIBUTING.md).
- The checks don't build or start the desktop app. Test the app by hand before merging changes that can break it at runtime, such as a major Electron update from Dependabot.
- `overrides` in `package.json` give electron-builder the fixed versions of `tar`, `node-gyp`, `minimatch`, `semver` and `@electron/asar` (which brings the fixed `glob`), because electron-builder 26 still asks for the vulnerable ones. Remove each one once electron-builder asks for that version itself. After changing them, build the installer (`npm run desktop:dist`) before merging: the checks don't.
