import { Transaction } from '@mysten/sui/transactions'
import { toBase58 } from '@mysten/sui/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AliasEnforcementStatus } from '#src/address-alias'
import {
  AliasEnforcementError,
  addressAliasRestrictedMoveCalls,
  createAliasEnforcedSigner,
  createOnChainStatusResolver,
} from '#src/address-alias'
import { aliasesObject } from './object-mocks'

const OWNER = `0x${'a'.repeat(64)}`
const SATISFIED: AliasEnforcementStatus = { satisfied: true }
const UNSATISFIED: AliasEnforcementStatus = {
  satisfied: false,
  reason: 'no-aliases',
}

const BYTES = new Uint8Array([1, 2, 3])

function innerSigner() {
  return {
    sign: vi.fn().mockResolvedValue(new Uint8Array([9])),
    signWithIntent: vi.fn().mockResolvedValue({ signature: 'wi', bytes: 'b' }),
    signTransaction: vi.fn().mockResolvedValue({ signature: 'tx', bytes: 'b' }),
    signPersonalMessage: vi
      .fn()
      .mockResolvedValue({ signature: 'pm', bytes: 'b' }),
    toSuiAddress: vi.fn().mockReturnValue(OWNER),
    getPublicKey: vi.fn().mockReturnValue({ pk: true }),
    getKeyScheme: vi.fn().mockReturnValue('ED25519'),
  }
}

/** Spies `Transaction.from` so decoding yields a single command with the given module. */
function stubDecodedModule(module: string) {
  stubDecodedModules(module)
}

/**
 * Spies `Transaction.from` so decoding yields one MoveCall command per module,
 * sent and paid for by OWNER. `address_alias` calls use the `add` function.
 */
function stubDecodedModules(...modules: string[]) {
  stubDecodedTransaction({
    commands: modules.map((module) => ({
      MoveCall: {
        package: '0x2',
        module,
        function: module === 'address_alias' ? 'add' : 'transfer',
      },
    })),
  })
}

function stubDecodedTransaction(overrides: Record<string, unknown>) {
  vi.spyOn(Transaction, 'from').mockReturnValue({
    getData: () => ({
      sender: OWNER,
      gasData: { owner: null },
      commands: [],
      ...overrides,
    }),
  } as never)
}

const OTHER = `0x${'b'.repeat(64)}`

function aliasCall(fn: string) {
  return { MoveCall: { package: '0x2', module: 'address_alias', function: fn } }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createAliasEnforcedSigner - signTransaction', () => {
  it('throws AliasEnforcementError when unsatisfied and not an alias-setup tx', async () => {
    stubDecodedModule('coin')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })

    await expect(signer.signTransaction(BYTES)).rejects.toBeInstanceOf(
      AliasEnforcementError,
    )
    expect(inner.signTransaction).not.toHaveBeenCalled()
  })

  it('bypasses enforcement for an alias-setup tx even when unsatisfied', async () => {
    stubDecodedModule('address_alias')
    const inner = innerSigner()
    const resolveStatus = vi.fn().mockResolvedValue(UNSATISFIED)
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus,
    })

    await expect(signer.signTransaction(BYTES)).resolves.toEqual({
      signature: 'tx',
      bytes: 'b',
    })
    expect(resolveStatus).not.toHaveBeenCalled()
    expect(inner.signTransaction).toHaveBeenCalledWith(BYTES)
  })

  it('delegates when satisfied', async () => {
    stubDecodedModule('coin')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(SATISFIED),
    })

    await expect(signer.signTransaction(BYTES)).resolves.toEqual({
      signature: 'tx',
      bytes: 'b',
    })
    expect(inner.signTransaction).toHaveBeenCalledWith(BYTES)
  })

  it('enforces even an alias-setup tx when the bypass is disabled', async () => {
    stubDecodedModule('address_alias')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
      allowAliasSetupBypass: false,
    })

    await expect(signer.signTransaction(BYTES)).rejects.toBeInstanceOf(
      AliasEnforcementError,
    )
    expect(inner.signTransaction).not.toHaveBeenCalled()
  })

  it('does not bypass when an alias call is bundled with a non-alias command', async () => {
    // A PTB mixing an address-alias call with an asset-moving command must not
    // slip past enforcement — every command has to be an alias call to qualify.
    stubDecodedModules('address_alias', 'coin')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })

    await expect(signer.signTransaction(BYTES)).rejects.toBeInstanceOf(
      AliasEnforcementError,
    )
    expect(inner.signTransaction).not.toHaveBeenCalled()
  })
})

describe('createAliasEnforcedSigner - alias-setup exemption scope', () => {
  async function expectEnforced() {
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })
    await expect(signer.signTransaction(BYTES)).rejects.toBeInstanceOf(
      AliasEnforcementError,
    )
    expect(inner.signTransaction).not.toHaveBeenCalled()
  }

  it('does not exempt address_alias functions other than enable and add', async () => {
    for (const fn of ['remove', 'made_up']) {
      stubDecodedTransaction({ commands: [aliasCall(fn)] })
      await expectEnforced()
      vi.restoreAllMocks()
    }
  })

  it('does not exempt an alias call sent by another address', async () => {
    stubDecodedTransaction({ sender: OTHER, commands: [aliasCall('add')] })
    await expectEnforced()
  })

  it('exempts a sponsored alias call whose gas another address pays', async () => {
    stubDecodedTransaction({
      gasData: { owner: OTHER },
      commands: [aliasCall('enable')],
    })
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })
    await expect(signer.signTransaction(BYTES)).resolves.toBeDefined()
    expect(inner.signTransaction).toHaveBeenCalledOnce()
  })

  it('exempts real gateway-style sponsored alias add bytes', async () => {
    const tx = new Transaction()
    tx.setSender(OWNER)
    tx.setGasOwner(OTHER)
    tx.setGasPrice(1_000)
    tx.setGasBudget(1_000_000)
    const ref = (fill: string) => ({
      objectId: `0x${fill.repeat(64)}`,
      version: '1',
      digest: toBase58(new Uint8Array(32).fill(1)),
    })
    tx.setGasPayment([ref('5')])
    tx.moveCall({
      target: '0x2::address_alias::add',
      arguments: [
        tx.objectRef(ref('d')),
        tx.pure.address(`0x${'c'.repeat(64)}`),
      ],
    })
    const bytes = await tx.build({
      restrictedMoveCalls: addressAliasRestrictedMoveCalls(),
    })

    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })
    await expect(signer.signTransaction(bytes)).resolves.toBeDefined()
    expect(inner.signTransaction).toHaveBeenCalledWith(bytes)
  })

  it('exempts enable sent and paid for by the owner', async () => {
    stubDecodedTransaction({
      gasData: { owner: OWNER },
      commands: [aliasCall('enable')],
    })
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })
    await expect(signer.signTransaction(BYTES)).resolves.toBeDefined()
  })
})

describe('createAliasEnforcedSigner - raw sign and intent checks', () => {
  it('enforces raw sign(), even for alias-setup bytes', async () => {
    stubDecodedModule('address_alias')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })

    await expect(signer.sign(BYTES)).rejects.toBeInstanceOf(
      AliasEnforcementError,
    )
    expect(inner.sign).not.toHaveBeenCalled()
  })

  it('delegates raw sign() when satisfied', async () => {
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(SATISFIED),
    })

    await expect(signer.sign(BYTES)).resolves.toEqual(new Uint8Array([9]))
  })

  it('refuses a non-string intent', async () => {
    stubDecodedModule('coin')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(SATISFIED),
    })

    await expect(
      signer.signWithIntent(BYTES, ['TransactionData'] as never),
    ).rejects.toBeInstanceOf(TypeError)
    expect(inner.signWithIntent).not.toHaveBeenCalled()
  })

  it('enforces intents other than PersonalMessage and TransactionData', async () => {
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })

    await expect(
      signer.signWithIntent(BYTES, 'TransactionEffects'),
    ).rejects.toBeInstanceOf(AliasEnforcementError)
  })
})

describe('createAliasEnforcedSigner - signPersonalMessage', () => {
  it('is not enforced, even when unsatisfied', async () => {
    const inner = innerSigner()
    const resolveStatus = vi.fn().mockResolvedValue(UNSATISFIED)
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus,
    })

    await expect(signer.signPersonalMessage(BYTES)).resolves.toEqual({
      signature: 'pm',
      bytes: 'b',
    })
    expect(resolveStatus).not.toHaveBeenCalled()
    expect(inner.signPersonalMessage).toHaveBeenCalledWith(BYTES)
  })

  it('delegates when satisfied', async () => {
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(SATISFIED),
    })

    await expect(signer.signPersonalMessage(BYTES)).resolves.toEqual({
      signature: 'pm',
      bytes: 'b',
    })
    expect(inner.signPersonalMessage).toHaveBeenCalledWith(BYTES)
  })
})

describe('createAliasEnforcedSigner - signWithIntent', () => {
  it('never enforces PersonalMessage intent, regardless of status', async () => {
    const inner = innerSigner()
    const resolveStatus = vi.fn().mockResolvedValue(UNSATISFIED)
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus,
    })

    await expect(
      signer.signWithIntent(BYTES, 'PersonalMessage'),
    ).resolves.toEqual({ signature: 'wi', bytes: 'b' })
    expect(resolveStatus).not.toHaveBeenCalled()
    expect(inner.signWithIntent).toHaveBeenCalledWith(BYTES, 'PersonalMessage')
  })

  it('bypasses TransactionData intent for an alias-setup tx', async () => {
    stubDecodedModule('address_alias')
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(UNSATISFIED),
    })

    await expect(
      signer.signWithIntent(BYTES, 'TransactionData'),
    ).resolves.toEqual({ signature: 'wi', bytes: 'b' })
    expect(inner.signWithIntent).toHaveBeenCalledWith(BYTES, 'TransactionData')
  })
})

describe('createAliasEnforcedSigner - pass-throughs', () => {
  it('delegates non-signing methods to the inner signer', async () => {
    const inner = innerSigner()
    const signer = createAliasEnforcedSigner({
      signer: inner,
      owner: OWNER,
      resolveStatus: vi.fn().mockResolvedValue(SATISFIED),
    })

    expect(signer.toSuiAddress()).toBe(OWNER)
    expect(signer.getPublicKey()).toEqual({ pk: true })
    expect(signer.getKeyScheme()).toBe('ED25519')
    await expect(signer.sign(BYTES)).resolves.toEqual(new Uint8Array([9]))
    expect(inner.sign).toHaveBeenCalledWith(BYTES)
  })
})

describe('createOnChainStatusResolver', () => {
  it('reads on-chain state each call', async () => {
    const getObject = vi
      .fn()
      .mockImplementation(async ({ objectId }: { objectId: string }) =>
        aliasesObject(objectId, [`0x${'c'.repeat(64)}`]),
      )
    const client = { core: { getObject } } as never
    const resolve = createOnChainStatusResolver(client, OWNER)

    await expect(resolve()).resolves.toEqual({ satisfied: true })
    expect(getObject).toHaveBeenCalledTimes(1)
    await resolve()
    expect(getObject).toHaveBeenCalledTimes(2)
  })
})
