import { describe, expect, it } from 'vitest'
import {
  isPaneSignInUrl,
  isTrustedPaneHost,
  isVizmasterAppUrl,
  withEmbedHint,
} from '../../src/lib/pane-urls'

describe('isTrustedPaneHost', () => {
  it('accepts vizmaster.app, its subdomains, and any vclawhub.com host on any path', () => {
    expect(isTrustedPaneHost('https://vizmaster.app')).toBe(true)
    expect(isTrustedPaneHost('https://vizmaster.app/')).toBe(true)
    expect(isTrustedPaneHost('https://vizmaster.app/play?x=1')).toBe(true)
    expect(isTrustedPaneHost('https://www.vizmaster.app/download')).toBe(true)
    expect(isTrustedPaneHost('https://a.b.vizmaster.app/')).toBe(true)
    expect(isTrustedPaneHost('https://vclawhub.com')).toBe(true)
    expect(isTrustedPaneHost('https://auth.vclawhub.com/signin')).toBe(true)
  })

  it('checks only the hostname: any scheme (and case) is trusted', () => {
    // The implementation never inspects protocol — http passes too.
    expect(isTrustedPaneHost('http://vizmaster.app')).toBe(true)
    expect(isTrustedPaneHost('https://VIZMASTER.APP/')).toBe(true)
  })

  it('rejects lookalike and foreign hosts', () => {
    expect(isTrustedPaneHost('https://vizmaster.app.evil.com')).toBe(false)
    expect(isTrustedPaneHost('https://evil-vizmaster.app')).toBe(false)
    expect(isTrustedPaneHost('https://example.com')).toBe(false)
  })

  it('rejects non-URL garbage (including scheme-less hostnames)', () => {
    expect(isTrustedPaneHost('not a url')).toBe(false)
    expect(isTrustedPaneHost('')).toBe(false)
    expect(isTrustedPaneHost('vizmaster.app')).toBe(false)
  })
})

describe('isVizmasterAppUrl', () => {
  it('matches vizmaster.app and subdomains, but not IdP hosts', () => {
    expect(isVizmasterAppUrl('https://vizmaster.app/play')).toBe(true)
    expect(isVizmasterAppUrl('https://www.vizmaster.app/')).toBe(true)
    expect(isVizmasterAppUrl('https://vclawhub.com/')).toBe(false)
    expect(isVizmasterAppUrl('https://vizmaster.app.evil.com')).toBe(false)
    expect(isVizmasterAppUrl('not a url')).toBe(false)
  })
})

describe('withEmbedHint', () => {
  it('appends embed=vizapp to plain vizmaster.app URLs (normalizing the href)', () => {
    expect(withEmbedHint('https://vizmaster.app')).toBe('https://vizmaster.app/?embed=vizapp')
    expect(withEmbedHint('https://vizmaster.app/')).toBe('https://vizmaster.app/?embed=vizapp')
    expect(withEmbedHint('https://www.vizmaster.app/x')).toBe('https://www.vizmaster.app/x?embed=vizapp')
  })

  it('is idempotent: a second call does not duplicate the param', () => {
    const once = withEmbedHint('https://vizmaster.app/download')
    expect(withEmbedHint(once)).toBe(once)
    const twice = withEmbedHint(withEmbedHint('https://vizmaster.app/download'))
    expect(twice).toBe('https://vizmaster.app/download?embed=vizapp')
    expect(twice.match(/embed=/g)).toHaveLength(1)
  })

  it('leaves an existing embed param alone, even with a foreign value', () => {
    // Idempotency is by param presence, not value: embed=other survives verbatim.
    expect(withEmbedHint('https://vizmaster.app/?embed=other')).toBe('https://vizmaster.app/?embed=other')
  })

  it('passes foreign hosts and garbage through untouched', () => {
    expect(withEmbedHint('https://example.com/?a=1')).toBe('https://example.com/?a=1')
    expect(withEmbedHint('https://vclawhub.com/')).toBe('https://vclawhub.com/')
    expect(withEmbedHint('not a url')).toBe('not a url')
  })

  it('preserves existing query params and hash', () => {
    expect(withEmbedHint('https://vizmaster.app/download?file=abc&token=1')).toBe(
      'https://vizmaster.app/download?file=abc&token=1&embed=vizapp',
    )
    expect(withEmbedHint('https://vizmaster.app/#/play')).toBe('https://vizmaster.app/?embed=vizapp#/play')
  })
})

describe('isPaneSignInUrl', () => {
  it('is true for vizmaster.app root with returnTo or signout (any value, incl. empty)', () => {
    expect(isPaneSignInUrl('https://vizmaster.app/?returnTo=/play')).toBe(true)
    expect(isPaneSignInUrl('https://vizmaster.app?returnTo=/x')).toBe(true)
    expect(isPaneSignInUrl('https://vizmaster.app/?returnTo=')).toBe(true)
    expect(isPaneSignInUrl('https://vizmaster.app/?signout')).toBe(true)
    expect(isPaneSignInUrl('https://vizmaster.app/?signout=1')).toBe(true)
    expect(isPaneSignInUrl('https://vizmaster.app/?signout=1&other=2')).toBe(true)
  })

  it('is true for subdomain roots as well (pattern matches subdomains)', () => {
    expect(isPaneSignInUrl('https://www.vizmaster.app/?returnTo=/x')).toBe(true)
  })

  it('is false for non-root vizmaster.app paths', () => {
    expect(isPaneSignInUrl('https://vizmaster.app/')).toBe(false)
    expect(isPaneSignInUrl('https://vizmaster.app/play?returnTo=/x')).toBe(false)
  })

  it('is false for other hosts, including trusted IdP hosts, and garbage', () => {
    expect(isPaneSignInUrl('https://vclawhub.com/?returnTo=/x')).toBe(false)
    expect(isPaneSignInUrl('https://example.com/?returnTo=/x')).toBe(false)
    expect(isPaneSignInUrl('not a url')).toBe(false)
  })
})
