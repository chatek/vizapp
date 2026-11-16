import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';

// Same two stylesheet contracts the app shell loads: shell classes used by every
// tutorial, and KaTeX metrics (fractions/radicals collapse without it).
import 'katex/dist/katex.min.css';
import '../styles.css';

import type { TutorialProps } from './tutorial';

/**
 * Entry helper for a standalone VizShow build.
 *
 * A per-prompt build is ONE lesson rendered full-window — no navigation rail,
 * no tutorial library, no other lesson's code in the bundle. The generated
 * entry imports exactly one `.tsx` and calls this; `vite.vizshow.config.ts`
 * emits a self-contained `index.html` + `assets/` that the desktop's loopback
 * static server can mount under `/<build-id>/`.
 *
 * Theme: the artefact is opened outside the project's shell, so it resolves the
 * same stored preference the app uses (`vm-theme`), falling back to the OS and
 * then dark — the scene palette's native mode.
 */
function applyTheme(): void {
  let theme: 'light' | 'dark' | null = null;
  try {
    const stored = localStorage.getItem('vm-theme');
    if (stored === 'light' || stored === 'dark') theme = stored;
  } catch {
    /* private mode / opaque origin: fall through to the media query */
  }
  if (theme === null) {
    theme =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
  }
  document.documentElement.dataset.theme = theme;
}

export function mountVizShow(Component: ComponentType<TutorialProps>): void {
  applyTheme();
  const container = document.getElementById('root');
  if (!container) throw new Error('#root is missing from the VizShow build entry');
  container.className = 'vizshow-standalone';
  createRoot(container).render(<Component />);
}
