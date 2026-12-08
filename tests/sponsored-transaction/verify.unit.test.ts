import { Transaction } from '@mysten/sui/transactions'
import { toBase58, toBase64 } from '@mysten/sui/utils'
import { describe, expect, it } from 'vitest'
import { addressAliasRestrictedMoveCalls } from '#src/address-alias'
import {
  SponsoredTransactionError,
  verifySponsoredTransactionBytes,
} from '#src/sponsored-transaction'
import { getTenantWorldPackageIds, TenantId } from '#src/tenant'

const USER = `0x${'a'.repeat(64)}`
const SPONSOR = `0x${'5'.repeat(64)}`
const ALIAS = `0x${'c'.repeat(64)}`
const OTHER = `0x${'e'.repeat(64)}`
const WORLD = `0x${'7'.repeat(64)}`

function ref(fill: string) {
  return {
    objectId: `0x${fill.repeat(64)}`,
    version: '1',
    digest: toBase58(new Uint8Array(32).fill(1)),
  }
}

/** Builds sponsored transaction bytes offline (no client round-trips). */
async function sponsoredBytes(
  build: (tx: Transaction) => void,
  {
    sender = USER,
    gasOwner = SPONSOR,
  }: { sender?: string; gasOwner?: string } = {},
): Promise<string> {
  const tx = new Transaction()
  tx.setSender(sender)
  tx.setGasOwner(gasOwner)
  tx.setGasPrice(1_000)
  tx.setGasBudget(1_000_000)
  tx.setGasPayment([ref('b')])
  build(tx)
  return toBase64(
    await tx.build({ restrictedMoveCalls: addressAliasRestrictedMoveCalls() }),
  )
}

const aliasAdd = (address: string) => (tx: Transaction) => {
  tx.moveCall({
    target: '0x2::address_alias::add',
    arguments: [tx.objectRef(ref('d')), tx.pure.address(address)],
  })
}

const entityCall = (tx: Transaction) => {
  tx.moveCall({
    target: `${WORLD}::storage_unit::set_metadata`,
    arguments: [tx.objectRef(ref('f')), tx.pure.string('My SSU')],
  })
}

function expectVerificationFailure(fn: () => unknown, message: RegExp) {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(SponsoredTransactionError)
    expect((error as SponsoredTransactionError).code).toBe(
      'verification_failed',
    )
    expect((error as Error).message).toMatch(message)
    return
  }
  throw new Error('expected verification to fail')
}

describe('verifySponsoredTransactionBytes', () => {
  it('accepts an alias add for the requested address and returns it', async () => {
    const bytes = await sponsoredBytes(aliasAdd(ALIAS))

    expect(
      verifySponsoredTransactionBytes(bytes, {
        sender: USER,
        expectation: {
          kind: 'address-alias',
          request: { action: 'add', personalAccessKeyAddress: ALIAS },
        },
      }),
    ).toEqual({ sender: USER, gasOwner: SPONSOR, aliasAddress: ALIAS })
  })

  it('rejects an alias add for a different address', async () => {
    const bytes = await sponsoredBytes(aliasAdd(OTHER))

    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: {
            kind: 'address-alias',
            request: { action: 'add', personalAccessKeyAddress: ALIAS },
          },
        }),
      /does not add the requested address/,
    )
  })

  it('rejects an alias transaction calling a different function', async () => {
    const bytes = await sponsoredBytes(aliasAdd(ALIAS))

    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: { kind: 'address-alias', request: { action: 'enable' } },
        }),
      /address_alias::enable/,
    )
  })

  it('rejects an alias call bundled with a transfer', async () => {
    const bytes = await sponsoredBytes((tx) => {
      aliasAdd(ALIAS)(tx)
      tx.transferObjects([tx.objectRef(ref('9'))], OTHER)
    })

    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: {
            kind: 'address-alias',
            request: { action: 'add', personalAccessKeyAddress: ALIAS },
          },
        }),
      /single/,
    )
  })

  it('rejects bytes whose sender is not the signing account', async () => {
    const bytes = await sponsoredBytes(entityCall, { sender: OTHER })

    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
        }),
      /sender/,
    )
  })

  it('rejects bytes where the user pays gas', async () => {
    const bytes = await sponsoredBytes(entityCall, { gasOwner: USER })

    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
        }),
      /sponsor/,
    )
  })

  it('accepts an ordinary entity Move call', async () => {
    const bytes = await sponsoredBytes(entityCall)

    expect(
      verifySponsoredTransactionBytes(bytes, {
        sender: USER,
        expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
      }),
    ).toEqual({ sender: USER, gasOwner: SPONSOR })
  })

  it('rejects an entity action that transfers objects', async () => {
    const bytes = await sponsoredBytes((tx) => {
      entityCall(tx)
      tx.transferObjects([tx.objectRef(ref('9'))], OTHER)
    })

    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
        }),
      /dangerous/,
    )
  })

  describe('entity-action package allowlist', () => {
    const ATTACKER = `0x${'6'.repeat(64)}`

    it('rejects a call into a package that is not a world package', async () => {
      const bytes = await sponsoredBytes((tx) => {
        tx.moveCall({
          target: `${ATTACKER}::drain::take`,
          arguments: [tx.objectRef(ref('9'))],
        })
      })

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, {
            sender: USER,
            expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
          }),
        /not a world package/,
      )
    })

    it('rejects an asset-moving framework call even without a transfer command', async () => {
      const bytes = await sponsoredBytes((tx) => {
        entityCall(tx)
        tx.moveCall({
          target: '0x2::transfer::public_transfer',
          typeArguments: [`${WORLD}::storage_unit::StorageUnit`],
          arguments: [tx.objectRef(ref('9')), tx.pure.address(OTHER)],
        })
      })

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, {
            sender: USER,
            expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
          }),
        /not a world package/,
      )
    })

    it.each([
      ['0x2::sui::transfer', [OTHER]],
      ['0x2::coin::send_funds', [OTHER]],
      ['0x2::kiosk::list', []],
      ['0x2::package::make_immutable', []],
      ['0x2::object::id_from_address', [OTHER]],
    ])(
      'rejects framework call %s alongside a world call',
      async (target, addresses) => {
        const bytes = await sponsoredBytes((tx) => {
          entityCall(tx)
          tx.moveCall({
            target,
            arguments: [
              tx.objectRef(ref('9')),
              ...addresses.map((address) => tx.pure.address(address)),
            ],
          })
        })

        expectVerificationFailure(
          () =>
            verifySponsoredTransactionBytes(bytes, {
              sender: USER,
              expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
            }),
          /not a world package/,
        )
      },
    )

    it('accepts calls into a world package the MVR cache knows for the tenant', async () => {
      const [worldPackage] = getTenantWorldPackageIds(TenantId.TAUCETI)
      expect(worldPackage).toBeDefined()
      const bytes = await sponsoredBytes((tx) => {
        tx.moveCall({
          target: `${worldPackage}::metadata::edit`,
          arguments: [tx.objectRef(ref('f'))],
        })
      })

      expect(() =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: { kind: 'entity-action', tenantId: TenantId.TAUCETI },
        }),
      ).not.toThrow()
    })

    it('fails closed when no world package ids are known', async () => {
      const bytes = await sponsoredBytes(entityCall)

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, {
            sender: USER,
            expectation: {
              kind: 'entity-action',
              tenantId: TenantId.STILLNESS,
            },
          }),
        /No world package ids/,
      )
    })
  })

  describe('manifest-create', () => {
    const NAME = 'Corp members'
    const expectation = {
      kind: 'manifest-create',
      name: NAME,
      worldPackageIds: [WORLD],
    } as const

    /** The gateway's shape: `manifest::new(name)`, cap transferred to `recipient`. */
    const createManifest =
      ({
        pkg = WORLD,
        fn = 'new',
        name = NAME,
        recipient = USER,
      }: {
        pkg?: string
        fn?: string
        name?: string
        recipient?: string
      } = {}) =>
      (tx: Transaction) => {
        const cap = tx.moveCall({
          target: `${pkg}::manifest::${fn}`,
          arguments: [tx.pure.string(name)],
        })
        tx.transferObjects([cap], recipient)
      }

    it('accepts the gateway shape for the requested name', async () => {
      const bytes = await sponsoredBytes(createManifest())

      expect(
        verifySponsoredTransactionBytes(bytes, { sender: USER, expectation }),
      ).toEqual({ sender: USER, gasOwner: SPONSOR })
    })

    it.each([
      [
        'a transfer of the cap to another address',
        createManifest({ recipient: OTHER }),
        /transfer the new manifest cap/,
      ],
      ['a different name', createManifest({ name: 'Other' }), /manifest::new/],
      [
        'a call into a package that is not a world package',
        createManifest({ pkg: `0x${'6'.repeat(64)}` }),
        /manifest::new/,
      ],
      [
        'a different manifest function',
        createManifest({ fn: 'rename' }),
        /manifest::new/,
      ],
      [
        'an extra command',
        (tx: Transaction) => {
          createManifest()(tx)
          tx.transferObjects([tx.objectRef(ref('9'))], USER)
        },
        /manifest::new/,
      ],
      [
        'a transfer of another object',
        (tx: Transaction) => {
          tx.moveCall({
            target: `${WORLD}::manifest::new`,
            arguments: [tx.pure.string(NAME)],
          })
          tx.transferObjects([tx.objectRef(ref('9'))], USER)
        },
        /transfer the new manifest cap/,
      ],
      [
        'a missing transfer',
        (tx: Transaction) => {
          tx.moveCall({
            target: `${WORLD}::manifest::new`,
            arguments: [tx.pure.string(NAME)],
          })
        },
        /transfer the new manifest cap/,
      ],
    ])('rejects %s', async (_, build, message) => {
      const bytes = await sponsoredBytes(build)

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, { sender: USER, expectation }),
        message,
      )
    })

    it('fails closed when no world package ids are known', async () => {
      const bytes = await sponsoredBytes(createManifest())

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, {
            sender: USER,
            expectation: {
              kind: 'manifest-create',
              name: NAME,
              tenantId: TenantId.STILLNESS,
            },
          }),
        /No world package ids/,
      )
    })
  })

  it('rejects undecodable bytes', () => {
    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes('AAEC', {
          sender: USER,
          expectation: { kind: 'entity-action', worldPackageIds: [WORLD] },
        }),
      /decoded/,
    )
  })
})
