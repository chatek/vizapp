import type { ConnectAgentStep } from '@/types/api'

// The 'Connect your agent' flow reports progress as a step union. These two
// helpers are the ONLY place a step is mapped to its user-visible effect: the
// pane opens `auth` and `claim` links, the toast shows `error` messages, and
// `authenticated` needs no reaction (the identity-gain inbox push takes over).

/** The URL the Browser pane should open for this step, or null when it opens none. */
export function connectStepTarget(step: ConnectAgentStep): string | null {
  switch (step.step) {
    case 'auth':
    case 'claim':
      return step.url
    case 'authenticated':
    case 'error':
      return null
  }
}

/** The message to surface for this step, or null when the step carries none. */
export function connectStepError(step: ConnectAgentStep): string | null {
  switch (step.step) {
    case 'error':
      return step.message
    case 'auth':
    case 'claim':
    case 'authenticated':
      return null
  }
}
