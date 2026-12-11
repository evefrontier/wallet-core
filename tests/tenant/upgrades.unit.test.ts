import type { SuiGraphQLClient } from '@mysten/sui/graphql'
import { describe, expect, it, vi } from 'vitest'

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
  getTenantWorldPackageIds,
  resolveWorldPackageVersions,
  TenantId,
} from '#src/tenant'

const PINNED = getTenantWorldPackageIds(TenantId.TAUCETI)
const LATEST = `0x${'c'.repeat(64)}`
const OLDER = `0x${'d'.repeat(64)}`
const STRANGER = `0x${'e'.repeat(64)}`
const STRANGER_LATEST = `0x${'f'.repeat(64)}`

/** Every pinned package and OLDER share LATEST; STRANGER has its own lineage. */
function chain() {
  const query = vi.fn(
    async ({ variables }: { variables: { keys: { address: string }[] } }) => ({
      data: {
        multiGetPackages: variables.keys.map(({ address }) => {
          if (address === STRANGER) {
            return { packageAt: { address: STRANGER_LATEST } }
          }
          return [...PINNED, OLDER, LATEST].includes(address)
            ? { packageAt: { address: LATEST } }
            : null
        }),
      },
    }),
  )
  return { client: { query } as unknown as SuiGraphQLClient, query }
}

describe('resolveWorldPackageVersions', () => {
  it('needs pinned packages for the test tenant', () => {
    expect(PINNED.length).toBeGreaterThan(0)
  })

  it('accepts older and newer versions of pinned packages only', async () => {
    const { client } = chain()
    const missing = `0x${'9'.repeat(64)}`

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [
        OLDER,
        LATEST,
        STRANGER,
        missing,
      ]),
    ).resolves.toEqual([OLDER, LATEST])
  })

  it('matches each candidate to its own pinned lineage', async () => {
    // Half the pinned packages share LATEST_A, the rest LATEST_B.
    const LATEST_A = `0x${'a'.repeat(64)}`
    const LATEST_B = `0x${'b'.repeat(64)}`
    const OLD_A = `0x${'1'.repeat(64)}`
    const OLD_B = `0x${'2'.repeat(64)}`
    const half = Math.ceil(PINNED.length / 2)
    const lineage = new Map<string, string>([
      ...PINNED.map((id, i): [string, string] => [
        id,
        i < half ? LATEST_A : LATEST_B,
      ]),
      [OLD_A, LATEST_A],
      [OLD_B, LATEST_B],
      [STRANGER, STRANGER_LATEST],
    ])
    const query = vi.fn(
      async ({
        variables,
      }: {
        variables: { keys: { address: string }[] }
      }) => ({
        data: {
          multiGetPackages: variables.keys.map(({ address }) => {
            const latest = lineage.get(address)
            return latest === undefined
              ? null
              : { packageAt: { address: latest } }
          }),
        },
      }),
    )

    await expect(
      resolveWorldPackageVersions({ query } as never, TenantId.TAUCETI, [
        OLD_A,
        STRANGER,
        OLD_B,
      ]),
    ).resolves.toEqual([OLD_A, OLD_B])
  })

  it('caches acceptances for good and refusals for a minute', async () => {
    const { client, query } = chain()
    let now = 0
    const clock = () => now

    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER, STRANGER],
      clock,
    )
    now = 59_999
    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER, STRANGER],
      clock,
    )
    expect(query).toHaveBeenCalledOnce()

    now = 60_000
    await resolveWorldPackageVersions(
      client,
      TenantId.TAUCETI,
      [OLDER, STRANGER],
      clock,
    )
    expect(query).toHaveBeenCalledTimes(2)
    expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({
        variables: {
          keys: [...PINNED, STRANGER].map((address) => ({ address })),
        },
      }),
    )
  })

  it('normalizes and de-duplicates candidates', async () => {
    const { client, query } = chain()

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [
        OLDER.toUpperCase().replace('0X', '0x'),
        OLDER,
      ]),
    ).resolves.toEqual([OLDER])
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: { keys: [...PINNED, OLDER].map((address) => ({ address })) },
      }),
    )
  })

  it('accepts nothing for a tenant with no pinned packages', async () => {
    const { client, query } = chain()

    await expect(
      resolveWorldPackageVersions(client, TenantId.STILLNESS, [OLDER]),
    ).resolves.toEqual([])
    expect(query).not.toHaveBeenCalled()
  })

  it('does not share answers between tenants with different packages', async () => {
    const { client } = chain()
    const other = TenantId.LIMINALITY
    expect(getTenantWorldPackageIds(other)).not.toEqual(PINNED)

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([OLDER])
    await expect(
      resolveWorldPackageVersions(client, other, [OLDER]),
    ).resolves.toEqual([])
  })

  it('does not match on pinned packages the chain does not know', async () => {
    const query = vi.fn(async () => ({
      data: {
        multiGetPackages: [...PINNED.map(() => null), null],
      },
    }))

    await expect(
      resolveWorldPackageVersions({ query } as never, TenantId.TAUCETI, [
        OLDER,
      ]),
    ).resolves.toEqual([])
  })

  it('does not cache a refusal from a short answer', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ data: { multiGetPackages: [] } })
      .mockImplementation(chain().client.query)
    const client = { query } as unknown as SuiGraphQLClient

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([])
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([OLDER])
  })

  it('does not cache a failed lookup', async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(chain().client.query)
    const client = { query } as unknown as SuiGraphQLClient

    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([])
    await expect(
      resolveWorldPackageVersions(client, TenantId.TAUCETI, [OLDER]),
    ).resolves.toEqual([OLDER])
  })

  it.each([
    ['GraphQL errors', vi.fn().mockResolvedValue({ errors: [{}] })],
    ['a failed request', vi.fn().mockRejectedValue(new Error('offline'))],
    [
      'too few answers',
      vi.fn().mockResolvedValue({ data: { multiGetPackages: [] } }),
    ],
  ])('accepts nothing on %s', async (_, query) => {
    await expect(
      resolveWorldPackageVersions({ query } as never, TenantId.TAUCETI, [
        LATEST,
      ]),
    ).resolves.toEqual([])
  })
})
