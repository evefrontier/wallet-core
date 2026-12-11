import { beforeEach, describe, expect, it, vi } from 'vitest'

// Stillness stands in for a tenant with no pinned packages, whatever the
// generated MVR cache holds.
vi.mock('#src/tenant/tenants', async (importOriginal) => {
  const real = await importOriginal<typeof import('#src/tenant/tenants')>()
  return {
    ...real,
    getTenantWorldPackageIds: (tenant: string) =>
      tenant === real.TenantId.STILLNESS
        ? []
        : real.getTenantWorldPackageIds(tenant as never),
  }
})

import {
  clearWorldPackageVersionCache,
  getTenantWorldPackageIds,
  MAX_UNKNOWN_WORLD_PACKAGES,
  resolveWorldPackageVersions,
  TenantId,
  type WorldPackageVersionsClient,
} from '#src/tenant'

const PINNED = getTenantWorldPackageIds(TenantId.TAUCETI)
const NEWER = `0x${'c'.repeat(64)}`
const OLDER = `0x${'d'.repeat(64)}`
const STRANGER = `0x${'e'.repeat(64)}`
const STRANGER_NEWER = `0x${'f'.repeat(64)}`
const MISSING = `0x${'9'.repeat(64)}`

const id = (n: number) => `0x${n.toString(16).padStart(64, '0')}`

type Lineages = string[][]

/** Every pinned package, OLDER and NEWER form one lineage; STRANGER another. */
const DEFAULT_LINEAGES: Lineages = [
  [OLDER, ...PINNED, NEWER],
  [STRANGER, STRANGER_NEWER],
]

/** A fullnode that knows `lineages`; any other id is not found. */
function fullnode(lineages: Lineages = DEFAULT_LINEAGES) {
  const listPackageVersions = vi.fn(
    async ({ packageId }: { packageId?: string }) => {
      const lineage = lineages.find((l) => l.includes(packageId ?? ''))
      if (!lineage) throw new Error('NOT_FOUND')
      return {
        response: { versions: lineage.map((p) => ({ packageId: p })) },
      }
    },
  )
  return {
    client: {
      movePackageService: { listPackageVersions },
    } as unknown as WorldPackageVersionsClient,
    listPackageVersions,
  }
}

const clientWith = (listPackageVersions: unknown) =>
  ({ movePackageService: { listPackageVersions } }) as never

beforeEach(() => clearWorldPackageVersionCache())

describe('resolveWorldPackageVersions', () => {
  it('needs pinned packages for the test tenant', () => {
    expect(PINNED.length).toBeGreaterThan(0)
  })

  it('accepts older and newer versions of pinned packages only', async () => {
    const { client } = fullnode()

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [
        OLDER,
        NEWER,
        STRANGER,
        MISSING,
      ]),
    ).resolves.toEqual([OLDER, NEWER])
  })

  it('asks the fullnode once per unknown package, with an abort signal', async () => {
    const { client, listPackageVersions } = fullnode()

    await resolveWorldPackageVersions(client, TenantId.TAUCETI, [
      OLDER,
      STRANGER,
    ])

    expect(listPackageVersions).toHaveBeenCalledTimes(2)
    expect(listPackageVersions).toHaveBeenCalledWith(
      { packageId: OLDER },
      { abort: expect.any(AbortSignal) },
    )
  })

  it('does not ask about pinned packages', async () => {
    const { client, listPackageVersions } = fullnode()

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [...PINNED]),
    ).resolves.toEqual([])
    expect(listPackageVersions).not.toHaveBeenCalled()
  })

  it('matches each candidate to its own pinned lineage', async () => {
    const half = Math.ceil(PINNED.length / 2)
    const OLD_A = id(1)
    const OLD_B = id(2)
    const { client } = fullnode([
      [OLD_A, ...PINNED.slice(0, half)],
      [OLD_B, ...PINNED.slice(half)],
      [STRANGER],
    ])

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [
        OLD_A,
        STRANGER,
        OLD_B,
      ]),
    ).resolves.toEqual([OLD_A, OLD_B])
  })

  it('normalizes and de-duplicates candidates', async () => {
    const { client, listPackageVersions } = fullnode()

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [
        OLDER.toUpperCase().replace('0X', '0x'),
        OLDER,
      ]),
    ).resolves.toEqual([OLDER])
    expect(listPackageVersions).toHaveBeenCalledOnce()
  })

  it('accepts nothing for a tenant with no pinned packages', async () => {
    const { client, listPackageVersions } = fullnode()

    await expect(
      resolveWorldPackageVersions(client, TenantId.STILLNESS, [OLDER]),
    ).resolves.toEqual([])
    expect(listPackageVersions).not.toHaveBeenCalled()
  })

  it('does not share answers between tenants with different packages', async () => {
    const { client } = fullnode()
    const other = TenantId.LIMINALITY
    expect(getTenantWorldPackageIds(other)).not.toEqual(PINNED)

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([OLDER])
    await expect(
      resolveWorldPackageVersions(client, other, [OLDER]),
    ).resolves.toEqual([])
  })

  it('shares the cache between client instances', async () => {
    const first = fullnode()
    const second = fullnode()

    await resolveWorldPackageVersions(first.client, TenantId.TAUCETI, [OLDER])
    await expect(
      resolveWorldPackageVersions(second.client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([OLDER])
    expect(second.listPackageVersions).not.toHaveBeenCalled()
  })

  it('caches acceptances for an hour, then asks again', async () => {
    const { client, listPackageVersions } = fullnode()
    let now = 0
    const options = { now: () => now }

    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER],
      options,
    )
    now = 3_599_999
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER], options),
    ).resolves.toEqual([OLDER])
    expect(listPackageVersions).toHaveBeenCalledOnce()

    now = 3_600_000
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER], options),
    ).resolves.toEqual([OLDER])
    expect(listPackageVersions).toHaveBeenCalledTimes(2)
  })

  it('stops accepting an expired package the fullnode no longer vouches for', async () => {
    const lineages: Lineages = [[OLDER, ...PINNED]]
    const { client } = fullnode(lineages)
    let now = 0
    const options = { now: () => now }

    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER],
      options,
    )
    lineages[0] = [...PINNED]
    lineages.push([OLDER])
    now = 3_600_000
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER], options),
    ).resolves.toEqual([])
  })

  it('keeps an expired acceptance when the lookup fails', async () => {
    const { client } = fullnode()
    let now = 0

    await resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER], {
      now: () => now,
    })
    now = 3_600_000
    await expect(
      resolveWorldPackageVersions(
        clientWith(vi.fn().mockRejectedValue(new Error('offline'))),
        TenantId.TAUCETI,
        [OLDER],
        { now: () => now },
      ),
    ).resolves.toEqual([OLDER])
  })

  it('keeps an expired acceptance when the cap is hit', async () => {
    const { client, listPackageVersions } = fullnode()
    let now = 0
    const options = { now: () => now }

    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER],
      options,
    )
    now = 3_600_000
    listPackageVersions.mockClear()
    const others = Array.from({ length: MAX_UNKNOWN_WORLD_PACKAGES }, (_, i) =>
      id(i + 1),
    )
    await expect(
      resolveWorldPackageVersions(
        client,
        TenantId.TAUCETI,
        [OLDER, ...others],
        options,
      ),
    ).resolves.toEqual([OLDER])
    expect(listPackageVersions).not.toHaveBeenCalled()
  })

  it('caches refusals for a minute', async () => {
    const { client, listPackageVersions } = fullnode()
    let now = 0
    const options = { now: () => now }

    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER, STRANGER],
      options,
    )
    now = 59_999
    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER, STRANGER],
      options,
    )
    expect(listPackageVersions).toHaveBeenCalledTimes(2)

    now = 60_000
    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER, STRANGER],
      options,
    )
    expect(listPackageVersions).toHaveBeenCalledTimes(3)
    expect(listPackageVersions).toHaveBeenLastCalledWith(
      { packageId: STRANGER },
      expect.anything(),
    )
  })

  it('does not cache a package the fullnode does not know', async () => {
    const lineages: Lineages = [[...PINNED]]
    const { client, listPackageVersions } = fullnode(lineages)

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [NEWER]),
    ).resolves.toEqual([])
    // The upgrade reaches the fullnode.
    lineages[0]?.push(NEWER)
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [NEWER]),
    ).resolves.toEqual([NEWER])
    expect(listPackageVersions).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['an empty lineage', { versions: [] }],
    [
      'a lineage with more pages',
      {
        versions: [{ packageId: STRANGER }],
        nextPageToken: new Uint8Array([1]),
      },
    ],
  ])('does not cache a refusal from %s', async (_, response) => {
    const listPackageVersions = vi.fn().mockResolvedValue({ response })

    await resolveWorldPackageVersions(
      clientWith(listPackageVersions),
      TenantId.TAUCETI,
      [STRANGER],
    )
    await resolveWorldPackageVersions(
      clientWith(listPackageVersions),
      TenantId.TAUCETI,
      [STRANGER],
    )

    expect(listPackageVersions).toHaveBeenCalledTimes(2)
  })

  it('ignores versions without a package id', async () => {
    const listPackageVersions = vi.fn().mockResolvedValue({
      response: { versions: [{}, { packageId: PINNED[0] }] },
    })

    await expect(
      resolveWorldPackageVersions(
        clientWith(listPackageVersions),
        TenantId.TAUCETI,
        [OLDER],
      ),
    ).resolves.toEqual([OLDER])
  })

  it('keeps the answers for other packages when one lookup fails', async () => {
    const { client } = fullnode()
    const onError = vi.fn()

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [MISSING, OLDER], {
        onError,
      }),
    ).resolves.toEqual([OLDER])
    expect(onError).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'NOT_FOUND' }),
    )
  })

  it('gives up and aborts after the timeout, without caching', async () => {
    let signal: AbortSignal | undefined
    const listPackageVersions = vi.fn(
      (_input: unknown, options: { abort: AbortSignal }) => {
        signal = options.abort
        return new Promise(() => undefined)
      },
    )
    const onError = vi.fn()

    await expect(
      resolveWorldPackageVersions(
        clientWith(listPackageVersions),
        TenantId.TAUCETI,
        [OLDER],
        { timeoutMs: 10, onError },
      ),
    ).resolves.toEqual([])
    expect(signal?.aborted).toBe(true)
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'World package lookup timed out' }),
    )

    const { client } = fullnode()
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([OLDER])
  })

  it('reports a timeout once, not the aborts it causes', async () => {
    const listPackageVersions = vi.fn(
      (_input: unknown, { abort }: { abort: AbortSignal }) =>
        new Promise((_, reject) => {
          abort.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    )
    const onError = vi.fn()
    const many = Array.from({ length: MAX_UNKNOWN_WORLD_PACKAGES }, (_, i) =>
      id(i + 1),
    )

    await resolveWorldPackageVersions(
      clientWith(listPackageVersions),
      TenantId.TAUCETI,
      many,
      { timeoutMs: 10, onError },
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(listPackageVersions).toHaveBeenCalledTimes(
      MAX_UNKNOWN_WORLD_PACKAGES,
    )
    expect(onError).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'World package lookup timed out' }),
    )
  })

  it('does not look up more than the cap of unknown packages', async () => {
    const { client, listPackageVersions } = fullnode()
    const onError = vi.fn()
    const many = [
      OLDER,
      ...Array.from({ length: MAX_UNKNOWN_WORLD_PACKAGES }, (_, i) =>
        id(i + 1),
      ),
    ]

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, many, { onError }),
    ).resolves.toEqual([])
    expect(listPackageVersions).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/at most 8/) }),
    )
  })

  it('looks up exactly the cap of unknown packages', async () => {
    const { client, listPackageVersions } = fullnode()
    const many = [
      OLDER,
      ...Array.from({ length: MAX_UNKNOWN_WORLD_PACKAGES - 1 }, (_, i) =>
        id(i + 1),
      ),
    ]

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, many),
    ).resolves.toEqual([OLDER])
    expect(listPackageVersions).toHaveBeenCalledTimes(
      MAX_UNKNOWN_WORLD_PACKAGES,
    )
  })

  it('keeps at most 256 refusals, dropping the oldest', async () => {
    const lineages: Lineages = Array.from({ length: 260 }, (_, i) => [
      id(i + 1),
    ])
    const { client, listPackageVersions } = fullnode(lineages)

    for (let i = 0; i < 257; i += 1) {
      await resolveWorldPackageVersions(client, TenantId.TAUCETI, [id(i + 1)])
    }
    listPackageVersions.mockClear()

    // id(1) was the oldest and was dropped; id(2) is still cached.
    await resolveWorldPackageVersions(client, TenantId.TAUCETI, [id(2)])
    expect(listPackageVersions).not.toHaveBeenCalled()
    await resolveWorldPackageVersions(client, TenantId.TAUCETI, [id(1)])
    expect(listPackageVersions).toHaveBeenCalledOnce()
  })

  it('accepts nothing when the request fails', async () => {
    const onError = vi.fn()

    await expect(
      resolveWorldPackageVersions(
        clientWith(vi.fn().mockRejectedValue(new Error('offline'))),
        TenantId.TAUCETI,
        [OLDER],
        { onError },
      ),
    ).resolves.toEqual([])
    expect(onError).toHaveBeenCalledOnce()
  })
})
