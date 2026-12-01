/**
 * Checks the embedded MVR cache against the chain, independently of MVR's
 * type registry. For every MVR package name in the testnet cache it reads the
 * package's latest object from the public Sui testnet GraphQL endpoint and:
 *
 * - confirms the id is a Move package;
 * - confirms every cached type for that package (`name::module::Type` →
 *   `0x…::module::Type`) matches the package's on-chain type-origin table.
 *
 * Limitation: it trusts MVR's name → latest package id mapping (the cache's
 * `packages` block) and verifies everything derived from it. Run via
 * `bun run scripts/verify-mvr-cache.ts`; exits non-zero on any mismatch.
 */
import { normalizeSuiAddress } from '@mysten/sui/utils'
import { getMvrCache } from '../src/tenant/mvr/mvrCache.generated'

const GRAPHQL_URL =
  process.env.SUI_GRAPHQL_URL ?? 'https://graphql.testnet.sui.io/graphql'

type Resolution = {
  packages: Record<string, string>
  types: Record<string, string>
}

type TypeOrigin = { module: string; struct: string; definingId: string }

const cache = getMvrCache('testnet') as Resolution

async function fetchTypeOrigins(id: string): Promise<TypeOrigin[] | null> {
  const response = await fetch(GRAPHQL_URL, {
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

if (problems.length > 0) {
  console.error(`verify-mvr-cache: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(
  `verify-mvr-cache: ${originsByName.size} packages and ${checked} types match the chain`,
)
