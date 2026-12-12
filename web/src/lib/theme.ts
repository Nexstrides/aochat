import type { Accent, ThemePreference } from '@aochat/shared';

const CACHE_KEY = 'aochat:theme';

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Apply a theme to <html>. Returns whether dark mode is now active. */
export function applyTheme(theme: ThemePreference, accent: Accent): boolean {
  const dark = theme === 'dark' || (theme === 'system' && systemPrefersDark());
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  if (accent === 'indigo') delete root.dataset.accent;
  else root.dataset.accent = accent;
  try {
    // Remembered locally so the next page load paints in the right theme before sign-in.
    localStorage.setItem(CACHE_KEY, JSON.stringify({ theme, accent }));
  } catch {
    // Storage can be unavailable (private mode); the server copy still applies after load.
  }
  return dark;
}

export function watchSystemTheme(onChange: () => void): () => void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
