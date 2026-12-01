import { Transaction } from '@mysten/sui/transactions'
import { describe, expect, it, vi } from 'vitest'
import {
  buildTransactionBytes,
  TransactionSenderMismatchError,
} from '#src/crypto'

const USER = `0x${'a'.repeat(64)}`
const DAPP = `0x${'d'.repeat(64)}`

function transactionWithMockedBuild(sender?: string) {
  const tx = new Transaction()
  if (sender) tx.setSender(sender)
  const bytes = new Uint8Array([1, 2, 3])
  const build = vi.spyOn(tx, 'build').mockResolvedValue(bytes)
  return { tx, build, bytes }
}

describe('buildTransactionBytes', () => {
  it('should set the sender and build transaction bytes', async () => {
    const { tx, build, bytes } = transactionWithMockedBuild()
    const client = { core: {} }

    await expect(
      buildTransactionBytes(tx, USER, client as never),
    ).resolves.toBe(bytes)

    expect(tx.getData().sender).toBe(USER)
    expect(build).toHaveBeenCalledWith({ client })
  })

  it('should replace a dApp-chosen sender by default', async () => {
    const { tx } = transactionWithMockedBuild(DAPP)

    await buildTransactionBytes(tx, USER, { core: {} } as never)

    expect(tx.getData().sender).toBe(USER)
  })

  it('should set the sender when unset with setSenderIfNotSet', async () => {
    const { tx } = transactionWithMockedBuild()

    await buildTransactionBytes(tx, USER, { core: {} } as never, {
      setSenderIfNotSet: true,
    })

    expect(tx.getData().sender).toBe(USER)
  })

  it('should accept a matching sender in a different address form', async () => {
    const { tx } = transactionWithMockedBuild(
      USER.toUpperCase().replace('0X', '0x'),
    )

    await expect(
      buildTransactionBytes(tx, USER, { core: {} } as never, {
        setSenderIfNotSet: true,
      }),
    ).resolves.toBeInstanceOf(Uint8Array)
  })

  it('should refuse a dApp-chosen sender with setSenderIfNotSet', async () => {
    const { tx, build } = transactionWithMockedBuild(DAPP)

    await expect(
      buildTransactionBytes(tx, USER, { core: {} } as never, {
        setSenderIfNotSet: true,
      }),
    ).rejects.toBeInstanceOf(TransactionSenderMismatchError)
    expect(build).not.toHaveBeenCalled()
  })
})
