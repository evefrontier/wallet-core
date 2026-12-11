import type { SuiGrpcClient } from '@mysten/sui/grpc'
import { normalizeSuiAddress } from '@mysten/sui/utils'
import { getTenantWorldPackageIds, type TenantId } from './tenants'

/** The part of a {@link SuiGrpcClient} the lookup uses. */
export type WorldPackageVersionsClient = Pick<
  SuiGrpcClient,
  'movePackageService'
>

export interface ResolveWorldPackageVersionsOptions {
  /** Gives up on the whole lookup after this long. Defaults to 5 seconds. */
  timeoutMs?: number
  /** Called when the lookup fails or times out, before it is treated as a refusal. */
  onError?: (error: unknown) => void
  /** Clock, for tests. */
  now?: () => number
}

/** A real action calls at most the world packages; more unknown ids is not an upgrade. */
export const MAX_UNKNOWN_WORLD_PACKAGES = 8

const DEFAULT_TIMEOUT_MS = 5_000

/**
 * How long a refusal is reused. It saves repeat lookups of the same id; a
 * gateway sending new ids each time is bounded by
 * {@link MAX_UNKNOWN_WORLD_PACKAGES} instead.
 */
const REFUSAL_CACHE_MS = 60_000

/**
 * How long an acceptance is reused before it is checked again. A package's
 * lineage never changes, so this only limits how long a wrong answer from a
 * fullnode could last. An expired acceptance still counts until a lookup
 * says otherwise, so an outage or the cap does not refuse a known version.
 */
const ACCEPTANCE_CACHE_MS = 60 * 60_000

/** Bounds the refusals kept per tenant against a gateway sending random ids. */
const MAX_REFUSALS = 256

interface TenantVersionCache {
  /** Versions of a pinned package, with when they were checked. */
  accepted: Map<string, number>
  /** Packages whose lineage holds no pinned package, with when they were checked. */
  refused: Map<string, number>
}

// Lineage is a fact about the chain, not about a client, so the cache is
// shared by every client: consumers that build a client per call still hit it.
const versionCache = new Map<TenantId, TenantVersionCache>()

/** Empties the lineage cache. For tests. @internal */
export function clearWorldPackageVersionCache(): void {
  versionCache.clear()
}

function tenantCache(tenant: TenantId): TenantVersionCache {
  let cache = versionCache.get(tenant)
  if (!cache) {
    cache = { accepted: new Map(), refused: new Map() }
    versionCache.set(tenant, cache)
  }
  return cache
}

function refuse(cache: TenantVersionCache, id: string, at: number): void {
  cache.refused.set(id, at)
  // Map keeps insertion order, so the first entry is the oldest.
  while (cache.refused.size > MAX_REFUSALS) {
    const oldest = cache.refused.keys().next().value
    if (oldest === undefined) break
    cache.refused.delete(oldest)
  }
}

/**
 * Whether `candidate` is a version of a package in `pinned`: `true` or
 * `false` when the fullnode answers, `undefined` when it does not know the
 * package or the answer is incomplete (not cached, so it is asked again).
 */
async function sharesLineage(
  client: WorldPackageVersionsClient,
  candidate: string,
  pinned: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  const { response } = await client.movePackageService.listPackageVersions(
    { packageId: candidate },
    { abort: signal },
  )
  const versions = response.versions.flatMap((v) =>
    v.packageId ? [normalizeSuiAddress(v.packageId)] : [],
  )
  if (versions.some((id) => pinned.has(id))) return true
  // Only the first page (up to 1,000 versions) is read. World packages are
  // nowhere near that; an answer with more pages is not cached.
  if (versions.length === 0 || response.nextPageToken?.length) return undefined
  return false
}

/**
 * Which of `candidates` are versions (older or newer) of a world package the
 * MVR cache pins for `tenant`, read from the fullnode's package lineage. A
 * world contract upgrade gives each package a new id; this lets callers
 * accept every version of our packages without a new MVR cache, while
 * refusing any other package. Only the holder of a package's UpgradeCap can
 * add to its lineage.
 *
 * Returns `[]` when the tenant has no pinned packages, when there are more
 * than {@link MAX_UNKNOWN_WORLD_PACKAGES} candidates to ask about, or when the
 * lookup fails or times out. Acceptances are re-checked after an hour (and
 * kept if the re-check gets no answer), refusals kept for a minute; a package
 * the fullnode does not know yet is not cached.
 * @category Utilities
 */
export async function resolveWorldPackageVersions(
  client: WorldPackageVersionsClient,
  tenant: TenantId,
  candidates: readonly string[],
  options: ResolveWorldPackageVersionsOptions = {},
): Promise<string[]> {
  const now = options.now ?? Date.now
  const pinned = new Set(getTenantWorldPackageIds(tenant))
  if (pinned.size === 0) return []
  const cache = tenantCache(tenant)
  const wanted = [
    ...new Set(candidates.map((id) => normalizeSuiAddress(id))),
  ].filter((id) => !pinned.has(id))
  const toAsk = wanted.filter((id) => {
    const acceptedAt = cache.accepted.get(id)
    if (acceptedAt !== undefined) {
      return now() - acceptedAt >= ACCEPTANCE_CACHE_MS
    }
    const refusedAt = cache.refused.get(id)
    if (refusedAt === undefined) return true
    if (now() - refusedAt < REFUSAL_CACHE_MS) return false
    cache.refused.delete(id)
    return true
  })

  if (toAsk.length > MAX_UNKNOWN_WORLD_PACKAGES) {
    options.onError?.(
      new Error(
        `Refusing to look up ${toAsk.length} unknown packages; at most ${MAX_UNKNOWN_WORLD_PACKAGES} are checked`,
      ),
    )
  } else if (toAsk.length > 0) {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error('World package lookup timed out'))
      }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    })
    try {
      const answers = await Promise.race([
        Promise.all(
          // One failed package (e.g. not found) must not fail the others.
          toAsk.map((id) =>
            sharesLineage(client, id, pinned, controller.signal).catch(
              (error: unknown) => {
                // The timeout reports itself once; skip the aborts it causes.
                if (!controller.signal.aborted) options.onError?.(error)
                return undefined
              },
            ),
          ),
        ),
        timeout,
      ])
      toAsk.forEach((id, i) => {
        if (answers[i] === true) {
          cache.accepted.set(id, now())
          cache.refused.delete(id)
        } else if (answers[i] === false) {
          cache.accepted.delete(id)
          refuse(cache, id, now())
        }
      })
    } catch (error) {
      options.onError?.(error)
    } finally {
      clearTimeout(timer)
    }
  }
  return wanted.filter((id) => cache.accepted.has(id))
}
