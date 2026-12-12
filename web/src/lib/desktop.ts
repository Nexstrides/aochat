import type { DesktopBridge } from '@aochat/shared';
import { useSyncExternalStore, useEffect } from 'react';

declare global {
  interface Window {
    aochatDesktop?: DesktopBridge;
  }
}

/** Present only inside the AOChat desktop app. */
export const desktop: DesktopBridge | null = window.aochatDesktop ?? null;

// ---- Overlays ---------------------------------------------------------------
// A web app's page is drawn by the desktop shell above everything in this page,
// so dialogs and menus announce themselves and the page steps aside.

let overlays = 0;
const listeners = new Set<() => void>();

function change(delta: number): void {
  overlays += delta;
  for (const l of listeners) l();
}

/** Call in any component that covers the workspace while it is mounted. */
export function useOverlay(): void {
  useEffect(() => {
    change(1);
    return () => change(-1);
  }, []);
}

export function useOverlayOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => overlays > 0,
  );
}

/** Small round unread badge for the Windows taskbar. */
export function badgeIcon(count: number): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.arc(16, 16, 16, 0, Math.PI * 2);
  ctx.fill();
  if (count > 0) {
    const text = count > 99 ? '99+' : String(count);
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${text.length > 2 ? 14 : 20}px 'Segoe UI', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 16, 17);
  }
  return canvas.toDataURL('image/png');
}
