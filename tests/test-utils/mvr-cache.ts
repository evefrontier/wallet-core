import { onTestFinished } from 'vitest'
import { getMvrCache, WORLD_PACKAGES, worldMvrName } from '#src/tenant'
import { OBJECT_REGISTRY_IDS } from '#src/tenant/mvr/objectRegistry.generated'

type Entries = Record<string, string>

/**
 * Removes the live tier's world packages, types and ObjectRegistry from the
 * embedded caches until the current test finishes, so stillness behaves like a
 * tenant whose tier the cache does not cover. The currency entries stay.
 */
export function uncacheLiveWorld(): void {
  const cache = getMvrCache('testnet') as { packages: Entries; types: Entries }
  const names = WORLD_PACKAGES.map((pkg) => worldMvrName(pkg, 'live'))
  const isLive = (key: string) =>
    names.some((name) => key === name || key.startsWith(`${name}::`))

  const removed: [Entries, string, string][] = []
  for (const entries of [cache.packages, cache.types]) {
    for (const [key, value] of Object.entries(entries)) {
      if (!isLive(key)) continue
      removed.push([entries, key, value])
      delete entries[key]
    }
  }
  const registry = OBJECT_REGISTRY_IDS.live
  delete OBJECT_REGISTRY_IDS.live

  onTestFinished(() => {
    for (const [entries, key, value] of removed) entries[key] = value
    if (registry !== undefined) OBJECT_REGISTRY_IDS.live = registry
  })
}
