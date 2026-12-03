/**
 * S6 contract — delegation policies, scoped tools, approvals. Shared by the
 * policy store, the main-side executor, the extension tool proxies, the routes
 * and the pane.
 *
 * Measured constraint that shapes this: the extension API has NO tool-veto hook
 * (only tool_execution_* observations); it DOES expose `getActiveTools` /
 * `setActiveTools` (`types.ts:2249-2255`). So "block bash/write in delegated
 * crawl turns" is implemented by shrinking the active tool set for the rest of
 * the turn after a `vclaw_*` crawl call, restoring it on turn_end — recorded as
 * a documented deviation from the plan's `beforeTool` wording.
 */

/** Opt-in flag, literal `1` only. */
export const DELEGATION_FLAG = 'VIZMASTER_DELEGATION'

export type DelegationMode = 'off' | 'observer' | 'copilot' | 'autonomous'

/** Bounds for Autonomous. */
export interface DelegationCaps {
  turnsPerHour: number
  publishesPerHour: number
}

export const DEFAULT_CAPS: DelegationCaps = { turnsPerHour: 30, publishesPerHour: 5 }

/** One room's granted policy. */
export interface DelegationPolicy {
  roomId: string
  mode: DelegationMode
  caps: DelegationCaps
}

/** The four scoped tools (registered by the extension, executed by the seam). */
export const DELEGATION_TOOLS = {
  crawl: 'vclaw_room_crawl',
  publish: 'vclaw_room_publish',
  search: 'vclaw_kb_search',
  dom: 'vclaw_dom_to_kb',
} as const

export type DelegationToolName = (typeof DELEGATION_TOOLS)[keyof typeof DELEGATION_TOOLS]

/** Which tools each mode exposes. Off = none (the grant IS the tool set). */
export const TOOLS_BY_MODE: Record<DelegationMode, DelegationToolName[]> = {
  off: [],
  observer: [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search],
  copilot: [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search, DELEGATION_TOOLS.publish, DELEGATION_TOOLS.dom],
  autonomous: [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search, DELEGATION_TOOLS.publish, DELEGATION_TOOLS.dom],
}

/** Tools disabled for the rest of a turn after a delegated crawl call. */
export const CRAWL_TURN_BLOCKED_TOOLS = ['bash', 'write'] as const

export interface DelegationAuditLine {
  at: string
  roomId: string
  tool: DelegationToolName
  outcome: 'ok' | 'refused' | 'approved' | 'denied' | 'capped'
  /** Honest detail (paths/codes only, never secrets). */
  detail?: string
}

/** API surface for the pane. */
export const DELEGATION_ROUTES = {
  state: '/api/delegation',
  policy: (roomId: string): string => `/api/delegation/rooms/${encodeURIComponent(roomId)}/policy`,
  audit: '/api/delegation/audit',
} as const

export interface DelegationSnapshot {
  /** `off` when the flag is unset or the seam is inert (fail-closed). */
  state: 'live' | 'degraded' | 'off'
  policies: DelegationPolicy[]
  audit: DelegationAuditLine[]
  /** Rolling-hour usage per room for Autonomous caps. */
  usage: Array<{ roomId: string; turns: number; publishes: number }>
  degraded?: string
}

/** Socket ops added to the main↔extension channel (S3 protocol). */
export type DelegationSocketMessage =
  | { op: 'policy'; rooms: Array<{ roomId: string; mode: DelegationMode }>; ts: string }
  | { op: 'tool'; id: string; roomId: string; name: DelegationToolName; args: Record<string, unknown>; ts: string }
  | { op: 'approval'; id: string; roomId: string; tool: DelegationToolName; summary: string; ts: string }

export type DelegationSocketReply =
  | { op: 'tool-result'; id: string; ok: true; data: unknown }
  | { op: 'tool-result'; id: string; ok: false; error: 'policy_off' | 'not_allowed' | 'capped' | 'invalid_args' | 'failed'; detail?: string }
  | { op: 'approval-result'; id: string; approved: boolean }

/** Bounds for tool args/results over the socket. */
export const DELEGATION_LIMITS = { maxArgsBytes: 8 * 1024, maxResultBytes: 64 * 1024, auditLines: 200 } as const
