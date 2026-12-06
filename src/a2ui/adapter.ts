/**
 * Adapter for the IPC surface batch. The preload/main seam emits a FLAT
 * envelope (top-level `surfaceId`/`catalogId`, `updateComponents` as an
 * array) rather than the nested A2UI v1.0 spec envelope; MessageProcessor
 * zod-parses strictly and rejects the flat shape with `unrecognized_keys`.
 * This normalizes the flat vocabulary into spec-shaped messages and passes
 * spec-shaped messages through untouched.
 */
import type { ProcessableMessage } from '@a2ui/web_core'
import type { A2uiWireMessage } from '@/types/a2ui'

type LooseMessage = Record<string, unknown>

function isLooseRecord(value: unknown): value is LooseMessage {
  return typeof value === 'object' && value !== null
}

function normalizeFlatMessage(message: unknown): unknown {
  if (!isLooseRecord(message) || message.version !== '1.0') return message
  const version = message.version
  // Flat create: { version, surfaceId, catalogId, sendDataModel?, createSurface }.
  if (isLooseRecord(message.createSurface) && typeof message.surfaceId === 'string') {
    const createSurface = message.createSurface
    return {
      version,
      createSurface: {
        surfaceId: createSurface.surfaceId ?? message.surfaceId,
        catalogId: createSurface.catalogId ?? message.catalogId,
      },
    }
  }
  // Flat components: { version, surfaceId, updateComponents: [...] }.
  if (Array.isArray(message.updateComponents) && typeof message.surfaceId === 'string') {
    return {
      version,
      updateComponents: {
        surfaceId: message.surfaceId,
        components: message.updateComponents,
      },
    }
  }
  return message
}

/**
 * Convert a wire batch from the IPC card seam into messages the
 * MessageProcessor accepts. Flat envelopes are rewritten; already
 * spec-shaped messages pass through unchanged.
 */
export function toProcessableMessages(messages: A2uiWireMessage[]): ProcessableMessage[] {
  return messages.map((message) => normalizeFlatMessage(message) as ProcessableMessage)
}
