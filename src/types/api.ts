/**
 * Session partition shared by the in-app browser webviews. The renderer's
 * webview attribute must match the main process's will-attach-webview gate
 * exactly, or webview attach is silently blocked.
 */
import type { SharedWithMeShow } from '@vizmaster/vizshow-contract'
import type { ManualUpdateAvailability } from './manual-update'

export const BROWSER_PARTITION = 'persist:prime-work-browser'

export type ThemeMode = 'system' | 'light' | 'dark' | 'catppuccin-mocha'

/**
 * What the NATIVE chrome understands. A named theme (e.g. catppuccin-mocha) never crosses
 * this boundary as itself: the renderer resolves it to its family ('light' | 'dark') for
 * the Windows title-bar overlay, while the DOM carries the full id in `data-theme`.
 */
export type TitleBarTheme = 'light' | 'dark'
export type WorkspaceView = 'session' | 'projects' | 'activity' | 'scheduled' | 'plugins' | 'settings'
export type InspectorTab = 'summary' | 'changes' | 'browser' | 'vclaw' | 'files' | 'inbox' | 'people' | 'vizshows' // 'inbox' is legacy: absorbed into 'people'; kept so stored state parses.
export type SessionStatus = 'idle' | 'running' | 'waiting' | 'complete' | 'failed' | 'unknown'

/**
 * The frozen vclaw inbox vocabulary — three labels and nothing finer-grained until a
 * durable consumer exists on the fabric. 'complete' is deliberately not a member: with
 * the session closed the spool is what was captured, not what was sent.
 */
export type VclawInboxState = 'live' | 'cached' | 'unavailable'

/**
 * One progress step of the 'Sign up / Sign in' flow (`vclaw-identity.ts` is the
 * source). Steps are pushed while the flow still runs, because the human OIDC
 * sign-in can take minutes: `auth` must be opened in the pane the moment the
 * verb prints it, and the `claim` link only exists after sign-in succeeds.
 */
export type ConnectAgentStep =
  | { step: 'auth'; url: string }
  | { step: 'claim'; url: string }
  | { step: 'authenticated' }
  | { step: 'error'; message: string }

/** Outcome of the 'Sign up / Sign in' flow: human sign-in, then agent claim. */
export interface ConnectAgentOutcome {
  /** `link` = open claimUrl in the Browser pane; `authenticated` = identity ready now. */
  status: 'link' | 'authenticated' | 'error'
  claimUrl?: string
  /** Typed stop code, absent on success. `cancelled` is user-requested, never a toast. */
  code?: 'credentials_invalid' | 'signin_failed' | 'signin_timeout' | 'signin_listener_busy'
    | 'signup_refused_in_verification' | 'signup_incomplete' | 'claim_unconfirmed' | 'cancelled'
  /** The verb's own human text, for toasts/console. */
  message: string
}

export interface VclawInboxMessage {
  kind: string
  seq: number
  id?: string
  ts?: string
  /** Asserted by the sender (A2A publish is tenant-wide), never verified — render as a claim. */
  from?: string
  fromName?: string
  subject?: string
  body?: string
  digest?: string
  conversationId?: string
  read?: boolean
}

/** Runtimes a capability-validated intent can name. */
export type PromptSuggestionVizKind = 'elucim' | 'three' | 'vectorplay'

export type PromptSuggestionVizParams = Record<string, number | boolean | string>

/**
 * What a suggestion would ACTUALLY render, when the service attached a capability-validated
 * intent. Display-only by contract: the parser drops a malformed intent without dropping the
 * suggestion, and nothing here is ever sent back or acted on.
 */
export interface PromptSuggestionViz {
  tutorialId: string
  kind: PromptSuggestionVizKind
  params: PromptSuggestionVizParams
}

/**
 * One per-prompt build produced by the payload's `buildVizShow` tool under
 * `~/.vizmaster/vizshow/<id>/`: BUILD.json says it is `done`, and the static server serves it.
 * Everything here is read from an untrusted file, so every field is optional except the id.
 */
export interface VizshowBuild {
  id: string
  /** Lowercased `status` from BUILD.json; only `done` builds are offered. */
  status: string
  /** Entry document relative to the build directory (defaults to `index.html`). */
  entry: string
  prompt?: string
  createdAt?: string
  /** When the build sits in the trash registry (`.trash/<id>.json`), the ISO-8601 delete time. */
  deletedAt?: string
  /** Render intent stamped into BUILD.json by the build tool, when it had one. */
  intent?: VizshowBuildIntent
}

/** The render families the build tool can register; decks are local-only and never synced. */
export type VizshowRenderKind = 'elucim' | 'vectorplay' | 'three'
export type VizshowBuildKind = VizshowRenderKind | 'deck'

/** The intent a build carries so a sync can recreate it as a registry draft. */
export interface VizshowBuildIntent {
  tutorialId: string
  kind: VizshowBuildKind
  params: Record<string, string | number | boolean>
  frame?: number
}

/* ------------------------------------------------------------------ *
 * Local registry sync (`window.prime.registry`, optional: absent until
 * the main-process sync service ships).
 * ------------------------------------------------------------------ */

export type RegistryLinkStatus = 'draft' | 'submitted' | 'published'

/** One build's link to its registry record. */
export interface RegistryLink {
  buildId: string
  ulid: string
  status: RegistryLinkStatus
  /** Present when the local revision and the registry disagree. */
  conflict?: unknown
}

/** A build the main process can upload as a draft (it carries a render intent). */
export interface RegistryEligibleBuild {
  buildId: string
  kind: string
  prompt?: string
}

/** One VizShow another member shared with this account (registry display projection). */
export type SharedVizShow = SharedWithMeShow

/** One registered member the signed-in owner may name as a recipient. */
export interface MemberOption {
  /** The member's keyed pseudonym: the same digest a share grant stores. */
  subHmac: string
  displayName: string
}

/** One active recipient grant on a show (the registry's ShareGrantView). */
export interface ShareGrantViewEntry {
  access: 'recipient'
  granteeSubHmac: string
  grantedAt: string
}

/**
 * An unlisted member/public share as its author sees it. There is no feed row
 * to list it in; the share is reachable only through this link metadata.
 */
export interface ShareLinkView {
  showId: string
  access: 'member' | 'public'
  createdAt: string
  unlisted: true
}

/** The member directory result, with the caller's share-management permission. */
export interface MemberSearchResult {
  members: MemberOption[]
  canManageAccess: boolean
}

/** A show's active recipient grants plus its optional unlisted link. */
export interface ShareListResult {
  shares: ShareGrantViewEntry[]
  access: ShareLinkView | null
  canManageAccess: boolean
}

export interface RegistryState {
  links: RegistryLink[]
  eligible: RegistryEligibleBuild[]
  lastSyncedAt: string | null
  /** True when the last sync needed a sign-in the desktop does not have. */
  authRequired?: boolean
  error?: string
  /** VizShows other members shared with the signed-in account, newest update first. */
  shared?: SharedVizShow[]
  /** Sign-in state behind the shared list: ok, signed out, or snapshot fetch error. */
  sharedAuth?: 'ok' | 'signed_out' | 'error'
  /**
   * What the member directory last reported for this account: whether it may
   * create member/public (super-admin) shares. Absent until a member search or
   * show-share listing has answered.
   */
  canManageAccess?: boolean
}

export interface RegistrySyncResult {
  status: 'ok' | 'auth_required' | 'conflict' | 'error'
  synced: number
  skipped: number
  failed: number
  error?: string
  state?: RegistryState
}

/**
 * One creator-composed SHOW (`~/.vizmaster/shows/<id>/SHOW.json`): a named, ordered list of
 * VizShow builds. Untrusted input like every manifest — `parseShowManifest` drops what it cannot
 * prove, and the id must match its own directory name.
 */
export interface VizshowShow {
  id: string
  name: string
  slug: string
  prompt?: string
  createdAt?: string
  updatedAt?: string
  /** Build ids the show is composed of, in the creator's order. */
  builds: string[]
}

/** Every show the watcher has announced, newest change first, plus the single latest one. */
export interface VizshowShowsSnapshot {
  shows: VizshowShow[]
  latest: VizshowShow | null
}

/** What the renderer knows about the vizshow surface: the ready builds and the server's port. */
/** Per-session resolution: a finished build, an unfinished/broken one, or no build at all. */
export type VizshowSessionStatus = 'done' | 'incomplete' | 'broken' | 'missing'
export type VizshowSessionResult =
  | { ok: true; url: string; status: VizshowSessionStatus; matchedBy: 'prompt' | 'window' | null; build?: VizshowBuild; buildId?: string }
  | { ok: false; error: string }

export interface VizshowSnapshot {
  latest: VizshowBuild | null
  /** Every ready build under the output root, newest change first. */
  builds: VizshowBuild[]
  /** Soft-deleted builds (marker under `.trash/`), newest delete first; never in `builds`. */
  trash: VizshowBuild[]
  port: number | null
  baseUrl: string | null
}

/** Outcome of the live-project preview (5174). `note` explains a navigate-anyway outcome. */
export interface VizMasterPreviewResult {
  ok: boolean
  url: string
  started: boolean
  note?: 'already_serving' | 'started' | 'not_ready'
  error?: 'no_project' | 'npm_missing' | 'spawn_failed'
}

/** One parameter a catalogue manifest accepts. `values` lists the legal strings, when closed. */
export interface PromptCatalogueParam {
  key: string
  type: 'number' | 'boolean' | 'string'
  min?: number
  max?: number
  values?: string[]
}

/**
 * One capability manifest from `vizregistry.prompts.catalogue`. The desktop caches these so a
 * later UI can offer in-range intents without paying the ~2 s authenticated fetch again.
 */
export interface PromptCatalogueEntry {
  tutorialId: string
  kind: PromptSuggestionVizKind
  params: PromptCatalogueParam[]
}

/**
 * The catalogue as the renderer sees it. A failed fetch is a VALUE: an empty list plus a typed
 * code (`timeout`, `unauthorized`, …), never a throw and never a stale lie.
 */
export interface PromptCatalogueResult {
  entries: PromptCatalogueEntry[]
  error?: string
}

/**
 * A teacher's pushed suggestion, as it arrives over
 * `tenant.<segment>.prompts.suggest.<selfSubHmac>` (VIZREGISTRY_PROMPT_COLLAB_2026-11-06 §8).
 * The desktop renders `from` as a CLAIM: for an agent teacher the NKey assertion and the owner
 * binding are verified by the service, not here.
 */
export interface PromptSuggestion {
  suggestionId: string
  roomId: string
  requestId: string
  prompt: string
  rationale?: string
  locale?: string
  from: { kind: 'human' | 'agent'; nkey?: string; ownerHandle?: string; display?: string }
  confidence?: number
  expiresAt?: string
  /** Optional capability-validated intent; absent for older/simple suggestions. */
  vizshow?: PromptSuggestionViz
}

/** The lifecycle the service records for a suggestion (§3 rule 6). */
export type PromptSuggestionOutcome = 'accepted' | 'rejected' | 'superseded'

/**
 * Result of a NATS request made on the renderer's behalf. Failures are VALUES, never
 * thrown: a refusal (`not_mutual`, `room_closed`, …) is a typed code the UI can branch on,
 * and the transport's own failures collapse to `timeout` / `unavailable`.
 */
export type PromptSuggestionInvokeResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string }

/**
 * The consent session (§8): `room.open` is how a student grants a mutually-followed peer — and
 * that peer's agent — the right to see drafts. Nothing is published before it opens.
 */
export interface PromptSuggestionSession {
  roomId: string
  peer: string
  expiresAt: string
}

/**
 * The renderer's consent verb. `open` carries the PEER (the teacher's nkey); `close` carries the
 * room to close, defaulting to the open session so a revocation cannot be talked out of.
 */
export type PromptSuggestionConsentRequest =
  | { action: 'open'; peer: string; conversationId: string; ttlS?: number }
  | { action: 'close'; roomId?: string }

/**
 * What the renderer learns about the last draft flush. The send is fire-and-forget, so this
 * event is the ONLY feedback: `rate_limited` and `too_large` are the refusals a student hits.
 */
export interface PromptDraftOutcome {
  state: 'sent' | 'refused'
  /** Typed code when refused (`rate_limited`, `too_large`, `room_closed`, `timeout`, …). */
  error?: string
  at: string
}

/** One live draft view, sent only while a consent session is open. */
export interface PromptDraftInput {
  text: string
  locale?: string
  cursor?: number
  vizshowId?: string
}

export interface VclawInboxSnapshot {
  state: VclawInboxState
  /**
   * Which credentials file the identity came from (operator ruling 2026-11-30):
   * 'member' = `<sdkRoot>/config/credentials.json`, 'vclaw-legacy' = the generic
   * `~/.config/vclaw` fallback, null = no identity (state is UNAVAILABLE). Names a
   * root at most — never a path dump and never key material.
   */
  identitySource: 'member' | 'vclaw-legacy' | null
  /** Absolute spool path, or '' when no identity is on this host. */
  spoolPath: string
  messages: VclawInboxMessage[]
  lastSeq: number
  unread: number
  sessionOpen: boolean
  observedAt: string
  /**
   * Highest server-side seq this spool is known to be caught up to, once
   * `vclaw inbox --sync` exists. Absent today (no endpoint). It sits BESIDE `seq`,
   * never replacing it, and it makes CACHED provable — it never adds a state.
   *
   * `seq` is AUTHORITATIVE for ordering: the server re-seeds a lost counter from
   * retained records, so `serverSeq` is only a sync cursor and must never sort rows.
   */
  serverSeq?: number
  /**
   * Highest seq the GATEWAY has declared it no longer retains (`since=0` replay marker).
   * Absent = no declared loss. Present = a persistent loss line ABOVE the list, with the
   * rows kept: a silently skipped numbering gap is the same lie as an empty pane.
   */
  expiredThrough?: number
  /**
   * A condition the pane must SAY OUT LOUD rather than silently absorb — currently a
   * spool whose permissions have drifted from 0600. Absent when everything is nominal.
   */
  warning?: string
}

export const HARNESS_IDS = ['omp', 'prime', 'pi'] as const
export type HarnessId = (typeof HARNESS_IDS)[number]

/**
 * OMP tool-approval preference. 'inherit' defers to OMP's own
 * `~/.omp/agent/config.yml`; the other values are passed to the omp CLI as
 * `--approval-mode` when starting an OMP runtime.
 */
export const OMP_APPROVAL_MODES = ['inherit', 'always-ask', 'write', 'yolo'] as const
export type OmpApprovalMode = (typeof OMP_APPROVAL_MODES)[number]

export interface HarnessStatus {
  path: string | null
  version: string | null
  problem?: {
    path: string
    reason: string
  }
}

/**
 * The product this build is. Deliberately small and serialisable: the renderer needs to
 * NAME the product (onboarding, about) but must not branch on policy — `harnesses` above is
 * already the offered set, filtered by main from this profile.
 */
export interface ProductProfileSummary {
  readonly id: string
  readonly source: 'packaged' | 'development' | 'built-in'
  readonly harnesses: HarnessId[]
  readonly defaultProject?: { readonly name: string; readonly version: string }
}

export interface AppMeta {
  version: string
  platform: NodeJS.Platform
  homeDir: string
  harnesses: Record<HarnessId, HarnessStatus>
  /** Absent only in fixtures that predate product profiles; a real app always sets it. */
  product?: ProductProfileSummary
}

export type ApplicationMenuName = 'file' | 'edit' | 'view' | 'window' | 'help'

export interface ProjectScripts {
  setup: string
  run: string
  /** Exact setup command most recently started for this project. */
  setupLastRun?: string
  /** Missing while the latest setup command is running or was interrupted. */
  setupLastExitCode?: number
}

export interface ProjectRecord {
  id: string
  /** Agent harness this project grant belongs to; grants never cross harnesses. */
  harness: HarnessId
  name: string
  path: string
  folders: string[]
  primaryFolder: string
  pinned: boolean
  createdAt: string
  lastOpenedAt: string
  sessionCount: number
  gitBranch?: string
  inferred?: boolean
  readOnly?: boolean
  scripts?: ProjectScripts
}

export interface SessionRecord {
  id: string
  /** Agent harness that owns this session; populated by the owning session service. */
  harness: HarnessId
  filePath: string
  projectPath: string
  title: string
  createdAt: string
  updatedAt: string
  lastUserMessageAt?: string
  status: SessionStatus
  model?: string
  provider?: string
  thinkingLevel?: string
  depth: number
  pinned?: boolean
  unread?: boolean
  /** Monotonic renderer lifecycle revision used to distinguish attention events. */
  eventRevision?: number
  /** Lifecycle revision that authored the current status; absent when the catalog owns it. */
  statusEventRevision?: number
  preview?: string
  archived?: boolean
  syncRevision?: number
}

export interface PromptImage {
  type: 'image'
  mimeType: string
  data: string
}

export interface BrowserAnnotationRect {
  x: number
  y: number
  width: number
  height: number
}

/** Element info captured from the embedded browser page. Every field is untrusted page data: bounded on capture, rendered as plain text only. */
export interface BrowserAnnotationElement {
  selector: string
  tagName: string
  id: string
  classes: string[]
  text: string
  href?: string
  src?: string
  rect: BrowserAnnotationRect
}

export interface BrowserAnnotation {
  id: string
  comment: string
  element: BrowserAnnotationElement
  pageUrl: string
  pageTitle: string
  /** True once the page navigated away after capture: the live marker is gone but the captured info remains valid. */
  stale: boolean
  createdAt: number
}

export type PrimeCompactionReason = 'manual' | 'threshold' | 'overflow' | 'requested'
export type PrimeCompactionStatus = 'running' | 'done' | 'failed' | 'cancelled'
export type PrimeCompactionOutcome = 'failed' | 'cancelled' | 'skipped'

export type MessagePart =
  | { type: 'text'; partId?: string; text: string }
  | { type: 'thinking'; partId?: string; text: string }
  | { type: 'toolCall'; partId?: string; id?: string; name: string; args?: unknown }
  | { type: 'toolResult'; partId?: string; name?: string; text: string; isError?: boolean; streaming?: boolean }
  | { type: 'agentMessage'; partId?: string; text: string; agentName?: string }
  | { type: 'image'; partId?: string; mimeType?: string; data?: string; dataTruncated?: boolean }
  | {
      type: 'compaction'
      partId?: string
      status: PrimeCompactionStatus
      reason?: PrimeCompactionReason
      outcome?: PrimeCompactionOutcome
      tokensBefore?: number
      firstKeptEntryId?: string
      summary?: string
      error?: string
      customInstructions?: string
      willRetry?: boolean
    }

export interface TranscriptMessage {
  id: string
  role: 'user' | 'assistant' | 'agent' | 'goal' | 'tool' | 'system'
  /** Renderer-local steering lifecycle. Persisted transcripts remain harness-owned. */
  steerState?: 'accepted' | 'read'
  /** Lightweight renderer-only boundary showing where an accepted steer was consumed. */
  kind?: 'steer-read-marker' | 'vclaw_room' | 'vclaw_cmd'
  /** Display-only room-stream row metadata (`vclaw_room` entries, never a prompt). */
  room?: {
    roomId?: string
    from?: string
    kind?: 'human' | 'agent' | 'unknown'
    seq?: number
    /** `sig` verdict for the frame (local-only upstream, never on the wire). */
    frameVerified?: boolean
    /** Annotation verdict: null = no annotation; false = unsigned prompt. */
    annotationVerified?: boolean | null
    /** Present when the frame carried a share pointer (annotation or ref tag). */
    share?: {
      hasPrompt: boolean
      promptBytes: number
      registryId?: string
      outputRef?: string
      hasSig2: boolean
    }
  }
  /** Present only on `vclaw_cmd` rows: the `/vclaw` verb and its exit verdict. */
  command?: {
    verb: string
    ok?: boolean
  }
  timestamp?: string | number
  agentName?: string
  startedAt?: string | number
  completedAt?: string | number
  parts: MessagePart[]
  streaming?: boolean
}

export interface PrimeContextUsage {
  tokens: number | null
  contextWindow: number
  percent: number | null
}

export interface SessionUsageTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
}

/** Cumulative cost and token totals for the in-context session, as reported by get_session_stats. */
export interface SessionUsage {
  /** USD cost summed from catalog pricing; null when the harness reports none. */
  cost: number | null
  tokens?: SessionUsageTokens
}

/** Where a live slash command came from; only the agent-backed sources reach the command lane. */
export type AvailableCommandSource = 'builtin' | 'skill' | 'extension' | 'custom' | 'mcp_prompt' | 'file'

export interface AvailableCommandSubcommand {
  name: string
  description?: string
  usage?: string
}

/** One entry of the runtime's live command catalog (`get_available_commands`). */
export interface AvailableCommand {
  name: string
  aliases?: string[]
  description?: string
  input?: { hint: string }
  subcommands?: AvailableCommandSubcommand[]
  source: AvailableCommandSource
}

export interface RuntimeInfo {
  runtimeId: string
  harness: HarnessId
  sessionId?: string
  sessionFile?: string
  cwd: string
  isStreaming: boolean
  sessionActions?: SessionActionSnapshot
  isCompacting?: boolean
  model?: { provider?: string; id?: string; name?: string } | null
  /** Renderer-local notice; never persisted or used to update the model picker. */
  executingModel?: { provider?: string; id: string; label: string; isFallback: true } | null
  thinkingLevel?: string
  availableThinkingLevels?: PrimeThinkingLevel[]
  fastModeSupported?: boolean
  imageInputSupported?: boolean
  fastModeAvailable?: boolean
  serviceTier?: PrimeServiceTier
  contextUsage?: PrimeContextUsage
  sessionUsage?: SessionUsage
}

export const PRIME_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type PrimeThinkingLevel = (typeof PRIME_THINKING_LEVELS)[number]
export type PrimeServiceTier = 'auto' | 'default' | 'flex' | 'scale' | 'priority' | null
export type ProviderAuthMethod = 'oauth' | 'api_key' | 'external'
export type ProviderAuthSource = 'stored' | 'runtime' | 'environment' | 'prime_cli' | 'fallback' | 'models_json_key' | 'models_json_command' | 'stale'

export interface PrimeModelDescriptor {
  key: string
  provider: string
  id: string
  name: string
  reasoning: boolean
  input: Array<'text' | 'image'>
  contextWindow: number
  maxTokens: number
  availableThinkingLevels: PrimeThinkingLevel[]
  fastModeSupported: boolean
  available: boolean
  /** VClaw visibility policy for this harness; absent catalogs predate per-model controls. */
  enabled?: boolean
}

export interface PrimeProviderDescriptor {
  id: string
  name: string
  authMethod: ProviderAuthMethod
  configured: boolean
  authSource?: ProviderAuthSource
  authLabel?: string
  modelCount: number
  availableModelCount: number
  enabled: boolean
}

export interface PrimeModelCatalog {
  primeVersion: string
  refreshedAt: string
  models: PrimeModelDescriptor[]
  providers: PrimeProviderDescriptor[]
  warning?: string
}

/** One option-2 family the member can connect with their own API key. */
export interface ProviderSetupFamily {
  readonly id: string
  readonly label: string
  readonly description: string
  /** Stanza id the OMP catalogue reports; matches the vizmaster allowlist. */
  readonly providerId: string
  readonly baseUrl: string
  readonly api: string
  readonly defaultModelIds: readonly string[]
}

/** Static option catalogue the main process serves to the member renderer. */
export interface ProviderSetupOptions {
  readonly families: readonly ProviderSetupFamily[]
  readonly vclawLlm: { readonly baseUrl: string; readonly modelIds: readonly string[] }
}

export interface ProviderSetupResult {
  readonly providerId: string
  readonly modelsYmlPath: string
  readonly keyPath: string
  readonly modelKeys: readonly string[]
}

/** Door status with the estate's failure vocabulary, never a generic "failed". */
export type VclawDoorStatus = { connected: true; modelCount: number } | { connected: false; problem: string }

/** Wallet read from vpay (never the LLM host); 'unavailable' is honest, never a zero. */
export type VclawUsageStatus =
  | { status: 'ok'; balance: string; reserved: string; available: string; unit: string }
  | { status: 'unavailable'; reason: string }

export type ProviderAuthEvent =
  | { flowId: string; providerId: string; type: 'auth'; url: string; instructions?: string }
  | { flowId: string; providerId: string; type: 'progress'; message: string }
  | { flowId: string; providerId: string; type: 'prompt'; promptId: string; message: string; placeholder?: string; allowEmpty?: boolean }
  | { flowId: string; providerId: string; type: 'select'; promptId: string; message: string; options: Array<{ id: string; label: string }> }
  | { flowId: string; providerId: string; type: 'complete' | 'cancelled' }
  | { flowId: string; providerId: string; type: 'error'; error: string }

export interface PrimeEventEnvelope {
  runtimeId: string
  event: Record<string, unknown>
}

export interface SessionChangeEvent {
  filePath?: string
  /** Harness whose session catalog changed; absent events predate harness scoping. */
  harness?: HarnessId
}

export interface SkillRecord {
  id: string
  name: string
  description: string
  kind: 'skill' | 'extension' | 'prompt' | 'package' | 'mcp'
  location: 'bundled' | 'user' | 'project' | 'system'
  path?: string
  enabled: boolean
  icon?: string
  source?: string
  /** MCP server ids this package exists to bridge. Used to collapse duplicate capability rows. */
  associatedMcpServers?: string[]
  associatedPackageSource?: string
  /** Exact bounded map key used only for definition removal; never rendered as display copy. */
  definitionKey?: string
  /** False when an external definition key cannot be represented safely by the app removal API. */
  definitionRemovalAvailable?: boolean
  availability?: {
    available: boolean
    detail: string
    actionUrl?: string
  }
}

export interface PluginWarning {
  scope: 'user' | 'project'
  path: string
  message: string
}

export interface PluginCatalog {
  skills: SkillRecord[]
  warnings: PluginWarning[]
}

export type McpConnectionInput = {
  name: string
  scope: 'user' | 'project'
  projectPath?: string
} & (
  | { type: 'http'; url: string; auth?: 'none' | 'oauth' | 'bearer'; bearerTokenEnvVar?: string }
  | { type: 'stdio'; command: string; args?: string[] }
)

export interface McpStateInput {
  name: string
  scope: 'user' | 'project'
  projectPath?: string
  enabled: boolean
}

export interface CapabilityMutationInput {
  kind: 'package' | 'mcp'
  action: 'enable' | 'disable' | 'remove'
  name: string
  /** Exact bounded MCP map key for definition-only removal. */
  definitionKey?: string
  source?: string
  scope: 'user' | 'project'
  projectPath?: string
}

export interface ExtensionInstallInput {
  source: string
  scope: 'user' | 'project'
  projectPath?: string
}

export interface ProjectFileEntry { path: string; type: 'file' | 'directory' }
export interface ProjectFileListing { entries: ProjectFileEntry[]; skipped: number }

export interface GitWorktree {
  path: string
  name: string
  branch?: string
  head: string
  current: boolean
  detached: boolean
}

export const CHECKOUT_STRATEGIES = ['worktree', 'branch'] as const
export type CheckoutStrategy = (typeof CHECKOUT_STRATEGIES)[number]

export interface LocalGitBranch {
  name: string
  current: boolean
}

export type CheckoutCatalog =
  | { strategy: 'worktree'; activePath: string; checkouts: GitWorktree[] }
  | { strategy: 'branch'; activeName: string; checkouts: LocalGitBranch[] }

export type CheckoutAction =
  | { strategy: 'worktree'; operation: 'open'; path: string }
  | { strategy: 'worktree'; operation: 'create'; branch: string }
  | { strategy: 'branch'; operation: 'switch'; branch: string }
  | { strategy: 'branch'; operation: 'create'; branch: string }

export type CheckoutSelection =
  | { strategy: 'worktree'; path: string }
  | { strategy: 'branch'; branch: string }

export type CheckoutRefusalCode =
  | 'strategy-changed'
  | 'active-work'
  | 'dirty-worktree'
  | 'checkout-not-found'
  | 'checkout-already-exists'

export type CheckoutChangeResult =
  | { kind: 'applied'; project: ProjectRecord; checkout: CheckoutSelection }
  | { kind: 'unchanged'; project: ProjectRecord; checkout: CheckoutSelection }
  | { kind: 'cancelled' }
  | { kind: 'refused'; code: CheckoutRefusalCode; message: string }

export interface GitFileChange {
  path: string
  status: string
  staged: boolean
  additions: number
  deletions: number
}
export interface GitStatus {
  isRepo: boolean
  branch?: string
  upstream?: string
  ahead?: number
  behind?: number
  files: GitFileChange[]
  truncated?: boolean
  error?: string
}
export interface GitDiff { path?: string; staged: boolean; text: string; truncated: boolean; error?: string }

/**
 * The one result shape for subprocess-backed operations (git commit, package
 * install, MCP settings updates). `reason` classifies failures: the subprocess
 * timed out, exceeded its output limit, exited non-zero, or the operation was
 * blocked before or instead of running the subprocess.
 */
export type ProcessFailureReason = 'timeout' | 'overflow' | 'exit' | 'blocked'
export interface ProcessOutcome { ok: boolean; output: string; reason?: ProcessFailureReason }

export interface TerminalSpawnOptions { cwd: string; sessionPath?: string; shell?: string; command?: string; cols?: number; rows?: number }
export interface TerminalDataEvent { terminalId: string; data: string }
export interface TerminalExitEvent { terminalId: string; exitCode: number; signal?: number }
export interface TerminalSelectionContext { tabId: string; label: string; text: string; truncated: boolean }
export interface TerminalPromptContext extends TerminalSelectionContext { cwd?: string }
export interface TerminalActiveContext { label: string; content: string; truncated: boolean }

export type MessageEnterAction = 'queue' | 'steer'
export type PromptDeliveryIntent = 'queue' | 'steer'

export interface PetDefinition {
  /** Stable settings key. Codex pets are namespaced as codex/<folder>. */
  id: string
  /** Package manifest id, used to deduplicate bundled and Codex copies. */
  petId: string
  displayName: string
  description: string
  source: 'built-in' | 'codex'
  kind: 'orb' | 'spritesheet'
}

export interface QueuedPrompt {
  id: string
  text: string
  intent: PromptDeliveryIntent
  /** Stable presentation data while a steer waits for the agent to pick it up. */
  timestamp?: number
  parts?: MessagePart[]
  /** The most recent automatic flush attempt failed admission. */
  flushAttemptFailed?: boolean
}

export interface SessionActionSnapshot {
  queuedCount: number
  steering: string[]
  followUps: string[]
  active?: {
    kind: 'turn' | 'session_command'
    phase: 'preparing' | 'committing' | 'running'
    label?: string
  }
}

export const INTERFACE_FONT_SCALES = [105, 110, 115] as const
export type InterfaceFontScale = typeof INTERFACE_FONT_SCALES[number]
export const LOCALE_PREFERENCES = ['system', 'en', 'zh-CN'] as const
export type LocalePreference = typeof LOCALE_PREFERENCES[number]
export const PROJECT_SORT_MODES = ['recent', 'alphabetical'] as const
export type ProjectSortMode = typeof PROJECT_SORT_MODES[number]

export interface AppSettings {
  theme: ThemeMode
  locale: LocalePreference
  /** Bounded interface text scale; 110 is the designed default. */
  interfaceFontScale: InterfaceFontScale
  /** Order the renderer derives for project lists; 'recent' keeps launch behaviour unchanged. */
  projectSortMode: ProjectSortMode
  sidebarOpen: boolean
  inspectorOpen: boolean
  showFileChangesPopup: boolean
  checkoutStrategy: CheckoutStrategy
  /** Keep the desktop process available for scheduled work after its window closes. */
  keepRunningInBackground: boolean
  /** Ask the operating system to launch VClaw when the user signs in. */
  launchAtLogin: boolean
  terminalOpen: boolean
  defaultInspectorTab: InspectorTab
  browserHome: string
  browserAskForDownloads: boolean
  terminalShell: string
  reduceMotion: boolean
  showReasoningSummaries: boolean
  showToolCalls: boolean
  messageEnterAction: MessageEnterAction
  /** Optional absolute executable overrides; blank keeps automatic discovery. */
  runtimePaths: Record<HarnessId, string>
  /** Legacy visibility preference retained for state compatibility; executable detection is authoritative. */
  enabledHarnesses: HarnessId[]
  /**
   * Legacy diagnostics preference retained for persisted-state compatibility.
   * The Privacy UI deliberately ignores this field; any reporting use needs separate review.
   */
  telemetry: boolean
  /** VClaw-managed ask_user tool, shared by every interactive harness. */
  askUserEnabled: boolean
  /** Expose VClaw's thread-scoped in-app browser controls to new sessions. */
  browserEnabled: boolean
  /** Expose the separately installed TryCUA driver to new sessions through its official CLI. */
  computerUseEnabled: boolean
  /** Providers hidden from Prime Work's Prime model picker. */
  disabledProviders: string[]
  /** Models hidden from Prime Work's Prime model picker, stored as provider/model keys. */
  disabledModels: string[]
  /** Providers hidden from Prime Work's OMP model picker; OMP config is untouched. */
  ompDisabledProviders: string[]
  /** Models hidden from Prime Work's OMP model picker; OMP config is untouched. */
  ompDisabledModels: string[]
  /** Providers hidden from Prime Work's pi model picker; pi config is untouched. */
  piDisabledProviders: string[]
  /** Models hidden from Prime Work's pi model picker; pi config is untouched. */
  piDisabledModels: string[]
  /** Last usable model selected in each harness; blank falls back to the first usable catalog model. */
  lastSelectedModels: Record<HarnessId, string>
  /** Harness whose workspace the renderer shows; new installs default to 'omp'. */
  activeHarness: HarnessId
  /** OMP tool-approval override; 'inherit' leaves OMP's own config in charge. */
  ompApprovalMode: OmpApprovalMode
  /** Desktop companion shown above the workspace. */
  petEnabled: boolean
  /** Built-in or discovered pet selection id. */
  petId: string
  /** Desktop companion size as a percentage of its native workspace size. */
  petSize: number
  /** Speech-to-text path used by the composer microphone. */
  voiceTranscriptionProvider: VoiceTranscriptionProvider
  /** Provider model IDs stay configurable without exposing provider credentials. */
  voiceOpenAiLiveTranscriptionModel: string
  voiceOpenAiTranscriptionModel: string
  voiceGroqTranscriptionModel: string
  voiceDeepgramTranscriptionModel: string
  /** User-managed OpenAI-compatible Parakeet or Whisper transcription server. */
  voiceSelfHostedUrl: string
  voiceSelfHostedModel: string
  /** User-managed whisper.cpp installation for offline transcription. */
  voiceLocalWhisperExecutable: string
  voiceLocalWhisperModel: string
  /** Realtime orb model and synthesized voice. */
  voiceRealtimeModel: string
  voiceRealtimeVoice: string
}

export const VOICE_TRANSCRIPTION_PROVIDERS = ['openai-live', 'openai', 'groq', 'deepgram', 'self-hosted', 'local-whisper'] as const
export type VoiceTranscriptionProvider = typeof VOICE_TRANSCRIPTION_PROVIDERS[number]
export const VOICE_CREDENTIAL_PROVIDERS = ['openai', 'groq', 'deepgram', 'self-hosted'] as const
export type VoiceCredentialProvider = typeof VOICE_CREDENTIAL_PROVIDERS[number]

export interface VoiceCredentialStorageStatus {
  available: boolean
  message?: string
}

export interface VoiceCredentialStatus {
  configured: Record<VoiceCredentialProvider, boolean>
  source: Partial<Record<VoiceCredentialProvider, 'saved' | 'environment' | 'session'>>
  storage: VoiceCredentialStorageStatus
}

export type VoiceRealtimeCallRequest =
  | { mode: 'conversation'; sdp: string; harness: HarnessId }
  | { mode: 'transcription'; sdp: string }

export interface VoiceTranscriptionRequest {
  provider: Exclude<VoiceTranscriptionProvider, 'openai-live'>
  audio: Uint8Array
}

export interface VoiceSelfHostedTestRequest {
  url: string
  model: string
}

export interface VoiceProjectSummary {
  id: string
  harness: HarnessId
  name: string
  lastOpenedAt: string
}

export interface VoiceTaskStarted {
  projectId: string
  projectName: string
  harness: HarnessId
  runtimeId: string
  sessionId?: string
  sessionFile: string
  model?: Pick<PrimeModelDescriptor, 'key' | 'provider' | 'id' | 'name'>
  reasoning?: PrimeThinkingLevel
}

export type VoiceToolRequest =
  | { name: 'list_projects'; arguments: { query?: string } }
  | { name: 'list_models'; arguments: { query?: string } }
  | { name: 'start_task'; arguments: { project_id: string; prompt: string; title?: string; model?: string; reasoning?: string } }
  | { name: 'get_local_context'; arguments: Record<string, never> }
  | { name: 'search_web'; arguments: { query: string } }

export interface VoiceToolResult {
  output: string
  task?: VoiceTaskStarted
}

export type ScheduleDefinitionStatus = 'active' | 'paused' | 'completed' | 'blocked'
export type ScheduleRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'interrupted' | 'cancelled'
export type ScheduleCreatedBy = 'user' | 'agent'

export type ScheduleTarget =
  | { kind: 'project'; projectId: string }
  | { kind: 'session'; projectId: string; sessionId: string }

export type ScheduleTiming =
  | { kind: 'once'; at: string }
  | { kind: 'rrule'; dtstartLocal: string; timeZone: string; rrule: string }

export interface ScheduleExecution {
  model: 'auto' | string
  thinking: 'auto' | PrimeThinkingLevel
  speed: 'normal' | 'fast'
}

export interface ScheduleRunRecord {
  id: string
  taskId: string
  taskRevision: number
  trigger: 'scheduled' | 'manual'
  scheduledFor: string
  queuedAt: string
  startedAt?: string
  finishedAt?: string
  status: ScheduleRunStatus
  execution: ScheduleExecution
  sessionId?: string
  sessionFile?: string
  error?: string
  skippedCount?: number
}

export interface AutomationScheduleRecord {
  schemaVersion: 1
  id: string
  /** Harness that owns the target, model catalog, and runtime for every run. */
  harness: HarnessId
  revision: number
  title: string
  prompt: string
  target: ScheduleTarget
  timing: ScheduleTiming
  execution: ScheduleExecution
  status: ScheduleDefinitionStatus
  createdBy: ScheduleCreatedBy
  createdAt: string
  updatedAt: string
  nextRunAt?: string
  blockedReason?: string
  runs: ScheduleRunRecord[]
}

export interface ScheduleInput {
  title?: string
  prompt: string
  target: ScheduleTarget
  timing: ScheduleTiming
  execution: ScheduleExecution
  createdBy?: ScheduleCreatedBy
}

export interface SchedulePatch {
  revision: number
  title?: string
  prompt?: string
  target?: ScheduleTarget
  timing?: ScheduleTiming
  execution?: ScheduleExecution
}

export interface SchedulePreview {
  timing: ScheduleTiming
  occurrences: string[]
}

export interface ScheduleChangeEvent {
  taskId?: string
  reason: 'created' | 'updated' | 'deleted' | 'run'
}

export interface NativeHeartbeatRecord {
  id: string
  source: 'heartbeat' | 'rlm_heartbeat'
  status: 'active' | 'paused'
  prompt: string
  schedule: string
  sessionId: string
  sessionFile: string
  activeSessionId: string
  deliveryMode?: 'steer' | 'follow_up'
  nextRunAt?: string
  lastRunAt?: string
  label?: string
  runtimeId?: string
}

/** One agent-controlled browser tab. The registry lives in the main process; the renderer hosts the webview guests and mirrors this state. */
export interface AgentBrowserTabRecord {
  tabId: string
  /** Canonical session file path of the thread this tab belongs to. */
  sessionFile: string
  url: string
  title: string
  /** Whether a live webview guest is currently bound to this tab. */
  attached: boolean
  /** Whether this is the session's currently targeted tab. */
  active: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export interface AgentBrowserState {
  tabs: AgentBrowserTabRecord[]
}

/** Emitted for every agent browser action, so the UI can surface the Browser panel while the agent works. */
export interface AgentBrowserActivityEvent {
  sessionFile: string
  tabId: string
}

/** Emitted when the agent moves the pointer in a tab, so the UI can animate a synthetic cursor along the same path on the same clock. */
export interface AgentBrowserPointerEvent {
  tabId: string
  sessionFile: string
  /** Previous pointer position, or null when the cursor first appears in a tab. */
  from: { x: number; y: number } | null
  to: { x: number; y: number }
  action: 'move' | 'click' | 'scroll'
  /** How long the glide takes; 0 means the cursor appears in place. */
  durationMs: number
}

export interface PrimeWorkApi {
  /**
   * The two preview surfaces. `vizshow` is the immutable per-prompt builds (a loopback static
   * server over `~/.vizmaster/vizshow/`); the live project lives on `http://localhost:5174/`.
   */
  vizshow: {
    state(): Promise<VizshowSnapshot>
    onChanged(callback: (snapshot: VizshowSnapshot) => void): () => void
    /** Resolves a build id (or the latest build) to a URL the pane may load. */
    url(buildId?: string): Promise<{ ok: true; url: string; build: VizshowBuild } | { ok: false; error: string }>
    /** Spawns `npm run preview|dev` in the seeded project; answers the URL either way. */
    preview(mode?: 'preview' | 'dev'): Promise<VizMasterPreviewResult>
    /** Creator-composed shows (`~/.vizmaster/shows/`), announced on each SHOW.json change. */
    shows(): Promise<VizshowShowsSnapshot>
    onShowsChanged(callback: (snapshot: VizshowShowsSnapshot) => void): () => void
    /**
     * Resolves the SELECTED chat session to its VizShow: a finished build's artefact URL, or
     * the loopback status page when the build is unfinished/broken/missing.
     */
    forSession(sessionFile: string): Promise<VizshowSessionResult>
    /** Opens a show's NEWEST build through the same loopback resolution as a vizshow link. */
    showUrl(showId?: string): Promise<{ ok: true; url: string; build: VizshowBuild; show: VizshowShow } | { ok: false; error: string }>
    /** Soft-deletes a LOCAL build (marker + rescan). Errors are sanitized messages. */
    trash(buildId: string): Promise<void>
    /** Removes a build's trash marker; the build is ready again. */
    restore(buildId: string): Promise<void>
    /** Permanently removes a trashed build's directory and marker. */
    purge(buildId: string): Promise<void>
  }

  /**
   * Local registry sync. Optional so the renderer still compiles (and the index still
   * renders local builds) on a preload that predates the sync service.
   */
  registry?: {
    state(): Promise<RegistryState>
    sync(): Promise<RegistrySyncResult>
    /** Registered members matching `query`, plus whether this account may manage member/public access. */
    searchMembers(query: string): Promise<MemberSearchResult>
    /** Grant `granteeSubHmac` access to one owned show (idempotent server-side). */
    share(showId: string, granteeSubHmac: string): Promise<ShareGrantViewEntry>
    /** Revoke a recipient grant; an absent or already-revoked grant succeeds. */
    unshare(showId: string, granteeSubHmac: string): Promise<void>
    /** The show's active recipient grants, its optional unlisted link, and the permission fact. */
    shares(showId: string): Promise<ShareListResult>
    /** Set the unlisted member/public channel (super admin only). */
    setShareAccess(showId: string, access: 'member' | 'public'): Promise<ShareLinkView>
    /** Remove the unlisted member/public channel (super admin only). */
    clearShareAccess(showId: string): Promise<void>
  }

  app: { getMeta(): Promise<AppMeta>; refreshHarnesses(): Promise<{ meta: AppMeta; settings: AppSettings }>; openExternal(url: string): Promise<boolean>; revealPath(path: string): Promise<boolean>; popupMenu(menu: ApplicationMenuName, x: number, y: number): Promise<boolean>; setTitleBarTheme(theme: TitleBarTheme): Promise<boolean>; onOpenSettings(callback: () => void): () => void; onVizFocusEscape(callback: () => void): () => void }
  /** Read-only: compares the installed version with the published index. Never downloads or installs. */
  manualUpdate?: { latest(): Promise<ManualUpdateAvailability> }
  projects: {
    list(harness?: HarnessId): Promise<ProjectRecord[]>
    listFiles(root: string, harness?: HarnessId): Promise<ProjectFileListing>
    listCheckouts(projectId: string, harness?: HarnessId): Promise<CheckoutCatalog>
    executeCheckout(projectId: string, action: CheckoutAction, harness?: HarnessId): Promise<CheckoutChangeResult>
    add(harness?: HarnessId): Promise<ProjectRecord | null>
    grantInferred(path: string, harness?: HarnessId): Promise<ProjectRecord>
    remove(id: string, harness?: HarnessId): Promise<boolean>
    touch(id: string, harness?: HarnessId): Promise<boolean>
    setPinned(id: string, pinned: boolean, harness?: HarnessId): Promise<boolean>
    updateScripts(id: string, scripts: Pick<ProjectScripts, 'setup' | 'run'>, harness?: HarnessId): Promise<ProjectScripts>
    markSetupStarted(id: string, setup: string, harness?: HarnessId): Promise<ProjectScripts>
    finishSetup(id: string, setup: string, exitCode: number, harness?: HarnessId): Promise<ProjectScripts | undefined>
  }
  sessions: {
    list(projectPath?: string, includeArchived?: boolean, harness?: HarnessId, force?: boolean): Promise<SessionRecord[]>
    read(filePath: string): Promise<TranscriptMessage[]>
    followUp(filePath: string, message: string, intent?: PromptDeliveryIntent): Promise<boolean>
    rename(filePath: string, title: string): Promise<boolean>
    archive(filePath: string, archived?: boolean): Promise<boolean>
    /** Listing-only delete: hides the session without touching its file or VizShow builds. */
    remove(filePath: string, removed?: boolean): Promise<boolean>
    onChanged(callback: (event: SessionChangeEvent) => void): () => void
  }
  agent: {
    start(options: { cwd: string; sessionPath?: string; model?: string; thinking?: string; fast?: boolean; harness?: HarnessId }): Promise<RuntimeInfo>
    command(runtimeId: string, command: Record<string, unknown>): Promise<Record<string, unknown>>
    stop(runtimeId: string): Promise<boolean>
    list(): Promise<RuntimeInfo[]>
    onEvent(callback: (envelope: PrimeEventEnvelope) => void): () => void
  }
  providers: {
    catalog(force?: boolean, harness?: HarnessId): Promise<PrimeModelCatalog>
    saveApiKey(providerId: string, apiKey: string): Promise<PrimeModelCatalog>
    logout(providerId: string): Promise<PrimeModelCatalog>
    setEnabled(providerId: string, enabled: boolean, harness?: HarnessId): Promise<PrimeModelCatalog>
    setDisabled(providerIds: string[], harness?: HarnessId): Promise<PrimeModelCatalog>
    setModelEnabled(modelKey: string, enabled: boolean, harness?: HarnessId): Promise<PrimeModelCatalog>
    startOAuth(providerId: string): Promise<{ flowId: string }>
    respondOAuth(flowId: string, promptId: string, value?: string): Promise<boolean>
    cancelOAuth(flowId: string): Promise<boolean>
    onAuthEvent(callback: (event: ProviderAuthEvent) => void): () => void
  }
  /** Member-product provider setup (vizmaster): absent in the generic build. */
  providerSetup?: {
    options(): Promise<ProviderSetupOptions>
    setupVclawLlm(apiKey: string): Promise<ProviderSetupResult>
    setupOwnProvider(familyId: string, apiKey: string, modelIds: string[]): Promise<ProviderSetupResult>
    vclawStatus(): Promise<VclawDoorStatus>
    vclawUsage(): Promise<VclawUsageStatus>
  }
  voice: {
    credentialStatus(): Promise<VoiceCredentialStatus>
    saveApiKey(provider: VoiceCredentialProvider, apiKey: string): Promise<VoiceCredentialStatus>
    deleteApiKey(provider: VoiceCredentialProvider): Promise<VoiceCredentialStatus>
    createRealtimeCall(request: VoiceRealtimeCallRequest): Promise<string>
    transcribe(request: VoiceTranscriptionRequest): Promise<string>
    testSelfHosted(request: VoiceSelfHostedTestRequest): Promise<boolean>
    executeTool(request: VoiceToolRequest, harness: HarnessId): Promise<VoiceToolResult>
  }
  pets: {
    list(): Promise<PetDefinition[]>
    sprite(id: string): Promise<string | null>
  }
  terminal: {
    create(options: TerminalSpawnOptions): Promise<{ terminalId: string; shell: string }>
    bindSession(terminalId: string, sessionPath: string): Promise<boolean>
    input(terminalId: string, data: string): void
    resize(terminalId: string, cols: number, rows: number): void
    setActiveContext(terminalId: string, context: TerminalActiveContext): void
    clearActiveContext(terminalId: string): void
    kill(terminalId: string): Promise<boolean>
    onData(callback: (event: TerminalDataEvent) => void): () => void
    onExit(callback: (event: TerminalExitEvent) => void): () => void
  }
  git: { status(cwd: string): Promise<GitStatus>; diff(cwd: string, path?: string, staged?: boolean): Promise<GitDiff>; stage(cwd: string, paths: string[]): Promise<boolean>; unstage(cwd: string, paths: string[]): Promise<boolean>; restore(cwd: string, paths: string[]): Promise<boolean>; commit(cwd: string, message: string): Promise<ProcessOutcome> }
  plugins: {
    list(projectPath?: string, harness?: HarnessId): Promise<PluginCatalog>
    install(source: string, harness?: HarnessId): Promise<ProcessOutcome>
    installExtension(input: ExtensionInstallInput, harness?: HarnessId): Promise<ProcessOutcome>
    setMcpSupport(enabled: boolean, harness?: HarnessId): Promise<ProcessOutcome>
    connectMcp(input: McpConnectionInput, harness?: HarnessId): Promise<ProcessOutcome>
    setMcpEnabled(input: McpStateInput, harness?: HarnessId): Promise<ProcessOutcome>
    mutateCapability(input: CapabilityMutationInput, harness?: HarnessId): Promise<ProcessOutcome>
    refresh(harness?: HarnessId): Promise<PluginCatalog>
  }
  settings: { get(): Promise<AppSettings>; update(patch: Partial<AppSettings>): Promise<AppSettings>; resetBrowserData(): Promise<boolean> }
  browser: {
    state(): Promise<AgentBrowserState>
    attachTab(tabId: string, webContentsId: number): Promise<boolean>
    selectTab(tabId: string): Promise<boolean>
    closeTab(tabId: string): Promise<boolean>
    setPreviewContext(webContentsId: number | null, sessionFile: string | null): Promise<boolean>
    navigateTab(tabId: string, action: 'back' | 'forward' | 'reload' | 'url', url?: string): Promise<boolean>
    onChanged(callback: (state: AgentBrowserState) => void): () => void
    onPointer(callback: (event: AgentBrowserPointerEvent) => void): () => void
    onActivity(callback: (event: AgentBrowserActivityEvent) => void): () => void
  }
  heartbeats: {
    list(): Promise<NativeHeartbeatRecord[]>
    manage(id: string, action: 'pause' | 'resume' | 'stop'): Promise<NativeHeartbeatRecord | null>
  }
  schedules: {
    list(harness?: HarnessId): Promise<AutomationScheduleRecord[]>
    get(id: string): Promise<AutomationScheduleRecord>
    preview(timing: ScheduleTiming, count?: number): Promise<SchedulePreview>
    create(input: ScheduleInput, harness?: HarnessId): Promise<AutomationScheduleRecord>
    update(id: string, patch: SchedulePatch): Promise<AutomationScheduleRecord>
    pause(id: string): Promise<AutomationScheduleRecord>
    resume(id: string): Promise<AutomationScheduleRecord>
    delete(id: string): Promise<boolean>
    runNow(id: string): Promise<ScheduleRunRecord>
    onChanged(callback: (event: ScheduleChangeEvent) => void): () => void
  }
  /** vclaw inbox pane: the frozen spool, read-only, with the three state labels. */
  inbox: {
    read(): Promise<VclawInboxSnapshot>
    onChanged(callback: (snapshot: VclawInboxSnapshot) => void): () => void
  }
  /**
   * Agentic identity (operator ruling 2026-11-19, Q1): the agent NKey is the
   * desktop's only identity, so "linked" is a spool/credential fact, not an
   * account. Linked/not is carried by the inbox snapshot above (`state !==
   * 'unavailable'`); this section is the one-click bind affordance only.
   */
  vclawIdentity: {
    /**
     * Runs human sign-in first, then the vendored CLI's claim verbs; a link
     * outcome must be opened in-pane.
     */
    connect(): Promise<ConnectAgentOutcome>
    /**
     * Stops waiting on an in-flight connect (bounded cancel for the 10-minute
     * human sign-in). The in-process verb cannot be interrupted, but the UI is
     * released and the flow returns `code: 'cancelled'`.
     */
    cancel(): void
    /** Live flow progress: `auth` and `claim` carry a URL to open in the Browser pane. */
    onStep(callback: (step: ConnectAgentStep) => void): () => void
  }
  /**
   * Shared prompt auto-complete (VIZREGISTRY_PROMPT_COLLAB_2026-11-06 §8). The renderer never
   * holds a NATS client: pushes arrive from the main process's agent-sdk connection, and every
   * outbound call is a named operation the main process maps to a Micro subject.
   */
  suggestions: {
    /** Teacher/agent pushes, already validated by the main process. */
    subscribe(callback: (suggestion: PromptSuggestion) => void): () => void
    /**
     * The live draft view. Fire-and-forget by design: the main process throttles it and drops it
     * entirely unless a consent session is open, so a keystroke never waits on IPC.
     */
    draft(input: PromptDraftInput): void
    /**
     * The cached capability catalogue. Fetched once per process (the call costs ~2 s of auth
     * pair); a failure answers an empty list plus a typed code and retries after a backoff.
     */
    catalogue(): Promise<PromptCatalogueResult>
    /** The last draft flush outcome (`sent` / `refused` with a typed code). */
    onDraftOutcome(callback: (outcome: PromptDraftOutcome) => void): () => void
    /** `room.open` / `room.close` — the consent switch. */
    consent(request: PromptSuggestionConsentRequest): Promise<PromptSuggestionInvokeResult>
    /** `room.open` for `peer` (the teacher's nkey): starts publishing this draft. */
    openSession(peer: string, conversationId: string, ttlS?: number): Promise<PromptSuggestionInvokeResult>
    /** `room.close`: stops publishing immediately, whatever the service answers. */
    closeSession(roomId?: string): Promise<PromptSuggestionInvokeResult>
    /** `feedback` — record the suggestion's lifecycle transition (§3 rule 6). */
    feedback(suggestionId: string, outcome: PromptSuggestionOutcome, ms?: number): Promise<PromptSuggestionInvokeResult>
    /**
     * One-time enrolment: binds this host's nkey to the owner's account
     * (`PUT /api/me/agent-bindings/<nkey>`). Needs the owner's OIDC token; answers typed
     * refusals (`unbound`, `forbidden_segment`, `no_access_token`, …).
     */
    link(): Promise<PromptSuggestionInvokeResult>
  }
}

declare global { interface Window { prime: PrimeWorkApi } }
