import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TENANT,
  EVE_PACKAGE_ID_BY_TENANT,
  EVE_VAULT_WEB_ORIGINS,
  getMvrCache,
  getTenantWorldPackageId,
  getTenantWorldPackageIds,
  getTenantWorldType,
  getWorldPackageId,
  getWorldType,
  TENANT_CONFIG,
  TenantId,
  WORLD_PACKAGES,
  WORLD_TYPE_KEYS,
  worldMvrName,
} from '#src/tenant'
import { uncacheLiveWorld } from '#tests/test-utils/mvr-cache'

// Type-origin package ids registered under the `@evefrontier/world-*-dev` MVR
// names (testnet), i.e. what the embedded cache resolves to.
const WORLD_CORE_DEV =
  '0xe0c6d46f896a6142f317da5d5eda933241673e3d36d9df0207111554bed1cbaf'
const WORLD_CHARACTER_DEV =
  '0x7da76dfbe1b29a9a5faffaaaf82bd2a8f08279bafe3548cbcca84e9b5100bbf8'
const WORLD_GENERIC_MODULE_DEV =
  '0x953320146dcdfc4322eb5c9e802e90c40873eb50e310a95dfafe1bbb640d9ac8'

// EVE token package ids (type-origin of `EVE::EVE`) registered under the
// `@evefrontier/currency*` MVR names (testnet), i.e. what the embedded cache
// resolves to.
const EVE_TEST =
  '0x6407060579895a8b30f7d30d2447046eb80ecc23f0c9acde09222b2a505583c9'
const EVE_UAT =
  '0x5a575ae8d55c0ee9a4486a5a7d227e682679ef3e34fe19ff3cac6bd17a04ccd6'
const EVE_PTU =
  '0xf298ea7a927237f0cd045ff5926ecdde59bb469b69fa42e70dd47eb0f5feb21a'
const EVE = '0x6650288590f434ffcd4d12b00486980cfd686d70da31c72e115847b199dea363'

describe('tenant', () => {
  it('should use Stillness as the default tenant', () => {
    expect(DEFAULT_TENANT).toBe(TenantId.STILLNESS)
  })

  describe('TENANT_CONFIG world tier', () => {
    it('puts the six test tenants on the test tier', () => {
      for (const id of [
        TenantId.TAUCETI,
        TenantId.TIAKI,
        TenantId.TESSERACT,
        TenantId.TETRA,
        TenantId.TAURUS,
        TenantId.TUNGUSKA,
      ]) {
        expect(TENANT_CONFIG[id].worldTier).toBe('test')
      }
    })

    it('puts utopia/umbra on the uat tier', () => {
      for (const id of [TenantId.UTOPIA, TenantId.UMBRA]) {
        expect(TENANT_CONFIG[id].worldTier).toBe('uat')
      }
    })

    it('puts stillness on live and only liminality/penumbra on ptu', () => {
      expect(TENANT_CONFIG[TenantId.STILLNESS].worldTier).toBe('live')
      expect(TENANT_CONFIG[TenantId.LIMINALITY].worldTier).toBe('ptu')
      expect(TENANT_CONFIG[TenantId.PENUMBRA].worldTier).toBe('ptu')
      expect(
        Object.values(TENANT_CONFIG).filter((c) => c.worldTier === 'ptu'),
      ).toHaveLength(2)
    })
  })

  describe('EVE_VAULT_WEB_ORIGINS', () => {
    it('maps each hosted tier to its vault origin', () => {
      expect(EVE_VAULT_WEB_ORIGINS).toEqual({
        live: 'https://evevault.evefrontier.com',
        ptu: 'https://ptu.evevault.evefrontier.com',
        uat: 'https://uat.evevault.evefrontier.com',
        test: 'https://test.evevault.evefrontier.com',
      })
    })

    it('has no vault for the dev tier', () => {
      expect(EVE_VAULT_WEB_ORIGINS.dev).toBeUndefined()
    })

    it('holds bare https origins', () => {
      for (const origin of Object.values(EVE_VAULT_WEB_ORIGINS)) {
        expect(origin.startsWith('https://')).toBe(true)
        expect(new URL(origin).origin).toBe(origin)
      }
    })
  })

  describe('TENANT_CONFIG vault web origin', () => {
    it.each(Object.values(TenantId))(
      'gives %s the vault origin of its world tier',
      (id) => {
        const { worldTier, vaultWebOrigin } = TENANT_CONFIG[id]
        expect(vaultWebOrigin).toBe(EVE_VAULT_WEB_ORIGINS[worldTier])
      },
    )

    it('points stillness at the live vault', () => {
      expect(TENANT_CONFIG[TenantId.STILLNESS].vaultWebOrigin).toBe(
        'https://evevault.evefrontier.com',
      )
    })
  })

  /** World tiers the embedded MVR cache covers (all but `live`). */
  const CACHED_WORLD_TIERS = ['dev', 'test', 'uat', 'ptu'] as const

  describe('worldMvrName', () => {
    it('suffixes the tier and dashes the package name', () => {
      expect(worldMvrName('character', 'dev')).toBe(
        '@evefrontier/world-character-dev',
      )
      expect(worldMvrName('generic_module', 'ptu')).toBe(
        '@evefrontier/world-generic-module-ptu',
      )
    })

    it('has no suffix on the live tier', () => {
      expect(worldMvrName('core', 'live')).toBe('@evefrontier/world-core')
    })
  })

  describe('getWorldType', () => {
    it.each(CACHED_WORLD_TIERS)('resolves every key on the %s tier', (tier) => {
      for (const key of WORLD_TYPE_KEYS) {
        expect(getWorldType(tier, key)).toMatch(/^0x[0-9a-f]+::/)
      }
    })

    it('returns type-origin tags under each package', () => {
      expect(getWorldType('dev', 'character::identity::Identity')).toBe(
        `${WORLD_CHARACTER_DEV}::identity::Identity`,
      )
      expect(
        getWorldType('dev', 'generic_module::generic_module::GenericModule'),
      ).toBe(`${WORLD_GENERIC_MODULE_DEV}::generic_module::GenericModule`)
    })
  })

  describe('getWorldPackageId', () => {
    it('anchors core on ObjectRegistry', () => {
      expect(getWorldPackageId('dev', 'core')).toBe(WORLD_CORE_DEV)
    })

    it.each(CACHED_WORLD_TIERS)(
      'resolves every package on the %s tier',
      (tier) => {
        for (const pkg of WORLD_PACKAGES) {
          expect(getWorldPackageId(tier, pkg)).toMatch(/^0x[0-9a-f]+$/)
        }
      },
    )
  })

  describe('getTenantWorldPackageIds', () => {
    it('returns one latest id per cached world package, not older versions', () => {
      const cache = getMvrCache('testnet') as {
        packages: Record<string, string>
        types: Record<string, string>
      }
      const isTestWorld = (name: string) =>
        /^@evefrontier\/world-[a-z-]+-test(::|$)/.test(name)
      const latest = Object.entries(cache.packages)
        .filter(([name]) => isTestWorld(name))
        .map(([, id]) => id)
      const olderOrigins = Object.entries(cache.types)
        .filter(([name]) => isTestWorld(name))
        .map(([, tag]) => tag.slice(0, tag.indexOf('::')))
        .filter((id) => !latest.includes(id))

      const ids = getTenantWorldPackageIds(TenantId.TAUCETI)

      expect(new Set(ids)).toEqual(new Set(latest))
      for (const origin of olderOrigins) expect(ids).not.toContain(origin)
    })

    it('is empty for a tenant whose tier is not cached', () => {
      uncacheLiveWorld()
      expect(getTenantWorldPackageIds(TenantId.STILLNESS)).toEqual([])
    })
  })

  describe('tenant world resolution', () => {
    it('resolves types for tiers now in the MVR cache', () => {
      expect(
        getTenantWorldType(TenantId.TAUCETI, 'character::identity::Identity'),
      ).toMatch(/^0x[0-9a-f]+::/)
    })

    it('throws for a tier not in the MVR cache', () => {
      uncacheLiveWorld()
      expect(() => getTenantWorldPackageId(TenantId.STILLNESS, 'core')).toThrow(
        /@evefrontier\/world-core::object_registry::ObjectRegistry/,
      )
    })
  })

  describe('TENANT_CONFIG EVE package id derivation', () => {
    it('resolves the six world-test tenants to the shared currency-test package', () => {
      for (const id of [
        TenantId.TAUCETI,
        TenantId.TIAKI,
        TenantId.TESSERACT,
        TenantId.TETRA,
        TenantId.TAURUS,
        TenantId.TUNGUSKA,
      ]) {
        expect(TENANT_CONFIG[id].currencyMvrName).toBe(
          '@evefrontier/currency-test',
        )
        expect(TENANT_CONFIG[id].evePackageId).toBe(EVE_TEST)
      }
    })

    it('resolves utopia/umbra to the currency-uat package (not the stale 0xf0446b9)', () => {
      for (const id of [TenantId.UTOPIA, TenantId.UMBRA]) {
        expect(TENANT_CONFIG[id].currencyMvrName).toBe(
          '@evefrontier/currency-uat',
        )
        expect(TENANT_CONFIG[id].evePackageId).toBe(EVE_UAT)
      }
    })

    it('resolves stillness to the @evefrontier/currency package', () => {
      expect(TENANT_CONFIG[TenantId.STILLNESS].currencyMvrName).toBe(
        '@evefrontier/currency',
      )
      expect(TENANT_CONFIG[TenantId.STILLNESS].evePackageId).toBe(EVE)
    })

    it('resolves liminality/penumbra to the currency-ptu package', () => {
      for (const id of [TenantId.LIMINALITY, TenantId.PENUMBRA]) {
        expect(TENANT_CONFIG[id].currencyMvrName).toBe(
          '@evefrontier/currency-ptu',
        )
        expect(TENANT_CONFIG[id].evePackageId).toBe(EVE_PTU)
      }
    })
  })

  describe('EVE_PACKAGE_ID_BY_TENANT', () => {
    it('mirrors each tenant evePackageId', () => {
      for (const id of Object.values(TenantId)) {
        expect(EVE_PACKAGE_ID_BY_TENANT[id]).toBe(
          TENANT_CONFIG[id].evePackageId,
        )
        expect(EVE_PACKAGE_ID_BY_TENANT[id]).toMatch(/^0x[0-9a-f]+$/)
      }
    })
  })
})
