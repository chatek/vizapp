/**
 * The local VizShow shell — vizmaster.app's chrome drawn around a loopback build.
 *
 * Why this file exists: vizmaster.app ships one navigation shape (a slim topbar —
 * brand · page title · theme · ☰ — over a 280px overlay drawer), and a local build
 * opened from the Browser pane used to be a bare HTML document with no chrome at
 * all. The scene is the same product; its surroundings should not look like a
 * different application. This shell reproduces that chrome locally, with LOCAL
 * rows, so the switch to the cloud is a route change rather than a new app.
 *
 * Two hard constraints:
 *   1. THE BUILD IS NEVER REWRITTEN. The artefact under `~/.vizmaster/vizshow/<id>/`
 *      stays byte-identical on disk and over the wire; the shell embeds the entry
 *      document in a same-origin iframe instead of injecting chrome into it.
 *   2. OFFLINE-SAFE. No CDN, no font fetch, no framework: two hand-written assets
 *      (CSS + JS) served from the reserved `/_shell/` prefix, inline SVG icons, and
 *      design tokens copied from `cloud/landing/src/styles.css` so the two surfaces
 *      cannot drift in colour.
 *
 * Theme ownership (operator ruling, mirrored by the pane): the Browser pane writes
 * an explicit `light` | `dark` into `localStorage['vm-theme-mode']` and hides
 * `.nav-theme`, so while embedded the pane owns the theme and this shell only
 * reads the contract. The topbar control is therefore classed `nav-theme`: the
 * pane's own rule hides it in-pane, while a standalone browser tab keeps a working
 * control. `system` follows the site's local-time rule with the OS preference as
 * the unreadable-clock fallback.
 */

/** Reserved asset prefix. Build ids must start with an alphanumeric character
 *  (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, canonical contract), so `_shell` can
 *  never name a build directory — the route cannot collide by construction. */
export const SHELL_ASSET_PREFIX = '/_shell/'

/** The identity half of the drawer's profile row. Local only: no account state. */
export interface VizshowIdentity {
  linked: boolean
}

/** One destination in the drawer's local "Library" group. */
export interface ShellNavItem {
  /** Stable id, compared with `ShellPage.active`. */
  id: string
  label: string
  href: string
}

export interface ShellPage {
  /** The build this page is about, or null when the session has no build at all. */
  buildId: string | null
  /** Show title for the topbar and the document title. */
  title: string
  /** Same-origin path of the build entry, framed by the shell; null on a status page. */
  sceneUrl: string | null
  /** Same-origin diagnostics path for the "Build details" row; null hides that row. */
  statusPath: string | null
  identity: VizshowIdentity
  port: number | null
  /** `document.title` when it should say more than the topbar title does. */
  documentTitle?: string
  /** Rendered under the chrome when there is no scene (the diagnostic page). */
  content: string
  /**
   * Local destinations for the drawer's "Library" group. A page that passes this
   * is a content page (hub, index), so the build-only Browse/Manage rows are
   * replaced by the library rows; build and status pages keep their session rows.
   */
  nav?: readonly ShellNavItem[]
  /** The `nav` id this page is; marks that row active. */
  active?: string | null
}

/** The local content destinations every index page shares. */
export const LOCAL_SHELL_NAV: readonly ShellNavItem[] = [
  { id: 'shows', label: 'VizShows', href: '/' },
  { id: 'miniapps', label: 'Mini apps', href: '/miniapps/' },
]

/** Chrome-only page title. Kept short so the topbar's one-line ellipsis rarely bites. */
const TITLE_LIMIT = 72

export function escapeShell(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)
}

/** One line, trimmed, bounded — a prompt is untrusted text and may be a paragraph. */
function inlineShellTitle(value: string): string {
  const collapsed = value.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= TITLE_LIMIT) return collapsed
  return `${collapsed.slice(0, TITLE_LIMIT - 1)}…`
}

/**
 * The chatek mark, inlined from `cloud/landing/public/brand/chatek-v2.svg` and
 * `…-light-v2.svg`. The site ships them as cached files; a loopback page cannot
 * fetch them, so both variants live here and the stylesheet shows the one that
 * matches `data-theme`. A `-v3` in the site repo means re-copying these glyphs.
 */
const BRAND_MARK = `<svg class="brand-mark-logo is-dark" viewBox="0 0 200 200" width="22" height="22" role="img" aria-label="VizMaster"><rect width="200" height="200" rx="28" fill="#0b0f1d"/><text x="68" y="155" font-family="'Big Caslon', 'Big Caslon FB', 'Adobe Caslon Pro', Georgia, 'Times New Roman', serif" font-size="96" font-weight="500" text-anchor="middle" fill="#a8926a">C</text><text x="132" y="155" font-family="'Big Caslon', 'Big Caslon FB', 'Adobe Caslon Pro', Georgia, 'Times New Roman', serif" font-size="96" font-weight="500" text-anchor="middle" fill="#a8926a">C</text><text x="100" y="110" font-family="'Big Caslon', 'Big Caslon FB', 'Adobe Caslon Pro', Georgia, 'Times New Roman', serif" font-size="96" font-weight="500" text-anchor="middle" fill="#5fae9f">V</text></svg><svg class="brand-mark-logo is-light" viewBox="0 0 200 200" width="22" height="22" role="img" aria-label="VizMaster"><rect width="200" height="200" rx="40" fill="#22695f"/><text x="68" y="155" font-family="'Big Caslon', 'Big Caslon FB', 'Adobe Caslon Pro', Georgia, 'Times New Roman', serif" font-size="96" font-weight="500" text-anchor="middle" fill="#a8926a">C</text><text x="132" y="155" font-family="'Big Caslon', 'Big Caslon FB', 'Adobe Caslon Pro', Georgia, 'Times New Roman', serif" font-size="96" font-weight="500" text-anchor="middle" fill="#a8926a">C</text><text x="100" y="110" font-family="'Big Caslon', 'Big Caslon FB', 'Adobe Caslon Pro', Georgia, 'Times New Roman', serif" font-size="96" font-weight="500" text-anchor="middle" fill="#5fae9f">V</text></svg>`

/** Row icons: lucide geometry at 15px / 1.75 stroke, inlined (no icon dependency). */
const ICON = (paths: string): string =>
  `<svg class="nav-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`

const ICON_BACK = ICON('<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>')
const ICON_REFRESH = ICON('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>')
const ICON_EXTERNAL = ICON('<path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/>')
const ICON_UPLOAD = ICON('<path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 21h14"/>')
const ICON_LIST = ICON('<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>')
const ICON_COPY = ICON('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>')
const ICON_MENU = ICON('<path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/>')
const ICON_GRID = ICON('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>')

/** The cloud site, carrying the same `embed=vizapp` hint the renderer's links use. */
const CLOUD_HOME = 'https://vizmaster.app/?embed=vizapp'
const CLOUD_SUBMIT = 'https://vizmaster.app/app/submit?embed=vizapp'

function navGroup(id: string, title: string, open: boolean, rows: string): string {
  return `<section class="nav-group">
        <button type="button" class="nav-group-toggle" data-group-toggle="${id}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="nav-group-${id}">
          <span>${escapeShell(title)}</span><span class="nav-group-chevron" aria-hidden="true">${open ? '▾' : '▸'}</span>
        </button>
        <div class="nav-group-list" id="nav-group-${id}"${open ? '' : ' hidden'}>${rows}</div>
      </section>`
}

/**
 * The shell document. `content` is ONLY rendered when there is no scene: the
 * scene shell is the iframe and nothing else, so the build owns its own page.
 */
export function renderShellPage(page: ShellPage): string {
  const title = inlineShellTitle(page.title) || 'VizShow'
  const hasScene = page.sceneUrl !== null
  const scene = hasScene
    ? `<iframe class="shell-frame" data-shell-inert src="${escapeShell(page.sceneUrl ?? '')}" title="${escapeShell(`${title} — scene`)}"></iframe>`
    : `<div class="shell-body">${page.content}</div>`

  const browseRows = [
    `<button type="button" class="nav-item" data-action="back">${ICON_BACK}Back to sessions</button>`,
    `<button type="button" class="nav-item" data-action="refresh">${ICON_REFRESH}Refresh build</button>`,
  ].join('')

  // Create rows are real EXTERNAL navigations, labelled with where they go: the
  // loopback origin cannot publish, so it never pretends to.
  const createRows = [
    `<a class="nav-item" href="${CLOUD_HOME}">${ICON_EXTERNAL}Open on vizmaster.app</a>`,
    `<a class="nav-item" href="${CLOUD_SUBMIT}">${ICON_UPLOAD}Publish or share</a>`,
  ].join('')

  const manageRows = [
    page.statusPath === null ? '' : `<a class="nav-item" href="${escapeShell(page.statusPath)}">${ICON_LIST}Build details</a>`,
    page.buildId === null ? '' : `<button type="button" class="nav-item" data-action="copy-id">${ICON_COPY}<span data-shell="copy-label">Copy build id</span></button>`,
  ].join('')

  const libraryRows = (page.nav ?? []).map((item) => {
    const isActive = page.active === item.id
    return `<a class="nav-item${isActive ? ' is-active' : ''}" href="${escapeShell(item.href)}"${isActive ? ' aria-current="page"' : ''}>${ICON_GRID}${escapeShell(item.label)}</a>`
  }).join('')

  // A content page (hub, mini app index) is not about one build: its Browse/Manage
  // rows would lie. It gets the local Library group instead, with the active
  // destination marked; build and status pages keep their session rows verbatim.
  const groups = (page.nav ?? []).length > 0
    ? [
        navGroup('library', 'Library', true, libraryRows),
        navGroup('create', 'Create', true, createRows),
      ].join('\n      ')
    : [
        navGroup('browse', 'Browse', true, browseRows),
        navGroup('create', 'Create', true, createRows),
        manageRows === '' ? '' : navGroup('manage', 'Manage', false, manageRows),
      ].join('\n      ')

  const identity = page.identity.linked ? 'vclaw · linked' : 'vclaw · not connected'
  const where = page.port === null ? 'local' : `local · 127.0.0.1:${page.port}`
  const brand = `<span class="nav-brand" aria-label="VizMaster">${BRAND_MARK}<span class="brand-mark-text">VizMaster</span></span>`
  const documentTitle = page.documentTitle ?? (hasScene ? `${title} — VizShow` : title)

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeShell(documentTitle)}</title>
<link rel="stylesheet" href="${SHELL_ASSET_PREFIX}shell.css">
<script src="${SHELL_ASSET_PREFIX}shell.js"></script>
</head>
<body data-build-id="${page.buildId === null ? '' : escapeShell(page.buildId)}">
  <header class="nav-topbar" data-shell-inert>
    ${brand}
    <span class="nav-title" title="${escapeShell(title)}">${escapeShell(title)}</span>
    <div class="nav-controls">
      <button type="button" class="theme-toggle nav-theme" data-shell="theme" aria-label="Theme: auto (by local time) — switch theme" title="Theme: auto (by local time) — switch theme">◐</button>
      <button type="button" class="nav-menu-btn" data-shell="menu" aria-expanded="false" aria-controls="nav-drawer" aria-label="Toggle navigation menu" title="Navigation">${ICON_MENU}</button>
    </div>
  </header>

  <button type="button" class="nav-scrim" aria-label="Close navigation" tabindex="-1"></button>

  <aside id="nav-drawer" class="nav-drawer" aria-label="VizShow navigation" tabindex="-1" inert>
    <div class="nav-drawer-brand">
      ${brand}
      <button type="button" class="nav-drawer-close" data-shell="close" aria-label="Close navigation">✕</button>
    </div>

    <nav class="nav-groups" aria-label="Primary">
      ${groups}
    </nav>

    <div class="nav-bottom">
      <div class="nav-user">
        <span class="nav-avatar" aria-hidden="true">L</span>
        <span class="nav-user-id">
          <span class="nav-user-name">This device</span>
          <span class="nav-user-sub">${escapeShell(identity)}</span>
        </span>
      </div>
      <span class="nav-hint">${escapeShell(where)}</span>
    </div>
  </aside>

  ${scene}
</body></html>`
}

/**
 * The shell stylesheet. Tokens and the whole drawer shape are the site's
 * (`cloud/landing/src/styles.css`); only the app-chrome layout (a full-height
 * topbar over a framed scene) and the diagnostic table are local additions.
 */
const SHELL_CSS = `:root {
  --bg: #080d14;
  --surface: #0d1b2a;
  --border: #ffffff1a;
  --fg: #ececf1;
  --muted: #9a9aa8;
  --purple: #6c5ce7;
  --green: #00b894;
  --orange: #e17055;
  --mono: 'Roboto Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color-scheme: dark;
}

:root[data-theme='light'] {
  --bg: #f3ede0;
  --surface: #fff9ef;
  --border: #16283a1f;
  --fg: #1b1c22;
  --muted: #5a5b66;
  --purple: #5b48d6;
  --green: #00875f;
  --orange: #c25b32;
  --mono: 'Roboto Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color-scheme: light;
}

* { box-sizing: border-box; }

[hidden] { display: none !important; }

html, body { margin: 0; height: 100%; }

body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--mono);
  font-size: 13px;
  line-height: 1.5;
}

/* ---------- topbar: brand · page title · theme · ☰ ---------- */

.nav-topbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  position: relative;
  z-index: 20;
}

.nav-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--fg);
  font-weight: 700;
  font-size: 13px;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.brand-mark-logo { display: block; width: 22px; height: 22px; }
.brand-mark-logo.is-light { display: none; }
:root[data-theme='light'] .brand-mark-logo.is-dark { display: none; }
:root[data-theme='light'] .brand-mark-logo.is-light { display: block; }

.nav-title {
  flex: 1;
  min-width: 0;
  padding-left: 12px;
  border-left: 1px solid var(--border);
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-controls { display: flex; align-items: center; gap: 8px; margin-left: auto; }

.theme-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.theme-toggle:hover { border-color: var(--purple); }

.nav-menu-btn {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 16px;
  line-height: 1;
  padding: 6px 8px;
  cursor: pointer;
}

.nav-menu-btn:hover { border-color: var(--purple); }

.nav-topbar button:focus-visible,
.nav-topbar a:focus-visible,
.nav-drawer button:focus-visible,
.nav-drawer a:focus-visible,
.nav-scrim:focus-visible {
  outline: 2px solid var(--purple);
  outline-offset: 2px;
}

/* ---------- scrim + 280px overlay drawer (site shape, verbatim) ---------- */

.nav-scrim {
  position: fixed;
  inset: 0;
  z-index: 30;
  margin: 0;
  padding: 0;
  border: 0;
  background: rgb(0 0 0 / 0.45);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  cursor: pointer;
  transition: opacity 180ms ease, visibility 0s linear 180ms;
}

.nav-scrim.is-open {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: opacity 180ms ease;
}

.nav-drawer {
  position: fixed;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 40;
  width: 280px;
  max-width: calc(100vw - 48px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  background: var(--surface);
  border-right: 1px solid var(--border);
  box-shadow: 0 16px 32px rgb(0 0 0 / 0.28);
  transform: translateX(-100%);
  visibility: hidden;
  transition: transform 180ms ease, visibility 0s linear 180ms;
}

.nav-drawer.is-open {
  transform: translateX(0);
  visibility: visible;
  transition: transform 180ms ease;
}

.nav-drawer:focus { outline: none; }

.nav-drawer-brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.nav-drawer-close {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  padding: 6px 8px;
  cursor: pointer;
}

.nav-drawer-close:hover { border-color: var(--purple); color: var(--fg); }

.nav-groups {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.nav-group { display: flex; flex-direction: column; gap: 2px; }

.nav-group-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  padding: 8px 6px;
  cursor: pointer;
}

.nav-group-toggle:hover { color: var(--fg); }

.nav-group-chevron { font-size: 10px; }

.nav-group-list { display: flex; flex-direction: column; gap: 2px; padding: 2px 0 6px; }

.nav-item {
  position: relative;
  display: block;
  width: 100%;
  padding: 9px 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  color: var(--muted);
  font: inherit;
  font-size: 14px;
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.nav-item:hover { color: var(--fg); background: var(--bg); }

.nav-item.is-active {
  color: var(--fg);
  background: var(--bg);
  box-shadow: inset 2px 0 0 var(--purple);
}

.nav-item:disabled { opacity: 0.45; cursor: default; }
.nav-item:disabled:hover { color: var(--muted); background: transparent; }

.nav-icon { margin-right: 8px; vertical-align: -2px; flex: none; }

.nav-bottom {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: auto;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}

.nav-user { display: flex; align-items: center; gap: 10px; min-width: 0; }

.nav-avatar {
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: var(--purple);
  color: var(--bg);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.nav-user-id { display: flex; flex-direction: column; gap: 2px; min-width: 0; }

.nav-user-name {
  color: var(--fg);
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-user-sub {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-hint {
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--muted);
}

/* ---------- the framed scene ---------- */

.shell-frame {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  display: block;
  border: 0;
  background: var(--bg);
}

/* ---------- content pages: heading, segmented switch, card grid ---------- */

.page { max-width: 1080px; }

.page-head { margin: 0 0 20px; }

.page-title { margin: 0 0 6px; font-size: 22px; font-weight: 600; letter-spacing: -0.01em; }

.page-sub { margin: 0; max-width: 640px; color: var(--muted); }

.segmented {
  display: inline-flex;
  gap: 2px;
  margin: 0 0 24px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
}

.segmented-item {
  padding: 6px 16px;
  border-radius: 999px;
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-decoration: none;
}

.segmented-item:hover { color: var(--fg); }

.segmented-item.is-active { background: var(--purple); color: #fff; }

.page-section { margin: 0 0 32px; }
.page-section:last-child { margin-bottom: 0; }

.section-title {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.card-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--fg);
  text-decoration: none;
  transition: border-color 120ms ease, transform 120ms ease;
}

.card:hover { border-color: var(--purple); transform: translateY(-1px); }

.card:focus-visible { outline: 2px solid var(--purple); outline-offset: 2px; }

/* A poster stand-in drawn from the theme tokens: abstract gradients plus a faint
   grid, so a card has visual weight without an external image or an inline style. */
.card-visual {
  display: block;
  aspect-ratio: 16 / 10;
  background-color: var(--bg);
  background-image:
    radial-gradient(90% 120% at 16% 8%, var(--purple), transparent 62%),
    radial-gradient(80% 110% at 92% 82%, var(--green), transparent 58%),
    repeating-linear-gradient(90deg, rgb(255 255 255 / 0.05) 0 1px, transparent 1px 22px),
    linear-gradient(140deg, var(--surface), var(--bg));
}

.card:nth-child(3n + 2) .card-visual {
  background-image:
    radial-gradient(85% 115% at 82% 10%, var(--green), transparent 60%),
    radial-gradient(90% 110% at 12% 88%, var(--orange), transparent 62%),
    repeating-linear-gradient(45deg, rgb(255 255 255 / 0.05) 0 1px, transparent 1px 18px),
    linear-gradient(200deg, var(--surface), var(--bg));
}

.card:nth-child(3n + 3) .card-visual {
  background-image:
    radial-gradient(100% 120% at 50% 0%, var(--orange), transparent 58%),
    radial-gradient(80% 100% at 0% 100%, var(--purple), transparent 60%),
    repeating-linear-gradient(0deg, rgb(255 255 255 / 0.05) 0 1px, transparent 1px 20px),
    linear-gradient(160deg, var(--bg), var(--surface));
}

.card-body { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 12px 14px 14px; }

.card-title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.card-meta { display: flex; align-items: center; gap: 8px; min-width: 0; }

.chip {
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--muted);
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.card-sub {
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty-state {
  display: grid;
  place-items: center;
  gap: 6px;
  padding: 48px 24px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  color: var(--muted);
  text-align: center;
}

.empty-state strong { color: var(--fg); font-weight: 600; }

.page-note { margin: 12px 0 0; color: var(--muted); }

.public-card { max-width: 420px; }

@media (max-width: 900px) {
  .card-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 560px) {
  .card-grid { grid-template-columns: minmax(0, 1fr); }
}

/* ---------- diagnostic page (no servable build) ---------- */

.shell-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 28px 24px 48px;
}

.status-heading { margin: 0 0 8px; font-size: 18px; font-weight: 600; }

.status-badge {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  color: #fff;
  font-size: 12px;
  font-weight: 500;
}

.status-badge.is-done { background: #2f7d4f; }
.status-badge.is-incomplete { background: #9a6a12; }
.status-badge.is-broken { background: #9b2c2c; }
.status-badge.is-missing { background: #5b5b5b; }

.status-table { border-collapse: collapse; max-width: 720px; }

.status-table th {
  text-align: left;
  vertical-align: top;
  padding: 6px 16px 6px 0;
  color: var(--muted);
  font-weight: 500;
  white-space: nowrap;
}

.status-table td { padding: 6px 0; white-space: pre-wrap; word-break: break-word; }

.status-note { max-width: 720px; color: var(--muted); }

@media (max-width: 420px) {
  .nav-drawer { width: 224px; }
  .brand-mark-text { display: none; }
}

@media (max-width: 320px) {
  .nav-drawer { width: 100vw; max-width: none; }
  .nav-scrim, .nav-scrim.is-open { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .nav-drawer, .nav-drawer.is-open, .nav-scrim, .nav-scrim.is-open { transition: none; }
}`

/**
 * The shell behaviour: theme (same storage contract as the site), drawer open/close
 * with focus return, the group collapse state, and the three local rows. Plain ES5:
 * it runs before the body exists (from `<head>`, so the theme lands before paint)
 * and needs no build step.
 */
const SHELL_SCRIPT = `(function () {
  'use strict'

  var THEME_KEY = 'vm-theme-mode'
  var GROUPS_KEY = 'vm-drawer-groups'
  var ICONS = { light: '☀', dark: '☾', system: '◐' }
  var MODE_LABEL = { light: 'light', dark: 'dark', system: 'auto (by local time)' }

  /* The MODE is the stored contract (same key and trio vocabulary as the site);
     'system' resolves by local time, the OS preference being the fallback. */
  function readMode() {
    try {
      var stored = localStorage.getItem(THEME_KEY)
      if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
    } catch (error) { /* storage unavailable: behave as 'system' */ }
    return 'system'
  }

  function clockTheme() {
    var hour = new Date().getHours()
    if (Number.isFinite(hour)) return hour >= 6 && hour < 18 ? 'light' : 'dark'
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }

  function effective(mode) {
    return mode === 'light' || mode === 'dark' ? mode : clockTheme()
  }

  var mode = readMode()
  var userChosen = false

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', effective(mode))
    var button = document.querySelector('[data-shell="theme"]')
    if (button === null) return
    var icon = ICONS[mode]
    var label = 'Theme: ' + (MODE_LABEL[mode] === undefined ? mode : MODE_LABEL[mode]) + ' — switch theme'
    button.textContent = icon === undefined ? '◐' : icon
    button.setAttribute('aria-label', label)
    button.setAttribute('title', label)
  }

  /* Runs from <head>, before the first paint: no theme flash, and the pane's
     vm-theme-mode (written on dom-ready) is picked up again below. */
  applyTheme()

  function readGroups() {
    try {
      var raw = sessionStorage.getItem(GROUPS_KEY)
      if (raw !== null) {
        var parsed = JSON.parse(raw)
        if (parsed !== null && typeof parsed === 'object') {
          return {
            browse: parsed.browse !== false,
            create: parsed.create !== false,
            manage: parsed.manage === true,
            library: parsed.library !== false
          }
        }
      }
    } catch (error) { /* private mode: group state lives in this page only */ }
    return { browse: true, create: true, manage: false, library: true }
  }

  function onReady() {
    applyTheme()

    var drawer = document.getElementById('nav-drawer')
    var scrim = document.querySelector('.nav-scrim')
    var toggle = document.querySelector('[data-shell="menu"]')
    var closeButton = document.querySelector('[data-shell="close"]')
    var open = false
    var wasOpen = false

    function frozenChrome() {
      return Array.prototype.slice.call(document.querySelectorAll('[data-shell-inert]'))
    }

    function setOpen(next) {
      open = next
      if (toggle) toggle.setAttribute('aria-expanded', next ? 'true' : 'false')
      if (drawer) {
        drawer.classList.toggle('is-open', next)
        if (next) drawer.removeAttribute('inert')
        else drawer.setAttribute('inert', '')
      }
      if (scrim) scrim.classList.toggle('is-open', next)
      var frozen = frozenChrome()
      for (var index = 0; index < frozen.length; index += 1) {
        if (next) frozen[index].setAttribute('inert', '')
        else frozen[index].removeAttribute('inert')
      }
      document.body.style.overflow = next ? 'hidden' : ''
      if (next && drawer) drawer.focus()
      else if (wasOpen && toggle) toggle.focus()
      wasOpen = next
    }

    if (toggle) toggle.addEventListener('click', function () { setOpen(!open) })
    if (closeButton) closeButton.addEventListener('click', function () { setOpen(false) })
    if (scrim) scrim.addEventListener('click', function () { setOpen(false) })
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && open) setOpen(false)
    })

    var links = document.querySelectorAll('.nav-drawer a')
    for (var link = 0; link < links.length; link += 1) {
      links[link].addEventListener('click', function () { setOpen(false) })
    }

    var themeButton = document.querySelector('[data-shell="theme"]')
    if (themeButton) {
      themeButton.addEventListener('click', function () {
        userChosen = true
        mode = mode === 'light' ? 'dark' : mode === 'dark' ? 'system' : 'light'
        try { localStorage.setItem(THEME_KEY, mode) } catch (error) { /* storage unavailable */ }
        applyTheme()
      })
    }

    /* The pane writes vm-theme-mode on dom-ready, just after this script runs, so
       adopt it once the write has landed. A local choice always wins. */
    function adoptStoredMode() {
      if (userChosen) return
      var stored = readMode()
      if (stored === mode) return
      mode = stored
      applyTheme()
    }
    adoptStoredMode()
    window.setTimeout(adoptStoredMode, 400)
    window.addEventListener('storage', function (event) {
      if (event.key === THEME_KEY) adoptStoredMode()
    })
    var media = window.matchMedia('(prefers-color-scheme: dark)')
    if (media.addEventListener) {
      media.addEventListener('change', function () { if (mode === 'system') applyTheme() })
    }
    window.setInterval(function () { if (mode === 'system') applyTheme() }, 60000)

    var groups = readGroups()
    var toggles = document.querySelectorAll('[data-group-toggle]')
    for (var item = 0; item < toggles.length; item += 1) {
      (function (button) {
        var key = String(button.getAttribute('data-group-toggle'))
        var list = document.getElementById(String(button.getAttribute('aria-controls')))
        function paint(expanded) {
          button.setAttribute('aria-expanded', expanded ? 'true' : 'false')
          var chevron = button.querySelector('.nav-group-chevron')
          if (chevron) chevron.textContent = expanded ? '▾' : '▸'
          if (list) list.hidden = !expanded
        }
        paint(groups[key] !== false)
        button.addEventListener('click', function () {
          groups[key] = groups[key] === false
          paint(groups[key])
          try { sessionStorage.setItem(GROUPS_KEY, JSON.stringify(groups)) } catch (error) { /* storage unavailable */ }
        })
      })(toggles[item])
    }

    /* Local rows. "Back to sessions" walks this pane's own history — the loopback
       origin cannot steer desktop UI, so it never claims a session deep-link. */
    var back = document.querySelector('[data-action="back"]')
    if (back) {
      if (window.history.length <= 1) {
        back.setAttribute('disabled', '')
        back.setAttribute('title', 'No previous page in this pane yet')
      } else {
        back.addEventListener('click', function () { window.history.back() })
      }
    }

    var refresh = document.querySelector('[data-action="refresh"]')
    if (refresh) refresh.addEventListener('click', function () { window.location.reload() })

    var copy = document.querySelector('[data-action="copy-id"]')
    var copyLabel = document.querySelector('[data-shell="copy-label"]')
    if (copy) {
      copy.addEventListener('click', function () {
        var id = document.body.getAttribute('data-build-id') || ''
        if (id === '' || navigator.clipboard === undefined) return
        navigator.clipboard.writeText(id).then(function () {
          if (copyLabel === null) return
          copyLabel.textContent = 'Copied'
          window.setTimeout(function () { copyLabel.textContent = 'Copy build id' }, 1500)
        }, function () { /* clipboard refused */ })
      })
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady)
  else onReady()
})()`

/**
 * The two reserved assets, served from `SHELL_ASSET_PREFIX`. Strings rather than
 * files: the Electron main bundle is one compiled chunk, so a `.css` beside the
 * source would not exist at runtime in a packaged app.
 */
export const SHELL_ASSETS: Readonly<Record<string, { contentType: string; body: string }>> = {
  'shell.css': { contentType: 'text/css; charset=utf-8', body: SHELL_CSS },
  'shell.js': { contentType: 'text/javascript; charset=utf-8', body: SHELL_SCRIPT },
}
