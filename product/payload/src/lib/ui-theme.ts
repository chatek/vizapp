/**
 * UI (shell/chrome) theme for the /play surface — the same contract the
 * public portal uses: persisted under `vm-theme`, applied on
 * `document.documentElement.dataset.theme`, resolution order
 * vm-theme → prefers-color-scheme → dark.
 *
 * This is NOT the scene palette (`./theme.ts`) — tutorial scenes keep their
 * own warm editorial tokens so generated lessons cannot drift.
 */

export type UiTheme = 'light' | 'dark';

const KEY = 'vm-theme';
/** Pre-unification key; migrated on first load. */
const LEGACY_KEY = 'vizmaster-theme';

function storedTheme(): UiTheme | null {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (raw === 'light' || raw === 'dark') {
      if (localStorage.getItem(KEY) === null) localStorage.setItem(KEY, raw);
      return raw;
    }
  } catch {
    /* private mode: nothing persisted */
  }
  return null;
}

/** vm-theme → prefers-color-scheme → dark. */
export function resolveInitialTheme(): UiTheme {
  const saved = storedTheme();
  if (saved !== null) return saved;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(theme: UiTheme): void {
  document.documentElement.dataset.theme = theme;
}

export function persistTheme(theme: UiTheme): void {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* private mode: the choice just does not persist */
  }
}
