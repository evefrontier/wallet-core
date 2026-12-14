import { Transaction, type TransactionArgument } from '@mysten/sui/transactions'
import { toBase58, toBase64 } from '@mysten/sui/utils'
import { describe, expect, it } from 'vitest'
import { addressAliasRestrictedMoveCalls } from '#src/address-alias'
import {
  type EntityActionTarget,
  SponsoredTransactionActions,
  SponsoredTransactionError,
  type SponsoredTransactionExpectation,
  verifySponsoredTransactionBytes,
} from '#src/sponsored-transaction'
import { getTenantWorldPackageIds, TenantId } from '#src/tenant'
import { uncacheLiveWorld } from '#tests/test-utils/mvr-cache'

const USER = `0x${'a'.repeat(64)}`
const SPONSOR = `0x${'5'.repeat(64)}`
const ALIAS = `0x${'c'.repeat(64)}`
const OTHER = `0x${'e'.repeat(64)}`
const WORLD = `0x${'7'.repeat(64)}`
const ENTITY = `0x${'1'.repeat(64)}`
const CHARACTER = `0x${'2'.repeat(64)}`
const MANIFEST = `0x${'4'.repeat(64)}`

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

function shared(tx: Transaction, objectId: string, mutable = true) {
  return tx.sharedObjectRef({ objectId, initialSharedVersion: '1', mutable })
}

type ActionCall = (
  tx: Transaction,
  entity: ReturnType<typeof shared>,
  character: ReturnType<typeof shared>,
) => TransactionArgument

/**
 * The gateway's owner request around `action` (go-services
 * `web3/policy.go` `prepareOwnerRequest`): borrow the owner's access, act,
 * verify the owner, complete the request, return the access.
 */
const ownerRequest =
  (
    action: ActionCall,
    {
      entity = ENTITY,
      pkg = WORLD,
      verifyOwner = 'entity::verify_owner',
    }: { entity?: string; pkg?: string; verifyOwner?: string } = {},
  ) =>
  (tx: Transaction) => {
    const entityArg = shared(tx, entity)
    const characterArg = shared(tx, CHARACTER)
    const borrowed = tx.moveCall({
      target: `${pkg}::entity::borrow_access`,
      arguments: [
        characterArg,
        tx.objectRef(ref('c')),
        tx.receivingRef(ref('d')),
      ],
    })
    const cap = borrowed[0] as TransactionArgument
    const receipt = borrowed[1] as TransactionArgument
    const request = action(tx, entityArg, characterArg)
    tx.moveCall({
      target: `${pkg}::${verifyOwner}`,
      arguments: [entityArg, request, cap],
    })
    tx.moveCall({
      target: `${pkg}::entity::complete_request`,
      arguments: [entityArg, request],
    })
    tx.moveCall({
      target: `${pkg}::entity::return_access`,
      arguments: [characterArg, cap, receipt],
    })
  }

const detach =
  (pkg = WORLD): ActionCall =>
  (tx, entity) =>
    tx.moveCall({
      target: `${pkg}::access::detach_manifest`,
      arguments: [entity],
    })

/** A gateway-shaped manifest detach of `ENTITY`. */
const entityCall = ownerRequest(detach())

const DETACH_TARGET: EntityActionTarget = {
  action: SponsoredTransactionActions.MANIFEST_DETACH,
  entityObjectId: ENTITY,
}

const ENTITY_EXPECTATION: SponsoredTransactionExpectation = {
  kind: 'entity-action',
  target: DETACH_TARGET,
  worldPackageIds: [WORLD],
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
          expectation: ENTITY_EXPECTATION,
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
          expectation: ENTITY_EXPECTATION,
        }),
      /sponsor/,
    )
  })

  it('accepts an ordinary entity Move call', async () => {
    const bytes = await sponsoredBytes(entityCall)

    expect(
      verifySponsoredTransactionBytes(bytes, {
        sender: USER,
        expectation: ENTITY_EXPECTATION,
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
          expectation: ENTITY_EXPECTATION,
        }),
      /TransferObjects command/,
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
            expectation: ENTITY_EXPECTATION,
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
            expectation: ENTITY_EXPECTATION,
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
              expectation: ENTITY_EXPECTATION,
            }),
          /not a world package/,
        )
      },
    )

    it('accepts calls into a world package the MVR cache knows for the tenant', async () => {
      const worldPackage = getTenantWorldPackageIds(TenantId.TAUCETI)[0] ?? ''
      expect(worldPackage).not.toBe('')
      const bytes = await sponsoredBytes(
        ownerRequest(detach(worldPackage), { pkg: worldPackage }),
      )

      expect(() =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: {
            kind: 'entity-action',
            target: DETACH_TARGET,
            tenantId: TenantId.TAUCETI,
          },
        }),
      ).not.toThrow()
    })

    it('fails closed when no world package ids are known', async () => {
      uncacheLiveWorld()
      const bytes = await sponsoredBytes(entityCall)

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, {
            sender: USER,
            expectation: {
              kind: 'entity-action',
              target: DETACH_TARGET,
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
      uncacheLiveWorld()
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

  describe('entity targets', () => {
    const OTHER_ENTITY = `0x${'3'.repeat(64)}`
    const OTHER_MANIFEST = `0x${'8'.repeat(64)}`
    const CHARACTERS = [`0x${'b1'.repeat(32)}`, `0x${'b2'.repeat(32)}`]
    const METADATA = {
      name: 'My SSU',
      description: '',
      url: 'https://x.example',
    }

    const interact =
      (
        action: string,
        then: (
          tx: Transaction,
          entity: ReturnType<typeof shared>,
          request: TransactionArgument,
        ) => void,
      ): ActionCall =>
      (tx, entity) => {
        const request = tx.moveCall({
          target: `${WORLD}::entity::interact`,
          arguments: [entity, tx.pure.string(action)],
        })
        then(tx, entity, request)
        return request
      }

    const editMetadata = (metadata = METADATA) =>
      interact('edit_metadata', (tx, entity, request) => {
        tx.moveCall({
          target: `${WORLD}::metadata::edit`,
          arguments: [
            entity,
            request,
            tx.pure.string(metadata.name),
            tx.pure.string(metadata.description),
            tx.pure.string(metadata.url),
          ],
        })
      })

    const setPowerGrid = (on: boolean) =>
      interact('set_power_grid', (tx, entity, request) => {
        tx.moveCall({
          target: `${WORLD}::power_grid::set_power_grid`,
          arguments: [
            entity,
            request,
            tx.pure.bool(on),
            shared(tx, '0x6', false),
          ],
        })
      })

    /** The gateway's set-power-grid for a caller on the entity's manifest. */
    const listedSetPowerGrid = (tx: Transaction) => {
      const entity = shared(tx, ENTITY)
      const request = tx.moveCall({
        target: `${WORLD}::entity::interact`,
        arguments: [entity, tx.pure.string('set_power_grid')],
      })
      tx.moveCall({
        target: `${WORLD}::power_grid::set_power_grid`,
        arguments: [
          entity,
          request,
          tx.pure.bool(true),
          shared(tx, '0x6', false),
        ],
      })
      tx.moveCall({
        target: `${WORLD}::access::resolve`,
        arguments: [entity, request],
      })
      tx.moveCall({
        target: `${WORLD}::manifest::verify_character`,
        arguments: [
          shared(tx, MANIFEST, false),
          request,
          shared(tx, CHARACTER, false),
          tx.objectRef(ref('c')),
        ],
      })
      tx.moveCall({
        target: `${WORLD}::entity::complete_request`,
        arguments: [entity, request],
      })
    }

    const attach =
      (manifest = MANIFEST): ActionCall =>
      (tx, entity) =>
        tx.moveCall({
          target: `${WORLD}::access::attach_manifest`,
          arguments: [
            entity,
            shared(tx, manifest, false),
            tx.objectRef(ref('e')),
          ],
        })

    const attachListed: ActionCall = (tx, entity, character) =>
      tx.moveCall({
        target: `${WORLD}::access::attach_listed_manifest`,
        arguments: [
          entity,
          shared(tx, MANIFEST, false),
          character,
          tx.objectRef(ref('c')),
        ],
      })

    /** The gateway's add/remove-characters (`prepareManifestEdit`). */
    const editCharacters =
      (fn: string, characters = CHARACTERS, manifest = MANIFEST) =>
      (tx: Transaction) => {
        const value = tx.pure.vector('address', characters)
        tx.moveCall({
          target: `${WORLD}::manifest::${fn}`,
          arguments: [shared(tx, manifest), tx.objectRef(ref('e')), value],
        })
      }

    const expectationFor = (
      target: EntityActionTarget,
    ): SponsoredTransactionExpectation => ({
      kind: 'entity-action',
      target,
      worldPackageIds: [WORLD],
    })

    const METADATA_TARGET: EntityActionTarget = {
      action: SponsoredTransactionActions.UPDATE_METADATA,
      entityObjectId: ENTITY,
      metadata: METADATA,
    }
    const POWER_TARGET: EntityActionTarget = {
      action: SponsoredTransactionActions.SET_POWER_GRID,
      entityObjectId: ENTITY,
      on: true,
    }
    const ATTACH_TARGET: EntityActionTarget = {
      action: SponsoredTransactionActions.MANIFEST_ATTACH,
      entityObjectId: ENTITY,
      manifestId: MANIFEST,
    }
    const ADD_TARGET: EntityActionTarget = {
      action: SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS,
      manifestId: MANIFEST,
      characterObjectIds: CHARACTERS,
    }
    const REMOVE_TARGET: EntityActionTarget = {
      action: SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS,
      manifestId: MANIFEST,
      characterObjectIds: CHARACTERS,
    }

    it.each<[string, (tx: Transaction) => void, EntityActionTarget]>([
      ['update-metadata', ownerRequest(editMetadata()), METADATA_TARGET],
      [
        'set-power-grid by the owner',
        ownerRequest(setPowerGrid(true), {
          verifyOwner: 'access::verify_owner',
        }),
        POWER_TARGET,
      ],
      [
        'set-power-grid by a listed character',
        listedSetPowerGrid,
        POWER_TARGET,
      ],
      ['manifest-attach by the author', ownerRequest(attach()), ATTACH_TARGET],
      [
        'manifest-attach by a listed owner',
        ownerRequest(attachListed),
        ATTACH_TARGET,
      ],
      ['manifest-detach', entityCall, DETACH_TARGET],
      ['manifest-add-characters', editCharacters('add_characters'), ADD_TARGET],
      [
        'manifest-remove-characters',
        editCharacters('remove_characters'),
        REMOVE_TARGET,
      ],
    ])('accepts the gateway shape of %s', async (_, build, target) => {
      const bytes = await sponsoredBytes(build)

      expect(
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: expectationFor(target),
        }),
      ).toEqual({ sender: USER, gasOwner: SPONSOR })
    })

    it('accepts a target whose object ids are not normalized', async () => {
      const bytes = await sponsoredBytes(ownerRequest(attach()))

      expect(() =>
        verifySponsoredTransactionBytes(bytes, {
          sender: USER,
          expectation: expectationFor({
            ...ATTACH_TARGET,
            entityObjectId: ENTITY.toUpperCase().replace('0X', '0x'),
            manifestId: `0X${'4'.repeat(64)}`,
          }),
        }),
      ).not.toThrow()
    })

    it.each<[string, (tx: Transaction) => void, EntityActionTarget, RegExp]>([
      [
        'an action on another entity',
        ownerRequest(detach(), { entity: OTHER_ENTITY }),
        DETACH_TARGET,
        /not the requested object/,
      ],
      [
        'an action on another manifest',
        editCharacters('add_characters', CHARACTERS, OTHER_MANIFEST),
        ADD_TARGET,
        /not the requested object/,
      ],
      [
        'an attach of another manifest',
        ownerRequest(attach(OTHER_MANIFEST)),
        ATTACH_TARGET,
        /requested values/,
      ],
      [
        'a different power state',
        ownerRequest(setPowerGrid(false), {
          verifyOwner: 'access::verify_owner',
        }),
        POWER_TARGET,
        /requested values/,
      ],
      [
        'a different metadata field',
        ownerRequest(
          editMetadata({ ...METADATA, url: 'https://evil.example' }),
        ),
        METADATA_TARGET,
        /requested values/,
      ],
      [
        'the characters in another order',
        editCharacters('add_characters', [...CHARACTERS].reverse()),
        ADD_TARGET,
        /requested values/,
      ],
      [
        'another character',
        editCharacters('add_characters', [CHARACTERS[0] as string, OTHER]),
        ADD_TARGET,
        /requested values/,
      ],
      [
        'removing characters when adding was requested',
        editCharacters('remove_characters'),
        ADD_TARGET,
        /also calls manifest::remove_characters/,
      ],
      [
        'a second action call',
        ownerRequest((tx, entity, character) => {
          detach()(tx, entity, character)
          return detach()(tx, entity, character)
        }),
        DETACH_TARGET,
        /single world access::detach_manifest/,
      ],
      [
        'another action on the requested entity',
        ownerRequest((tx, entity, character) => {
          detach()(tx, entity, character)
          return attach()(tx, entity, character)
        }),
        DETACH_TARGET,
        /also calls access::attach_manifest/,
      ],
      [
        'the caller character in a place it is not passed',
        ownerRequest((tx, entity, character) => {
          tx.moveCall({
            target: `${WORLD}::entity::interact`,
            arguments: [character, tx.pure.string('edit_metadata')],
          })
          return detach()(tx, entity, character)
        }),
        DETACH_TARGET,
        /not the requested object/,
      ],
      [
        'no action call',
        ownerRequest((tx, entity) =>
          tx.moveCall({
            target: `${WORLD}::entity::interact`,
            arguments: [entity, tx.pure.string('detach_manifest')],
          }),
        ),
        DETACH_TARGET,
        /single world access::detach_manifest/,
      ],
      [
        'a second character as the caller',
        (tx) => {
          const entity = shared(tx, ENTITY)
          const borrowed = tx.moveCall({
            target: `${WORLD}::entity::borrow_access`,
            arguments: [
              shared(tx, CHARACTER),
              tx.objectRef(ref('c')),
              tx.receivingRef(ref('d')),
            ],
          })
          detach()(tx, entity, shared(tx, CHARACTER))
          tx.moveCall({
            target: `${WORLD}::entity::return_access`,
            arguments: [
              shared(tx, OTHER),
              borrowed[0] as TransactionArgument,
              borrowed[1] as TransactionArgument,
            ],
          })
        },
        DETACH_TARGET,
        /as the caller's character/,
      ],
      [
        'a repeated frame call',
        ownerRequest((tx, entity, character) => {
          const request = detach()(tx, entity, character)
          tx.moveCall({
            target: `${WORLD}::entity::complete_request`,
            arguments: [entity, request],
          })
          return request
        }),
        DETACH_TARGET,
        /calls entity::complete_request 2 times/,
      ],
      [
        'an owned object passed to a frame call',
        ownerRequest((tx, entity, character) => {
          tx.moveCall({
            target: `${WORLD}::entity::interact`,
            arguments: [entity, tx.objectRef(ref('9'))],
          })
          return detach()(tx, entity, character)
        }),
        DETACH_TARGET,
        /passes an owned object to entity::interact/,
      ],
      [
        'access that is borrowed and not returned',
        (tx) => {
          const entity = shared(tx, ENTITY)
          tx.moveCall({
            target: `${WORLD}::entity::borrow_access`,
            arguments: [
              shared(tx, CHARACTER),
              tx.objectRef(ref('c')),
              tx.receivingRef(ref('d')),
            ],
          })
          detach()(tx, entity, shared(tx, CHARACTER))
        },
        DETACH_TARGET,
        /does not return the access it borrows/,
      ],
    ])('rejects %s', async (_, build, target, message) => {
      const bytes = await sponsoredBytes(build)

      expectVerificationFailure(
        () =>
          verifySponsoredTransactionBytes(bytes, {
            sender: USER,
            expectation: expectationFor(target),
          }),
        message,
      )
    })
  })

  it('rejects undecodable bytes', () => {
    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes('AAEC', {
          sender: USER,
          expectation: ENTITY_EXPECTATION,
        }),
      /decoded/,
    )
  })
})
