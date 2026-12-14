import { describe, expect, it } from 'vitest'
import {
  deriveEntityObjectId,
  getTenantEntityDerivation,
  getWorldType,
  TenantId,
} from '#src/tenant'
import { OBJECT_REGISTRY_IDS } from '#src/tenant/mvr/objectRegistry.generated'
import { uncacheLiveWorld } from '#tests/test-utils/mvr-cache'

describe('deriveEntityObjectId', () => {
  it('derives the id of an entity on chain', () => {
    // A dev-tier Entity from an earlier world-core publish on testnet: its
    // `key` and object id, pinned with that publish's ObjectRegistry and
    // EntityKey type so the check does not move when the cache is regenerated.
    const derivation = {
      objectRegistryId:
        '0xbb60cbf3318160f607f4828a6286fc0612f9a44cce02058701b507747d8ea60f',
      entityKeyType:
        '0xc498c6fe65c06e0bdfc82f077716cbe76298861e5db9ae5f631a6f68449fe4b2::entity_key::EntityKey',
    }

    expect(
      deriveEntityObjectId(
        'ec2amaz-5bq3en5-integration-test-ab485045',
        '1000000011355',
        derivation,
      ),
    ).toBe('0x0054e436ae3b7a92ec8623ed77d0c97b481fa749b844e541057d6dcdfe1651f7')
  })

  it('accepts the item id as a number, bigint or string', () => {
    const derivation = getTenantEntityDerivation(TenantId.TAUCETI)
    expect(derivation).toBeDefined()
    if (!derivation) return

    const expected = deriveEntityObjectId('tauceti', '42', derivation)
    expect(deriveEntityObjectId('tauceti', 42, derivation)).toBe(expected)
    expect(deriveEntityObjectId('tauceti', 42n, derivation)).toBe(expected)
  })

  it('depends on the tenant', () => {
    const derivation = getTenantEntityDerivation(TenantId.TAUCETI)
    if (!derivation) throw new Error('tauceti has no derivation')

    expect(deriveEntityObjectId('tauceti', 42, derivation)).not.toBe(
      deriveEntityObjectId('tiaki', 42, derivation),
    )
  })
})

describe('getTenantEntityDerivation', () => {
  it.each([
    TenantId.TAUCETI,
    TenantId.TESSERACT,
    TenantId.TETRA,
    TenantId.TIAKI,
    TenantId.TAURUS,
    TenantId.TUNGUSKA,
  ])(
    "uses the test tier's generated ObjectRegistry and EntityKey type for %s",
    (tenant) => {
      expect(getTenantEntityDerivation(tenant)).toEqual({
        objectRegistryId: OBJECT_REGISTRY_IDS.test,
        entityKeyType: getWorldType('test', 'core::entity_key::EntityKey'),
      })
    },
  )

  it.each([TenantId.UTOPIA, TenantId.UMBRA])(
    'uses the uat tier for %s',
    (tenant) => {
      expect(getTenantEntityDerivation(tenant)).toEqual({
        objectRegistryId: OBJECT_REGISTRY_IDS.uat,
        entityKeyType: getWorldType('uat', 'core::entity_key::EntityKey'),
      })
    },
  )

  it.each([TenantId.LIMINALITY, TenantId.PENUMBRA])(
    'uses the ptu tier for %s',
    (tenant) => {
      expect(getTenantEntityDerivation(tenant)).toEqual({
        objectRegistryId: OBJECT_REGISTRY_IDS.ptu,
        entityKeyType: getWorldType('ptu', 'core::entity_key::EntityKey'),
      })
    },
  )

  it('is undefined for a tenant whose tier the cache does not cover', () => {
    uncacheLiveWorld()
    expect(getTenantEntityDerivation(TenantId.STILLNESS)).toBeUndefined()
  })
})
