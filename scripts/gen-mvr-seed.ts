/**
 * Regenerates the WORLD_MVR_SCAN_SEED region in worldTypeKeys.ts from the
 * cross-product of WORLD_TYPE_KEYS × WORLD_SCAN_TIERS. Run via `bun run gen:mvr`.
 */
import {
  WORLD_SCAN_TIERS,
  WORLD_TYPE_KEYS,
} from '../src/tenant/mvr/worldTypeKeys'

const seedPath = new URL('../src/tenant/mvr/worldTypeKeys.ts', import.meta.url)
  .pathname

function mvrPkgName(pkg: string, tier: string): string {
  const dashed = pkg.replaceAll('_', '-')
  return tier === 'live'
    ? `@evefrontier/world-${dashed}`
    : `@evefrontier/world-${dashed}-${tier}`
}

const tierEntries = WORLD_SCAN_TIERS.map((tier) => {
  const seeds = WORLD_TYPE_KEYS.map((key) => {
    const sep = key.indexOf('::')
    const pkg = key.slice(0, sep)
    const rest = key.slice(sep)
    return `    '${mvrPkgName(pkg, tier)}${rest}',`
  })
  return `  ${tier}: [\n${seeds.join('\n')}\n  ],`
})

const generated =
  `export const WORLD_MVR_SCAN_SEED = {\n` +
  tierEntries.join('\n') +
  `\n} as const satisfies Record<WorldScanTier, string[]>`

const source = await Bun.file(seedPath).text()
const region =
  /\/\/ @generated:begin WORLD_MVR_SCAN_SEED\nexport const WORLD_MVR_SCAN_SEED = \{[\s\S]*?\} as const satisfies Record<WorldScanTier, string\[\]>\n\/\/ @generated:end WORLD_MVR_SCAN_SEED/

if (!region.test(source)) {
  console.error(
    'gen-mvr-seed: region markers not found in worldTypeKeys.ts — nothing written',
  )
  process.exit(1)
}

const updated = source.replace(
  region,
  `// @generated:begin WORLD_MVR_SCAN_SEED\n${generated}\n// @generated:end WORLD_MVR_SCAN_SEED`,
)

if (updated !== source) {
  await Bun.write(seedPath, updated)
  console.log('gen-mvr-seed: WORLD_MVR_SCAN_SEED regenerated')
} else {
  console.log('gen-mvr-seed: WORLD_MVR_SCAN_SEED already up to date')
}
