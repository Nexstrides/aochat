import fs from 'node:fs';
import path from 'node:path';
import type { DesktopSettings } from '@aochat/shared';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

interface StateFile {
  settings: DesktopSettings;
  window: WindowBounds;
  /** The "still running in the tray" hint is shown once. */
  trayHintShown: boolean;
  /** Microphone and camera access the user allowed, per account. */
  mediaAllowed: Record<string, string[]>;
  /** Browser data folders to delete at the next start, once nothing has them open. */
  erase: string[];
}

const DEFAULTS: StateFile = {
  settings: { closeToTray: true, openAtLogin: false },
  window: { width: 1280, height: 820 },
  trayHintShown: false,
  mediaAllowed: {},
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

  save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('Could not save desktop settings', err);
    }
  }
}
