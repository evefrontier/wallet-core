import type { SuiGrpcClient } from '@mysten/sui/grpc'
import { normalizeSuiAddress } from '@mysten/sui/utils'
import { getTenantWorldPackageIds, type TenantId } from './tenants'

/**
 * The world packages of a tenant that were upgraded on chain since the MVR
 * cache was generated: for each cached package id, the id of the latest
 * version in its upgrade lineage, when that differs from the cached one.
 * Empty when nothing was upgraded or the tenant's tier is not in the cache.
 *
 * Pass the result as `worldPackageIds` on a `SponsoredTransactionApiContext`
 * so verification follows a world contract upgrade without a regenerated
 * cache. Only the holder of a package's `UpgradeCap` can add to its lineage,
 * so the answer is as trustworthy as the fullnode that gives it. A fresh
 * deployment (new packages, not an upgrade) is not found; that still needs
 * `bun run gen:mvr`.
 *
 * Reads the fullnode rather than GraphQL, whose indexer can trail an upgrade.
 * Throws when a lookup fails and has no timeout of its own: callers decide
 * how long to wait and should fall back to no extra ids.
 * @category Utilities
 */
export const resolveUpgradedWorldPackageIds = async (
  client: Pick<SuiGrpcClient, 'movePackageService'>,
  tenant: TenantId,
): Promise<string[]> => {
  const pinned = getTenantWorldPackageIds(tenant)
  const latest = await Promise.all(
    pinned.map(async (packageId) => {
      const { response } = await client.movePackageService.listPackageVersions({
        packageId,
      })
      const newest = response.versions.reduce<
        (typeof response.versions)[number] | undefined
      >((a, b) => ((b.version ?? 0n) > (a?.version ?? -1n) ? b : a), undefined)
      return newest?.packageId
    }),
  )
  const known = new Set(pinned)
  return [
    ...new Set(
      latest.flatMap((id) =>
        id === undefined ? [] : [normalizeSuiAddress(id)],
      ),
    ),
  ].filter((id) => !known.has(id))
}
