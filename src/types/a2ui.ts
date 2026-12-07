export type A2uiWireMessage = { version: '1.0' } & Record<string, unknown>
export interface A2uiSurface {
  surfaceId: string
  messages: A2uiWireMessage[]
  frameId: string
  publishedAt: string
}
export interface A2uiSurfaceEvent { surface: A2uiSurface }
export interface A2uiPersonCardInput {
  roomId: string
  name: string
  handle: string
  role?: string
  topics?: string
  /** Presence freshness line (e.g. `last seen 2h`); omitted when unknown. */
  presence?: string
  /** Consent summary line (e.g. `allowed · edge verified`); omitted when unknown. */
  consent?: string
}
export type A2uiSendPersonCardResult =
  | { ok: true; surfaceId: string; frameId: string }
  | { ok: false; error: string }
export interface A2uiApi {
  sendPersonCard(input: A2uiPersonCardInput): Promise<A2uiSendPersonCardResult>
  onSurfaces(callback: (event: A2uiSurfaceEvent) => void): () => void
}
declare module './api' { interface PrimeWorkApi { a2ui: A2uiApi } }
