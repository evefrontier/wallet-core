/**
 * Sorts the `packages` and `types` object keys in mvrCache.generated.ts
 * alphabetically, making `gen:mvr` output deterministic across runs.
 * mvr-static returns registry entries in unspecified order, so without this
 * step each regeneration produces a different key ordering that triggers the
 * drift check even when no data has changed.
 *
 * It expects mvr-static's raw output (double-quoted, two lines per entry), so
 * it runs inside `gen:mvr` before formatting. It exits non-zero when that
 * format no longer matches instead of reporting a sort it did not do.
 */
const cachePath = new URL(
  '../src/tenant/mvr/mvrCache.generated.ts',
  import.meta.url,
).pathname

function fail(message: string): never {
  console.error(`sort-mvr-cache: ${message}`)
  process.exit(1)
}

function sortBlock(body: string): string {
  // Each entry is two lines: "    'key':\n      'value',"
  const lines = body.split('\n')
  if (lines.length % 2 !== 0) {
    fail(
      'a packages/types block has an odd line count; the entry format changed',
    )
  }
  const pairs: [string, string][] = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    pairs.push([lines[i], lines[i + 1]])
  }
  pairs.sort(([a], [b]) => a.localeCompare(b))
  return pairs.flat().join('\n')
}

let source = await Bun.file(cachePath).text()

// Every packages/types block that is not the one-line empty `{}`.
const nonEmptyBlocks = source.match(/\b(packages|types): \{\n/g)?.length ?? 0

// Match non-empty packages/types blocks (skips `packages: {}` on one line)
let sortedBlocks = 0
source = source.replace(
  /\b(packages|types): \{\n((?: {4}"[^"]+":?\n {6}"[^"]+",\n)+) {2}\}/g,
  (_, key, body) => {
    sortedBlocks += 1
    return `${key}: {\n${sortBlock(body.slice(0, -1))}\n  }`
  },
)

// If mvr-static's output format changes, the pattern stops matching; fail
// rather than leave the cache unsorted behind a success message.
if (sortedBlocks !== nonEmptyBlocks) {
  fail(
    `matched ${sortedBlocks} of ${nonEmptyBlocks} non-empty packages/types blocks; the generator output format changed`,
  )
}

await Bun.write(cachePath, source)
console.log(`sort-mvr-cache: sorted ${sortedBlocks} packages/types blocks`)
