import fs from 'node:fs';
import path from 'node:path';
import type { DesktopSettings, ProxySettings } from '@aochat/shared';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

/** The password is encrypted by the operating system and stored as base64; empty when there is none. */
export type StoredProxy = Omit<ProxySettings, 'password'> & { password: string };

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
}

const DEFAULTS: StateFile = {
  settings: { closeToTray: true, openAtLogin: false },
  window: { width: 1280, height: 820 },
  trayHintShown: false,
  mediaAllowed: {},
  proxies: {},
  defaultProxy: null,
  erase: [],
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
