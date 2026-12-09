import { describe, expect, it } from 'vitest'
import { loginArgv, signinArgv, signinCommandLine, signinWaitFlag, signupArgv } from '../../src/types/vclaw-auth'

describe('vclaw auth verb contract', () => {
  it('spells signin in milliseconds', () => {
    expect(signinArgv()).toEqual(['signin', '--wait', '600000'])
  })

  it('spells login in milliseconds', () => {
    expect(loginArgv()).toEqual(['login', '--wait', '300000'])
  })

  it('spells signup in seconds', () => {
    expect(signupArgv()).toEqual(['signup', '--wait', '0'])
  })

  it('spells the composer listener flag the same way', () => {
    expect(signinWaitFlag()).toBe('--wait 600000')
    expect(signinCommandLine()).toBe('/vclaw signin --wait 600000')
  })

  it('honours explicit overrides per verb', () => {
    expect(signinArgv(1_000)).toEqual(['signin', '--wait', '1000'])
    expect(signupArgv(5)).toEqual(['signup', '--wait', '5'])
  })
})
