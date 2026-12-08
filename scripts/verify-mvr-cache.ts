/**
 * Checks the embedded MVR cache against the chain, independently of MVR's
 * type registry. For every MVR package name in the testnet cache it reads the
 * package's latest object from the public Sui testnet GraphQL endpoint and:
 *
 * - confirms the id is a Move package;
 * - confirms every cached type for that package (`name::module::Type` →
 *   `0x…::module::Type`) matches the package's on-chain type-origin table;
 * - confirms every generated ObjectRegistry id is a shared object of the
 *   tier's cached ObjectRegistry type.
 *
 * Limitation: it trusts MVR's name → latest package id mapping (the cache's
 * `packages` block) and verifies everything derived from it. A package with no
 * cached types can only be confirmed to be *a* Move package; those are
 * reported as warnings. Run via `bun run scripts/verify-mvr-cache.ts`; exits
 * non-zero on any mismatch. Transient endpoint failures are retried.
 */
import { normalizeSuiAddress } from '@mysten/sui/utils'
import { getMvrCache } from '../src/tenant/mvr/mvrCache.generated'
import { OBJECT_REGISTRY_IDS } from '../src/tenant/mvr/objectRegistry.generated'

const GRAPHQL_URL =
  process.env.SUI_GRAPHQL_URL ?? 'https://graphql.testnet.sui.io/graphql'

type Resolution = {
  packages: Record<string, string>
  types: Record<string, string>
}

type TypeOrigin = { module: string; struct: string; definingId: string }

const cache = getMvrCache('testnet') as Resolution

const MAX_ATTEMPTS = 4

/** Retries network errors, 429 and 5xx with exponential backoff (1s, 2s, 4s). */
async function fetchWithRetry(init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(GRAPHQL_URL, init)
      const retryable = response.status === 429 || response.status >= 500
      if (!retryable || attempt === MAX_ATTEMPTS) return response
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) throw error
    }
    await Bun.sleep(1_000 * 2 ** (attempt - 1))
  }
}

async function fetchTypeOrigins(id: string): Promise<TypeOrigin[] | null> {
  const response = await fetchWithRetry({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: `query ($id: SuiAddress!) {
        object(address: $id) { asMovePackage { typeOrigins { module struct definingId } } }
      }`,
      variables: { id },
    }),
  })
  if (!response.ok) {
    throw new Error(`GraphQL ${response.status} ${response.statusText}`)
  }
  const body = (await response.json()) as {
    data?: {
      object?: { asMovePackage?: { typeOrigins: TypeOrigin[] } | null } | null
    }
    errors?: unknown
  }
  if (body.errors) throw new Error(JSON.stringify(body.errors))
  return body.data?.object?.asMovePackage?.typeOrigins ?? null
}

async function fetchObjectType(
  id: string,
): Promise<{ type?: string; shared: boolean } | null> {
  const response = await fetchWithRetry({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: `query ($id: SuiAddress!) {
        object(address: $id) { owner { __typename } asMoveObject { contents { type { repr } } } }
      }`,
      variables: { id },
    }),
  })
  if (!response.ok) {
    throw new Error(`GraphQL ${response.status} ${response.statusText}`)
  }
  const body = (await response.json()) as {
    data?: {
      object?: {
        owner?: { __typename: string } | null
        asMoveObject?: { contents?: { type?: { repr: string } } } | null
      } | null
    }
    errors?: unknown
  }
  if (body.errors) throw new Error(JSON.stringify(body.errors))
  const object = body.data?.object
  if (!object) return null
  return {
    ...(object.asMoveObject?.contents?.type?.repr !== undefined
      ? { type: object.asMoveObject.contents.type.repr }
      : {}),
    shared: object.owner?.__typename === 'Shared',
  }
}

const problems: string[] = []
const originsByName = new Map<string, TypeOrigin[]>()

for (const [name, id] of Object.entries(cache.packages)) {
  const origins = await fetchTypeOrigins(id)
  if (!origins) {
    problems.push(`${name}: ${id} is not a Move package on testnet`)
    continue
  }
  originsByName.set(name, origins)
}

let checked = 0
for (const [fullName, tag] of Object.entries(cache.types)) {
  const [name, module, struct] = fullName.split('::')
  const [definingId, tagModule, tagStruct] = tag.split('::')
  if (!name || !module || !struct || !definingId) {
    problems.push(`${fullName}: unparseable entry ${tag}`)
    continue
  }
  if (tagModule !== module || tagStruct !== struct) {
    problems.push(`${fullName}: cached tag ${tag} names a different type`)
    continue
  }
  const origins = originsByName.get(name)
  if (!origins) {
    problems.push(`${fullName}: no verified package for ${name}`)
    continue
  }
  const origin = origins.find((o) => o.module === module && o.struct === struct)
  if (!origin) {
    problems.push(`${fullName}: ${name} defines no ${module}::${struct}`)
  } else if (
    normalizeSuiAddress(origin.definingId) !== normalizeSuiAddress(definingId)
  ) {
    problems.push(
      `${fullName}: cached ${definingId}, on-chain type origin ${origin.definingId}`,
    )
  }
  checked += 1
}

// Packages whose latest id no cached type ties to an on-chain type origin:
// only confirmed to be a Move package, not that it is the right one.
const typedNames = new Set(
  Object.keys(cache.types).map((fullName) => fullName.split('::')[0]),
)
const untied = [...originsByName.keys()].filter((name) => !typedNames.has(name))
for (const name of untied) {
  const message = `${name}: no cached types, so ${cache.packages[name]} is only confirmed to be a Move package`
  console.warn(`verify-mvr-cache: warning: ${message}`)
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${message}`)
}

/** Normalizes the package address of `0x…::module::Type`, which GraphQL may shorten. */
function normalizeTypeTag(tag: string): string {
  const [address, ...rest] = tag.split('::')
  return [normalizeSuiAddress(address ?? ''), ...rest].join('::')
}

const registries = Object.entries(OBJECT_REGISTRY_IDS)
for (const [tier, id] of registries) {
  const core = tier === 'live' ? 'world-core' : `world-core-${tier}`
  const tag =
    cache.types[`@evefrontier/${core}::object_registry::ObjectRegistry`]
  const object = await fetchObjectType(id)
  if (!tag) {
    problems.push(`${tier}: ObjectRegistry ${id} has no cached type`)
  } else if (!object?.type || !object.shared) {
    problems.push(`${tier}: ObjectRegistry ${id} is not a shared object`)
  } else if (normalizeTypeTag(object.type) !== normalizeTypeTag(tag)) {
    problems.push(
      `${tier}: ObjectRegistry ${id} is a ${object.type}, not ${tag}`,
    )
  }
}

if (problems.length > 0) {
  console.error(`verify-mvr-cache: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(
  `verify-mvr-cache: ${originsByName.size} packages, ${checked} types and ${registries.length} object registries match the chain`,
)
