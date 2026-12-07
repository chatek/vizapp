/**
 * The pure builder for the People tab's read-only A2UI detail card.
 *
 * Emits exactly two A2UI v1.0 wire messages for ONE local detail surface: a
 * `createSurface` (pinned VizMaster catalog, no data model) and an
 * `updateComponents` (a Column holding a PersonCard and a Callout). Neither
 * message carries an `action` key anywhere: the card is display-only —
 * selection in the roster never dispatches an intent, and nothing rendered
 * here could mutate state.
 *
 * The envelope follows the flat vocabulary the main-process validator
 * (`electron/main/a2ui.ts`) pins: `version`, a top-level `surfaceId`, exactly
 * one kind key, and — for `createSurface` — top-level `catalogId` +
 * `sendDataModel`. This module is renderer-side, so it must not import the
 * electron main validator; it replicates the structural expectation in
 * `isPeerDetailBatchValid` instead. Pure module: no Electron, IPC, mesh, or
 * dependency imports.
 */

import type { A2uiWireMessage } from '@/types/a2ui'

export const PEOPLE_DETAIL_CATALOG_ID = 'https://vizmaster.app/a2ui/catalog/v1'

export interface PeerDetailInput {
  handle: string
  kind: 'human' | 'agent'
  presenceLabel: string
  consentLabel: string
  /** Binary presence for the card dot; omitted when the peer is not online, so
   * no availability claim is fabricated (freshness lives in presenceLabel). */
  presence?: 'online'
  lastSeen?: string
}

const KNOWN_KINDS = ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface'] as const

/** Deterministic, charset-safe surface id for one peer's detail card. */
export function peerDetailSurfaceId(handle: string): string {
  return `a2ui.people.${handle.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

/** Display name derived from the handle: bare, first letter capitalised. */
export function peerDisplayName(handle: string): string {
  const bare = handle.startsWith('@') ? handle.slice(1) : handle
  return bare.length === 0 ? bare : bare[0].toUpperCase() + bare.slice(1)
}

/**
 * Build the two-message batch. The Callout body is the presence + consent
 * summary; no message contains an `action` key at any depth.
 */
export function buildPeerDetailBatch(peer: PeerDetailInput, surfaceId: string, catalogId: string): A2uiWireMessage[] {
  const summary = [
    peer.presenceLabel,
    peer.consentLabel,
    peer.lastSeen !== undefined ? `last seen ${peer.lastSeen}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
  return [
    {
      version: '1.0',
      surfaceId,
      catalogId,
      sendDataModel: false,
      createSurface: { surfaceId, catalogId, sendDataModel: false },
    },
    {
      version: '1.0',
      surfaceId,
      updateComponents: [
        { id: 'root', component: 'Column', children: ['person', 'callout'] },
        { id: 'person', component: 'PersonCard', name: peerDisplayName(peer.handle), handle: peer.handle, ...(peer.presence === undefined ? {} : { presence: peer.presence }) },
        { id: 'callout', component: 'Callout', title: 'Read-only detail', body: summary, tone: 'info' },
      ],
    },
  ]
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function containsActionKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsActionKey)
  if (!isJsonObject(value)) return false
  return Object.entries(value).some(([key, child]) => key === 'action' || containsActionKey(child))
}

/**
 * Structural replication of the electron main validator's rules for this
 * batch (renderer may not import electron main): JSON objects, version "1.0",
 * the pinned catalog, exactly one known kind key, a non-empty surfaceId,
 * `sendDataModel === false` on createSurface, a non-empty components array on
 * updateComponents — and no `action` key anywhere.
 */
export function isPeerDetailBatchValid(batch: readonly unknown[], catalogId: string): boolean {
  return batch.every((message) => {
    if (!isJsonObject(message)) return false
    if (message.version !== '1.0') return false
    if ('catalogId' in message && message.catalogId !== catalogId) return false
    const kinds = KNOWN_KINDS.filter((kind) => kind in message)
    if (kinds.length !== 1) return false
    if (typeof message.surfaceId !== 'string' || message.surfaceId.length === 0) return false
    if (kinds[0] === 'createSurface' && message.sendDataModel !== false) return false
    if (kinds[0] === 'updateComponents' && (!Array.isArray(message.updateComponents) || message.updateComponents.length === 0)) return false
    return !containsActionKey(message)
  })
}
