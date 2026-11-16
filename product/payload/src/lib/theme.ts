/**
 * One visual language for every tutorial: a dark canvas, a raised panel, and
 * three accent colors. Scenes, the shell, and the OMP generators all read from
 * here so a generated tutorial cannot drift away from the hand-written ones.
 *
 * The palette follows chatek.co's warm editorial scheme — espresso surfaces,
 * bone text, and a wine/teal accent pair.
 *
 * Two consumers, two forms:
 * - Elucim renders SVG/KaTeX, which resolve CSS custom properties, so its
 *   colors are `var(--scene-*)` references that follow the active theme.
 * - three.js parses literal colors (`THREE.Color` cannot resolve `var()`), so
 *   the 3D helpers take `ACCENT_SOLID` / `PALETTE` hex literals.
 */

/** Literal structural colors for three.js and non-CSS consumers. */
export const PALETTE = {
  background: '#1a1618',
  panel: '#241c20',
  panelRaised: '#2c241e',
  border: '#453740',
  text: '#f5ede8',
  muted: '#c4a8a0',
  /** Axis lines. */
  axis: '#6b5a60',
  /** Grid lines — deliberately dimmer than the axes they belong to. */
  grid: '#332a2f',
  /** Tick labels. */
  tick: '#c4a8a0',
} as const;

/**
 * Accent colors for Elucim primitives. Keys are historical (they were
 * purple/green/orange); the semantic split is what callers should read:
 * `purple` = the primary object, `green` = the result of an operation,
 * `orange` = the secondary object being combined. Generated tutorials
 * reference these key names, so they stay stable.
 */
export const ACCENT = {
  purple: 'var(--scene-primary)',
  green: 'var(--scene-result)',
  orange: 'var(--scene-secondary)',
} as const;

/** The same accents as literal hexes, for three.js materials and arrows. */
export const ACCENT_SOLID = {
  purple: PALETTE.text,
  green: '#6fb3a3',
  orange: '#d59aa6',
} as const;

/** Elucim text colors, resolved from the theme's CSS variables. */
export const SCENE_TEXT = {
  text: 'var(--text)',
  muted: 'var(--muted)',
  /** Marker outlines / dots against the scene surface. */
  surface: 'var(--panel)',
  /** Player controls bar background. */
  controls: 'var(--panel)',
  /** Tick / secondary axis labels. */
  tick: 'var(--scene-tick)',
} as const;

/**
 * Axis styling forwarded to every Elucim `<Axes>` so plots match across
 * tutorials instead of each one inventing its own greys.
 */
export const AXIS_STYLE = {
  axisColor: 'var(--scene-axis)',
  gridColor: 'var(--scene-grid)',
  labelColor: 'var(--scene-tick)',
} as const;

/** Shared player background — literal, because three.js scenes use it too. */
export const SCENE_BACKGROUND = PALETTE.background;
