import { describe, expect, it } from 'vitest'
import { getEveCoinType, isEveCoinType } from '#src/eve-token'
import { TenantId } from '#src/tenant'

const eveCoinTypePattern = /^0x[0-9a-f]{64}::EVE::EVE$/

// EVE coin types from the `@evefrontier/currency*` MVR registrations (type-origin
// of `EVE::EVE`, testnet). STILLNESS uses `@evefrontier/currency`; LIMINALITY
// and PENUMBRA share `@evefrontier/currency-ptu`.
const expectedStillnessEveCoinType =
  '0xc663658ff707985246bc7b5c605a458ec2caea28bfc35c253eb526dcf961643e::EVE::EVE'

const expectedPtuEveCoinType =
  '0xf298ea7a927237f0cd045ff5926ecdde59bb469b69fa42e70dd47eb0f5feb21a::EVE::EVE'

const expectedEveCoinTypes = {
  [TenantId.TAUCETI]:
    '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9::EVE::EVE',
  [TenantId.TESSERACT]:
    '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9::EVE::EVE',
  [TenantId.TETRA]:
    '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9::EVE::EVE',
  [TenantId.TIAKI]:
    '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9::EVE::EVE',
  [TenantId.TAURUS]:
    '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9::EVE::EVE',
  [TenantId.TUNGUSKA]:
    '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9::EVE::EVE',
  [TenantId.UTOPIA]:
    '0x5a575ae8d55c0ee9a4486a5a7d227e682679ef3e34fe19ff3cac6bd17a04ccd6::EVE::EVE',
  [TenantId.UMBRA]:
    '0x5a575ae8d55c0ee9a4486a5a7d227e682679ef3e34fe19ff3cac6bd17a04ccd6::EVE::EVE',
  [TenantId.STILLNESS]: expectedStillnessEveCoinType,
  [TenantId.LIMINALITY]: expectedPtuEveCoinType,
  [TenantId.PENUMBRA]: expectedPtuEveCoinType,
} satisfies Record<TenantId, string>

describe('eve-token', () => {
  it('should match only the given tenant EVE type when a tenant is passed', () => {
    const stillness = getEveCoinType(TenantId.STILLNESS)
    const utopia = getEveCoinType(TenantId.UTOPIA)

    expect(isEveCoinType(stillness, TenantId.STILLNESS)).toBe(true)
    expect(isEveCoinType(utopia, TenantId.STILLNESS)).toBe(false)
    expect(isEveCoinType(utopia)).toBe(true)
  })

  it('should match non-canonical spellings of a known EVE type', () => {
    const stillness = getEveCoinType(TenantId.STILLNESS)
    const [address, ...rest] = stillness.split('::')
    const upper = `0x${(address as string).slice(2).toUpperCase()}::${rest.join('::')}`

    expect(upper).not.toBe(stillness)
    expect(isEveCoinType(upper)).toBe(true)
    expect(isEveCoinType('not a type')).toBe(false)
  })

  it('should build EVE coin types with an address and EVE type suffix', () => {
    for (const tenantId of Object.values(TenantId)) {
      expect(getEveCoinType(tenantId)).toMatch(eveCoinTypePattern)
    }
  })

  it('should build the expected EVE coin type for Stillness', () => {
    expect(getEveCoinType(TenantId.STILLNESS)).toBe(
      expectedStillnessEveCoinType,
    )
  })

  it('should build the expected EVE coin type for every tenant', () => {
    for (const [tenantId, coinType] of Object.entries(expectedEveCoinTypes)) {
      expect(getEveCoinType(tenantId as TenantId)).toBe(coinType)
    }
  })

  it('should identify known current EVE coin types', () => {
    for (const coinType of Object.values(expectedEveCoinTypes)) {
      expect(isEveCoinType(coinType)).toBe(true)
    }

    expect(isEveCoinType('0x2::sui::SUI')).toBe(false)
    expect(isEveCoinType('')).toBe(false)
    expect(
      isEveCoinType(
        '0x0000000000000000000000000000000000000000000000000000000000000001::EVE::EVE',
      ),
    ).toBe(false)
  })
})
