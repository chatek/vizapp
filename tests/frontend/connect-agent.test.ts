import { describe, expect, it } from 'vitest'
import { connectStepError, connectStepTarget } from '../../src/lib/connect-agent'

const auth: { step: 'auth'; url: string } = { step: 'auth', url: 'https://auth.vclawhub.com/oauth2/authorize?code_challenge=abc' }
const claim: { step: 'claim'; url: string } = { step: 'claim', url: 'https://login.vclawhub.com/a/abc123' }
const authenticated = { step: 'authenticated' } as const
const error = { step: 'error', message: 'The sign-in link expired.' } as const

describe('connectStepTarget', () => {
  it('returns the URL for the sign-in step so the pane navigates to it', () => {
    expect(connectStepTarget(auth)).toBe(auth.url)
  })

  it('returns the URL for the claim step so the pane navigates to it', () => {
    expect(connectStepTarget(claim)).toBe(claim.url)
  })

  it('opens nothing for the terminal steps', () => {
    expect(connectStepTarget(authenticated)).toBeNull()
    expect(connectStepTarget(error)).toBeNull()
  })
})

describe('connectStepError', () => {
  it('returns the message for the error step', () => {
    expect(connectStepError(error)).toBe(error.message)
  })

  it('surfaces no message for the navigating or terminal steps', () => {
    expect(connectStepError(auth)).toBeNull()
    expect(connectStepError(claim)).toBeNull()
    expect(connectStepError(authenticated)).toBeNull()
  })
})
