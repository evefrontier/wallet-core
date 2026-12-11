import type { SuiGraphQLClient } from '@mysten/sui/graphql'
import { normalizeSuiAddress } from '@mysten/sui/utils'
import { getTenantWorldPackageIds, type TenantId } from './tenants'

// `packageAt` with no bound is the latest version of the package with the
// same original id. Two package ids with the same latest version are versions
// of one package, published by whoever holds its UpgradeCap.
const LATEST_PACKAGES_QUERY = `
  query LatestPackages($keys: [PackageKey!]!) {
    multiGetPackages(keys: $keys) {
      packageAt {
        address
      }
    }
  }
`

interface LatestPackagesQueryResponse {
  multiGetPackages: ({ packageAt: { address: string } | null } | null)[]
}

/** How long a refusal is reused, so a gateway cannot make every action query the chain. */
const REFUSAL_CACHE_MS = 60_000

interface TenantVersionCache {
  /** Versions of a pinned package: never changes once true. */
  accepted: Set<string>
  /** Packages seen not to be, with when they were checked. */
  refused: Map<string, number>
}

const versionCache = new WeakMap<
  SuiGraphQLClient,
  Map<TenantId, TenantVersionCache>
>()

function tenantCache(
  client: SuiGraphQLClient,
  tenant: TenantId,
): TenantVersionCache {
  let byTenant = versionCache.get(client)
  if (!byTenant) {
    byTenant = new Map()
    versionCache.set(client, byTenant)
  }
  let cache = byTenant.get(tenant)
  if (!cache) {
    cache = { accepted: new Set(), refused: new Map() }
    byTenant.set(tenant, cache)
  }
  return cache
}

/** The latest version of each package in `ids`, in order; `undefined` on any failure. */
async function latestVersions(
  client: SuiGraphQLClient,
  ids: readonly string[],
): Promise<(string | null)[] | undefined> {
  try {
    const result = await client.query<LatestPackagesQueryResponse>({
      query: LATEST_PACKAGES_QUERY,
      variables: { keys: ids.map((address) => ({ address })) },
    })
    const packages = result.data?.multiGetPackages
    if (result.errors?.length || packages?.length !== ids.length) {
      return undefined
    }
    return packages.map((pkg) => {
      const address = pkg?.packageAt?.address
      return typeof address === 'string' ? normalizeSuiAddress(address) : null
    })
  } catch {
    return undefined
  }
}

/**
 * Which of `candidates` are versions (older or newer) of a world package the
 * MVR cache pins for `tenant`, asking the chain. A world contract upgrade
 * gives each package a new id; this lets callers accept every version of our
 * packages without a new MVR cache, while refusing any other package.
 *
 * Returns `[]` when the lookup fails or the tenant has no pinned packages.
 * Accepted answers are cached for good (a package's lineage never changes);
 * refusals for a minute.
 * @category Utilities
 */
export async function resolveWorldPackageVersions(
  client: SuiGraphQLClient,
  tenant: TenantId,
  candidates: readonly string[],
  now: () => number = Date.now,
): Promise<string[]> {
  const pinned = getTenantWorldPackageIds(tenant)
  if (pinned.length === 0) return []
  const cache = tenantCache(client, tenant)
  const wanted = [...new Set(candidates.map((id) => normalizeSuiAddress(id)))]
  const toAsk = wanted.filter((id) => {
    if (cache.accepted.has(id)) return false
    const refusedAt = cache.refused.get(id)
    return refusedAt === undefined || now() - refusedAt >= REFUSAL_CACHE_MS
  })

  if (toAsk.length > 0) {
    const latest = await latestVersions(client, [...pinned, ...toAsk])
    if (latest !== undefined) {
      const pinnedLatest = new Set(latest.slice(0, pinned.length))
      toAsk.forEach((id, i) => {
        const candidateLatest = latest[pinned.length + i]
        if (
          typeof candidateLatest === 'string' &&
          pinnedLatest.has(candidateLatest)
        ) {
          cache.accepted.add(id)
          cache.refused.delete(id)
        } else {
          cache.refused.set(id, now())
        }
      })
    }
  }
  return wanted.filter((id) => cache.accepted.has(id))
}
