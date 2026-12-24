import fs from 'node:fs';
import path from 'node:path';
import type { DesktopSettings, ProxySettings, SyncPackageInfo } from '@aochat/shared';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

/** The password is encrypted by the operating system and stored as base64; empty when there is none. */
export type StoredProxy = Omit<ProxySettings, 'password'> & { password: string };

/** What account sync does at the next start, before anything opens the files. */
export type SyncPending =
  | { type: 'upload' }
  | { type: 'restore'; from: string; at: number; sha256: string }
  | { type: 'moved'; to: string; at: number };

/** The sync account this computer is signed in to. */
export interface StoredSync {
  email: string;
  /** The session token and the package key, encrypted by the operating system, in base64. */
  token: string;
  key: string;
  lastUpload: SyncPackageInfo | null;
}

interface StateFile {
  settings: DesktopSettings;
  window: WindowBounds;
  /** The "still running in the tray" hint is shown once. */
  trayHintShown: boolean;
  /** Microphone and camera access the user allowed, per account. */
  mediaAllowed: Record<string, string[]>;
  /** Proxy each account connects through, by account. */
  proxies: Record<string, StoredProxy>;
  /** Proxy for every account that has none of its own; null to use the computer's connection. */
  defaultProxy: StoredProxy | null;
  /** Browser data folders to delete at the next start, once nothing has them open. */
  erase: string[];
  /** Names this installation to the sync server; made once. */
  deviceId: string | null;
  /** The sync server, when not the default. */
  syncServer: string | null;
  sync: StoredSync | null;
  /** The package (SHA-256) this computer's accounts went into or came from. Its move to another computer signs them out here. */
  syncHolding: string | null;
  syncPending: SyncPending | null;
  /** A package packed at the last start, waiting for its upload. */
  syncOutbox: { size: number; sha256: string; at: number } | null;
  syncMovedTo: { name: string; at: number } | null;
  syncRestored: { from: string; at: number } | null;
  /** The update the person chose to skip, so its notice stays away. */
  skippedUpdate: string | null;
}

const DEFAULTS: StateFile = {
  settings: { closeToTray: true, openAtLogin: false },
  window: { width: 1280, height: 820 },
  trayHintShown: false,
  mediaAllowed: {},
  proxies: {},
  defaultProxy: null,
  erase: [],
  deviceId: null,
  syncServer: null,
  sync: null,
  syncHolding: null,
  syncPending: null,
  syncOutbox: null,
  syncMovedTo: null,
  syncRestored: null,
  skippedUpdate: null,
};

/** Small JSON file with the shell's own preferences. */
export class DesktopState {
  private readonly file: string;
  readonly data: StateFile;

  constructor(dir: string) {
    this.file = path.join(dir, 'desktop.json');
    let stored: Partial<StateFile> = {};
    try {
      stored = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StateFile>;
    } catch {
      // First start, or an unreadable file: use the defaults.
    }
    this.data = { ...structuredClone(DEFAULTS), ...stored, settings: { ...DEFAULTS.settings, ...stored.settings } };
  }

  /** Write everything to disk. False when that did not work; the file then still has the earlier settings. */
  save(): boolean {
    for (let attempt = 1; ; attempt++) {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp`;
        // "flush" waits for the disk, so a power cut cannot leave an empty file and lose an account's proxy.
        fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { flush: true });
        fs.renameSync(tmp, this.file);
        return true;
      } catch (err) {
        // Virus scanners can hold a new file for a moment.
        if (attempt < 2) continue;
        console.error('Could not save desktop settings', err);
        return false;
      }
    }
  }
}
