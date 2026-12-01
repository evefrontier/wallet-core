import { Transaction } from '@mysten/sui/transactions'
import { toBase58, toBase64 } from '@mysten/sui/utils'
import { describe, expect, it } from 'vitest'
import {
  SponsoredTransactionError,
  verifySponsoredTransactionBytes,
} from '#src/sponsored-transaction'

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
  return toBase64(await tx.build())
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
          expectation: { kind: 'entity-action' },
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
          expectation: { kind: 'entity-action' },
        }),
      /sponsor/,
    )
  })

  it('accepts an ordinary entity Move call', async () => {
    const bytes = await sponsoredBytes(entityCall)

    expect(
      verifySponsoredTransactionBytes(bytes, {
        sender: USER,
        expectation: { kind: 'entity-action' },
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
          expectation: { kind: 'entity-action' },
        }),
      /dangerous/,
    )
  })

  it('rejects undecodable bytes', () => {
    expectVerificationFailure(
      () =>
        verifySponsoredTransactionBytes('AAEC', {
          sender: USER,
          expectation: { kind: 'entity-action' },
        }),
      /decoded/,
    )
  })
})
