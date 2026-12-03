/**
 * S2 contract — the loopback UI server + asset table shared by the UI bundle
 * (`people/src/ui`), the server (`electron/main/people/ui-server.ts`) and the
 * Electron chrome that opens the tab. Authored once; the three units consume it.
 *
 * B3: the server derives everything from the S1 rooms seam (the OMP extension's
 * logic in this tree); Electron only opens a webview at `bootUrl`.
 */

/** Files the server serves from the built UI bundle directory. */
export const PEOPLE_UI_ASSETS = {
  index: 'index.html',
  js: 'app.js',
  css: 'app.css',
} as const

/** Default location of the built bundle, relative to the VizApp repo root. */
export const PEOPLE_UI_DIST_DIR = 'people/dist/ui'

/** The People UI server handle. */
export interface PeopleUiServer {
  port: number
  /** Full URL including the fragment token: `http://127.0.0.1:<port>/bootstrap#token=…` */
  bootUrl: string
  /** Idempotent. */
  close(): Promise<void>
}

/** Options accepted by `startPeopleUiServer`. */
export interface PeopleUiServerOptions {
  /** Absolute directory holding the built bundle (PEOPLE_UI_ASSETS). */
  assetDir: string
  /** Version string shown in the pane footer (from the people package). */
  version?: string
  /**
   * Extra `/api/*` handler composed AHEAD of the built-in `/api/session`
   * route's absence: the S1 rooms routes (`createRoomsApiHandler`) are passed
   * here by the caller, so this module never imports the service.
   */
  apiHandler?: (request: { method: 'GET' | 'POST'; pathname: string; body: unknown }) => Promise<{ status: number; json: unknown }>
  /** Injected for tests: the S0 server factory. Defaults to the real one. */
  serverFactory?: (options: { onApiRequest?: unknown }) => Promise<{ port: number; bootUrl: string; close(): Promise<void> }>
}

/** Route the UI uses to discover the package version + whether rooms are live. */
export const PEOPLE_UI_META_ROUTE = '/api/people/meta'

/** Shape of `GET /api/people/meta`. */
export interface PeopleUiMeta {
  version: string
  /** `live` | `degraded` | `off` — mirrors the S1 rooms snapshot state. */
  rooms: 'live' | 'degraded' | 'off'
  /** Honest reason when not live (paths only, never contents). */
  degraded?: string
  /** Deep link to the web client; the pane never embeds it. */
  webDoorUrl: string
  /**
   * What the sharing gate currently permits (RULED 2026-12-03: `sig2` is
   * mandatory for prompt-bearing frames; DM rooms are deferred). The UI reads
   * this so it can never offer a prompt share the seam would refuse.
   */
  sharing: {
    /** Whether the SDK exposes `sig2` (pinned 2.5.0 does NOT). */
    sig2: boolean
    /** Prompt-bearing shares allowed ⇒ requires `sig2`. */
    promptShares: boolean
    /** Room-only v1: no DM target exists. */
    roomOnly: true
  }
}

/** The web door (Obby) target — deep link only. */
export const PEOPLE_WEB_DOOR_URL = 'https://arc.vclawhub.com'
