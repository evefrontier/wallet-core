import { describe, expect, it } from 'vitest'
import { getApiContext, resolveEveTier } from '#src/jwt'
import { tokenWithPayload } from '#tests/jwt/test-tokens'

const HOST_TEMPLATE = 'api.{tier}.example.com'

describe('resolveEveTier', () => {
  it('should default stillness to live', () => {
    expect(resolveEveTier({ tenant: 'stillness', tier: '' })).toBe('live')
  })

  it('should accept a tier claim that matches the tenant', () => {
    expect(resolveEveTier({ tenant: 'stillness', tier: 'live' })).toBe('live')
    expect(resolveEveTier({ tenant: 'liminality', tier: 'ptu' })).toBe('ptu')
  })

  it('should reject a tier claim that would route a live tenant elsewhere', () => {
    for (const tier of ['dev', 'test', 'uat', 'ptu']) {
      expect(() => resolveEveTier({ tenant: 'stillness', tier })).toThrow(
        'Invalid tier claim in token',
      )
    }
  })

  it('should keep utopia on uat and reject other tier claims', () => {
    expect(resolveEveTier({ tenant: 'utopia', tier: '' })).toBe('uat')
    expect(() => resolveEveTier({ tenant: 'utopia', tier: 'live' })).toThrow(
      'Invalid tier claim in token',
    )
  })

  it('should default test tenants to test and allow dev', () => {
    expect(resolveEveTier({ tenant: 'tauceti', tier: '' })).toBe('test')
    expect(resolveEveTier({ tenant: 'tauceti', tier: 'dev' })).toBe('dev')
    expect(() => resolveEveTier({ tenant: 'tauceti', tier: 'live' })).toThrow(
      'Invalid tier claim in token',
    )
  })

  it('should reject an unknown tenant', () => {
    expect(() => resolveEveTier({ tenant: 'nowhere', tier: '' })).toThrow(
      'Unknown tenant claim in token',
    )
    expect(() => resolveEveTier({ tenant: '', tier: '' })).toThrow(
      'Unknown tenant claim in token',
    )
  })
})

describe('getApiContext', () => {
  it('should derive the API base URL from the resolved tier', () => {
    const token = tokenWithPayload({
      sub: 'user-1',
      tenant: 'tauceti',
      tier: 'test',
    })

    const context = getApiContext(token, { apiHostTemplate: HOST_TEMPLATE })

    expect(context.apiBaseUrl).toBe('https://api.test.example.com')
    expect(context.tenant).toBe('tauceti')
    expect(context.tier).toBe('test')
    expect(context.claims.sub).toBe('user-1')
  })

  it('should apply tenant tier policy when the tier claim is absent', () => {
    const token = tokenWithPayload({ tenant: 'stillness' })

    expect(
      getApiContext(token, { apiHostTemplate: HOST_TEMPLATE }).apiBaseUrl,
    ).toBe('https://api.live.example.com')
  })

  it('should reject an unknown tier claim', () => {
    const token = tokenWithPayload({ tenant: 'stillness', tier: 'staging' })

    expect(() =>
      getApiContext(token, { apiHostTemplate: HOST_TEMPLATE }),
    ).toThrow('Invalid tier claim in token')
  })

  it('should reject a host template without a {tier} placeholder', () => {
    const token = tokenWithPayload({ tenant: 'stillness' })

    expect(() =>
      getApiContext(token, { apiHostTemplate: 'api.example.com' }),
    ).toThrow('apiHostTemplate must contain a {tier} placeholder')
  })

  it('should throw on malformed tokens', () => {
    expect(() =>
      getApiContext('opaque', { apiHostTemplate: HOST_TEMPLATE }),
    ).toThrow('Invalid JWT')
  })
})
