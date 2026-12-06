/**
 * Explicit A2UI action handling for the renderer. Surface actions are recorded
 * (bounded) or dropped — never dispatched anywhere. There is intentionally no
 * generic dispatch path.
 */
import type { ActionPayload } from '@a2ui/web_core'

export interface RecordedAction {
  name: string
  surfaceId: string
  recordedAt: string
}

const RECORDED_ACTIONS_MAX = 50
const recordedActions: RecordedAction[] = []

/** Record one action explicitly. Keeps a bounded local log; dispatches nothing. */
export function recordAction(action: ActionPayload): void {
  recordedActions.push({
    name: action.name,
    surfaceId: action.surfaceId,
    recordedAt: new Date().toISOString(),
  })
  if (recordedActions.length > RECORDED_ACTIONS_MAX) {
    recordedActions.splice(0, recordedActions.length - RECORDED_ACTIONS_MAX)
  }
}

/** Drop one action explicitly. No log, no dispatch. */
export function dropAction(): void {}

/**
 * The MessageProcessor action listener used by the runtime: records every
 * action locally. Use `dropAction` where a call site wants silence instead.
 */
export function handleActionRecorded(action: ActionPayload): void {
  recordAction(action)
}

/** Read-only snapshot of the bounded action log (tests and diagnostics). */
export function getRecordedActions(): readonly RecordedAction[] {
  return recordedActions
}

/** Clear the bounded action log (tests). */
export function clearRecordedActions(): void {
  recordedActions.length = 0
}
