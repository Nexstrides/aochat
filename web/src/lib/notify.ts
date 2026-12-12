import type { NotificationSettings } from '@aochat/shared';

let audioCtx: AudioContext | null = null;

/** A short two-tone chime generated on the fly, so no audio asset is needed. */
export function playChime(): void {
  try {
    audioCtx ??= new AudioContext();
    const ctx = audioCtx;
    const now = ctx.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = now + i * 0.09;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.2);
    }
  } catch {
    // Audio can be blocked until the user interacts with the page.
  }
}

export function desktopSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export async function requestDesktopPermission(): Promise<NotificationPermission> {
  if (!desktopSupported()) return 'denied';
  if (Notification.permission !== 'default') return Notification.permission;
  return Notification.requestPermission();
}

export function showDesktop(title: string, body: string, tag: string, onClick: () => void): void {
  if (!desktopSupported() || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, tag, icon: '/favicon.svg' });
  n.onclick = () => {
    window.focus();
    onClick();
    n.close();
  };
}

export function isDnd(settings: NotificationSettings): boolean {
  return settings.dndUntil !== null && settings.dndUntil > Date.now();
}
