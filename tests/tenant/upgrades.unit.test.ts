import { describe, expect, it, vi } from 'vitest'
import {
  getTenantWorldPackageIds,
  resolveUpgradedWorldPackageIds,
  TenantId,
} from '#src/tenant'

const UPGRADED = `0x${'c'.repeat(64)}`
const PINNED = getTenantWorldPackageIds(TenantId.TIAKI)

type Versions = { packageId?: string; version?: bigint }[]

/** A client whose fullnode reports `lineage(packageId)` as the versions. */
function clientWith(lineage: (packageId: string) => Versions) {
  const listPackageVersions = vi.fn(
    async ({ packageId }: { packageId?: string }) => ({
      response: { versions: lineage(packageId as string) },
    }),
  )
  return {
    client: { movePackageService: { listPackageVersions } } as never,
    listPackageVersions,
  }
}

describe('resolveUpgradedWorldPackageIds', () => {
  it('returns the latest version of an upgraded package only', async () => {
    const [first] = PINNED
    const { client, listPackageVersions } = clientWith((packageId) =>
      packageId === first
        ? [
            // Out of order: the highest version wins, not the last entry.
            { packageId: UPGRADED, version: 3n },
            { packageId: `0x${'b'.repeat(64)}`, version: 2n },
            { packageId, version: 1n },
          ]
        : [{ packageId, version: 1n }],
    )

    await expect(
      resolveUpgradedWorldPackageIds(client, TenantId.TIAKI),
    ).resolves.toEqual([UPGRADED])
    expect(listPackageVersions).toHaveBeenCalledTimes(PINNED.length)
  })

  it('returns nothing when no package was upgraded or found', async () => {
    const [first] = PINNED
    const { client } = clientWith((packageId) =>
      packageId === first ? [] : [{ packageId, version: 1n }],
    )

    await expect(
      resolveUpgradedWorldPackageIds(client, TenantId.TIAKI),
    ).resolves.toEqual([])
  })

  it('does not ask the chain for a tier the cache does not cover', async () => {
    const { client, listPackageVersions } = clientWith(() => [])

    await expect(
      resolveUpgradedWorldPackageIds(client, TenantId.STILLNESS),
    ).resolves.toEqual([])
    expect(listPackageVersions).not.toHaveBeenCalled()
  })

  it('throws when a lookup fails', async () => {
    const client = {
      movePackageService: {
        listPackageVersions: vi.fn().mockRejectedValue(new Error('offline')),
      },
    } as never

    await expect(
      resolveUpgradedWorldPackageIds(client, TenantId.TIAKI),
    ).rejects.toThrow('offline')
  })
})
