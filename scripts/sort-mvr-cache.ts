/**
 * Sorts the `packages` and `types` object keys in mvrCache.generated.ts
 * alphabetically, making `gen:mvr` output deterministic across runs.
 * mvr-static returns registry entries in unspecified order, so without this
 * step each regeneration produces a different key ordering that triggers the
 * drift check even when no data has changed.
 */
const cachePath = new URL(
  '../src/tenant/mvr/mvrCache.generated.ts',
  import.meta.url,
).pathname

function sortBlock(body: string): string {
  // Each entry is two lines: "    'key':\n      'value',"
  const lines = body.split('\n')
  const pairs: [string, string][] = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    pairs.push([lines[i], lines[i + 1]])
  }
  pairs.sort(([a], [b]) => a.localeCompare(b))
  return pairs.flat().join('\n')
}

let source = await Bun.file(cachePath).text()

// Match non-empty packages/types blocks (skips `packages: {}` on one line)
source = source.replace(
  /\b(packages|types): \{\n((?: {4}"[^"]+":?\n {6}"[^"]+",\n)+) {2}\}/g,
  (_, key, body) => `${key}: {\n${sortBlock(body.slice(0, -1))}\n  }`,
)

await Bun.write(cachePath, source)
console.log('sort-mvr-cache: sorted packages and types keys')
