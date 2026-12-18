import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { Transaction } from '@mysten/sui/transactions'
import {
  fromBase64,
  isValidSuiAddress,
  toBase58,
  toBase64,
} from '@mysten/sui/utils'
import { validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AliasAcknowledgementRequiredError,
  AliasSponsorshipNotEligibleError,
  addressAliasesObjectId,
  addressAliasRestrictedMoveCalls,
  generateAliasKey,
  registerAcknowledgedAlias,
} from '#src/address-alias'
import type { SponsoredTransactionApiContext } from '#src/sponsored-transaction'
import { tokenWithPayload } from '../jwt/test-tokens'
import { aliasesObject, notFoundError } from './object-mocks'

const OWNER = `0x${'a'.repeat(64)}`
const OBJECT_ID = addressAliasesObjectId(OWNER)
const ALIAS = `0x${'c'.repeat(64)}`

afterEach(() => {
  vi.restoreAllMocks()
})

describe('generateAliasKey', () => {
  it('returns a valid mnemonic, private key, and address that all agree', () => {
    const key = generateAliasKey()

    expect(validateMnemonic(key.mnemonic, wordlist)).toBe(true)
    expect(key.mnemonic.trim().split(/\s+/)).toHaveLength(24)
    expect(key.privateKey.startsWith('suiprivkey1')).toBe(true)
    expect(isValidSuiAddress(key.address)).toBe(true)

    // The address must derive identically from both representations.
    expect(Ed25519Keypair.deriveKeypair(key.mnemonic).toSuiAddress()).toBe(
      key.address,
    )
    expect(Ed25519Keypair.fromSecretKey(key.privateKey).toSuiAddress()).toBe(
      key.address,
    )
  })

  it('returns a fresh key each call', () => {
    expect(generateAliasKey().address).not.toBe(generateAliasKey().address)
  })
})

describe('registerAcknowledgedAlias', () => {
  function signer() {
    return { signTransaction: vi.fn().mockResolvedValue({ signature: 'sig' }) }
  }

  function successResult(digest: string) {
    return { $kind: 'Transaction', Transaction: { digest } }
  }

  // Report object types in normalized (full 32-byte address) form, as
  // the SDK returns them — not the short `0x2::…` constant.
  const ALIASES_TYPE = `0x${'0'.repeat(63)}2::address_alias::AddressAliases`

  /** An enable result whose effects surface the minted AddressAliases object. */
  function enableResultWithEffects(digest: string, objectId: string) {
    return {
      $kind: 'Transaction',
      Transaction: {
        digest,
        effects: {
          changedObjects: [{ objectId, idOperation: 'Created' }],
        },
        objectTypes: { [objectId]: ALIASES_TYPE },
      },
    }
  }

  it('throws without acknowledgement and does not touch the chain', async () => {
    const executeTransaction = vi.fn()
    const getObject = vi.fn()
    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: { executeTransaction, getObject } } as never,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: false,
      }),
    ).rejects.toBeInstanceOf(AliasAcknowledgementRequiredError)
    expect(executeTransaction).not.toHaveBeenCalled()
    expect(getObject).not.toHaveBeenCalled()
  })

  it('surfaces validation errors (duplicate alias)', async () => {
    const executeTransaction = vi.fn()
    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: { executeTransaction } } as never,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: true, objectId: OBJECT_ID, addressAliases: [ALIAS] },
      }),
    ).rejects.toThrow('already an address alias')
    expect(executeTransaction).not.toHaveBeenCalled()
  })

  it('adds only when aliases are already enabled', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    const executeTransaction = vi
      .fn()
      .mockResolvedValueOnce(successResult('add-digest'))
    const suiClient = { core: { executeTransaction } } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: true, objectId: OBJECT_ID, addressAliases: [] },
      }),
    ).resolves.toEqual({ addDigest: 'add-digest' })
    expect(executeTransaction).toHaveBeenCalledTimes(1)
  })

  it('enables, then adds without reading the object back', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    const executeTransaction = vi
      .fn()
      .mockResolvedValueOnce(
        enableResultWithEffects('enable-digest', OBJECT_ID),
      )
      .mockResolvedValueOnce(successResult('add-digest'))
    // Only the initial read runs; the object id is derived from the owner, so
    // no post-enable re-read is needed.
    const getObject = vi.fn().mockRejectedValueOnce(notFoundError())
    const waitForTransaction = vi.fn().mockResolvedValue(undefined)
    const suiClient = {
      core: { executeTransaction, getObject, waitForTransaction },
    } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
      }),
    ).resolves.toEqual({
      enableDigest: 'enable-digest',
      addDigest: 'add-digest',
    })
    expect(executeTransaction).toHaveBeenCalledTimes(2)
    expect(waitForTransaction).toHaveBeenCalledWith({ digest: 'enable-digest' })
    expect(getObject).toHaveBeenCalledTimes(1)
  })

  it('does not re-read when the enable effects omit the object id', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    // Enable result carries no effects, so the id cannot be read from it.
    const executeTransaction = vi
      .fn()
      .mockResolvedValueOnce(successResult('enable-digest'))
      .mockResolvedValueOnce(successResult('add-digest'))
    // Only the initial read (info omitted) runs: the id is derived, so the
    // missing effects do not matter.
    const getObject = vi.fn().mockRejectedValueOnce(notFoundError())
    const waitForTransaction = vi.fn().mockResolvedValue(undefined)
    const suiClient = {
      core: { executeTransaction, getObject, waitForTransaction },
    } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
      }),
    ).resolves.toEqual({
      enableDigest: 'enable-digest',
      addDigest: 'add-digest',
    })
    expect(executeTransaction).toHaveBeenCalledTimes(2)
    expect(waitForTransaction).toHaveBeenCalledWith({ digest: 'enable-digest' })
    expect(getObject).toHaveBeenCalledTimes(1)
  })

  it('recovers when a concurrent caller wins the enable race', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    // Our enable attempt is rejected (shared-object version contention from a
    // concurrent caller), then the add succeeds against the object they minted.
    const executeTransaction = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Address alias transaction failed: rejected-digest'),
      )
      .mockResolvedValueOnce(successResult('add-digest'))
    // First read (implicit): not enabled. Re-read after the failed enable:
    // the concurrent caller's object is now visible.
    const getObject = vi
      .fn()
      .mockRejectedValueOnce(notFoundError())
      .mockResolvedValueOnce(aliasesObject(OBJECT_ID, []))
    const suiClient = {
      core: { executeTransaction, getObject },
    } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
      }),
    ).resolves.toEqual({ addDigest: 'add-digest' })
    expect(executeTransaction).toHaveBeenCalledTimes(2)
    expect(getObject).toHaveBeenCalledTimes(2)
  })

  it('rejects when the concurrent caller already added the same alias', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    const executeTransaction = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Address alias transaction failed: rejected-digest'),
      )
    const getObject = vi
      .fn()
      .mockRejectedValueOnce(notFoundError())
      .mockResolvedValueOnce(aliasesObject(OBJECT_ID, [ALIAS]))
    const suiClient = {
      core: { executeTransaction, getObject },
    } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
      }),
    ).rejects.toThrow('Address is already an address alias')
    expect(executeTransaction).toHaveBeenCalledTimes(1)
    expect(getObject).toHaveBeenCalledTimes(2)
  })

  it('rejects when the concurrent caller filled the alias capacity', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    const executeTransaction = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Address alias transaction failed: rejected-digest'),
      )
    const existingAliases = Array.from(
      { length: 8 },
      (_, aliasIndex) => `0x${(aliasIndex + 1).toString(16).padStart(64, '0')}`,
    )
    const getObject = vi
      .fn()
      .mockRejectedValueOnce(notFoundError())
      .mockResolvedValueOnce(aliasesObject(OBJECT_ID, existingAliases))
    const suiClient = {
      core: { executeTransaction, getObject },
    } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
      }),
    ).rejects.toThrow('Maximum of 8 address aliases reached')
    expect(executeTransaction).toHaveBeenCalledTimes(1)
    expect(getObject).toHaveBeenCalledTimes(2)
  })

  it('rethrows the enable failure when the re-read still shows disabled', async () => {
    vi.spyOn(Transaction.prototype, 'build').mockResolvedValue(
      new Uint8Array([1]),
    )
    const enableError = new Error('Address alias transaction failed: boom')
    const executeTransaction = vi.fn().mockRejectedValueOnce(enableError)
    const getObject = vi.fn().mockRejectedValue(notFoundError())
    const suiClient = {
      core: { executeTransaction, getObject },
    } as never

    await expect(
      registerAcknowledgedAlias({
        suiClient,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
      }),
    ).rejects.toBe(enableError)
    expect(executeTransaction).toHaveBeenCalledTimes(1)
  })
})

describe('registerAcknowledgedAlias with a sponsor', () => {
  const SPONSOR = `0x${'5'.repeat(64)}`
  const OTHER = `0x${'e'.repeat(64)}`
  const GATEWAY = 'https://gateway.example'
  const ENABLE_URL = `${GATEWAY}/v2/transactions/sponsored/address-aliases/enable`
  const ADD_URL = `${GATEWAY}/v2/transactions/sponsored/address-aliases/add`
  const EXECUTE_URL = `${GATEWAY}/transactions/sponsored/execute`

  function signer() {
    return { signTransaction: vi.fn().mockResolvedValue({ signature: 'sig' }) }
  }

  function ref(fill: string) {
    return {
      objectId: `0x${fill.repeat(64)}`,
      version: '1',
      digest: toBase58(new Uint8Array(32).fill(1)),
    }
  }

  /** Gateway-built bytes for one alias call, sent by OWNER and paid by SPONSOR. */
  async function sponsoredBytes(
    action: 'enable' | 'add',
    alias = ALIAS,
  ): Promise<string> {
    const tx = new Transaction()
    tx.setSender(OWNER)
    tx.setGasOwner(SPONSOR)
    tx.setGasPrice(1_000)
    tx.setGasBudget(1_000_000)
    tx.setGasPayment([ref('b')])
    tx.moveCall(
      action === 'enable'
        ? {
            target: '0x2::address_alias::enable',
            arguments: [tx.objectRef(ref('d'))],
          }
        : {
            target: '0x2::address_alias::add',
            arguments: [tx.objectRef(ref('d')), tx.pure.address(alias)],
          },
    )
    return toBase64(
      await tx.build({
        restrictedMoveCalls: addressAliasRestrictedMoveCalls(),
      }),
    )
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: '',
      json: () => Promise.resolve(body),
    } as unknown as Response
  }

  const prepared = (bcsDataB64Bytes: string, preparationId: string) =>
    jsonResponse({ bcsDataB64Bytes, preparationId })
  const executed = (digest: string) =>
    jsonResponse({ executionStatus: 'success', digest })
  const alreadyEnabled = () =>
    jsonResponse({ status: 409, detail: 'aliasing already enabled' }, 409)

  /** A gateway answering each request with the next response, in order. */
  function gateway(...responses: Response[]): {
    sponsor: SponsoredTransactionApiContext
    fetchMock: ReturnType<typeof vi.fn>
  } {
    const fetchMock = vi.fn()
    for (const response of responses) {
      fetchMock.mockResolvedValueOnce(response)
    }
    return {
      sponsor: {
        getApiGatewayUrl: (path) => `${GATEWAY}/${path}`,
        getApiGatewayToken: () => tokenWithPayload({ tenant: 'stillness' }),
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      },
      fetchMock,
    }
  }

  const urls = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(([url]) => url)

  it('enables and adds through the gateway when the account has no alias', async () => {
    const enableBytes = await sponsoredBytes('enable')
    const addBytes = await sponsoredBytes('add')
    const { sponsor, fetchMock } = gateway(
      prepared(enableBytes, 'prep-enable'),
      executed('enable-digest'),
      prepared(addBytes, 'prep-add'),
      executed('add-digest'),
    )
    const executeTransaction = vi.fn()
    const waitForTransaction = vi.fn().mockResolvedValue(undefined)
    const owner = signer()

    await expect(
      registerAcknowledgedAlias({
        suiClient: {
          core: { executeTransaction, waitForTransaction },
        } as never,
        owner: OWNER,
        signer: owner,
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: false, addressAliases: [] },
        sponsor,
      }),
    ).resolves.toEqual({
      enableDigest: 'enable-digest',
      addDigest: 'add-digest',
    })

    expect(urls(fetchMock)).toEqual([
      ENABLE_URL,
      EXECUTE_URL,
      ADD_URL,
      EXECUTE_URL,
    ])
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({
      body: JSON.stringify({
        preparationId: 'prep-add',
        userSignatureB64Bytes: 'sig',
      }),
    })
    expect(owner.signTransaction).toHaveBeenNthCalledWith(
      1,
      fromBase64(enableBytes),
    )
    expect(owner.signTransaction).toHaveBeenNthCalledWith(
      2,
      fromBase64(addBytes),
    )
    expect(waitForTransaction).toHaveBeenCalledWith({ digest: 'enable-digest' })
    expect(executeTransaction).not.toHaveBeenCalled()
  })

  it('adds through the gateway when the owner is the only alias', async () => {
    const { sponsor, fetchMock } = gateway(
      prepared(await sponsoredBytes('add'), 'prep-add'),
      executed('add-digest'),
    )
    const executeTransaction = vi.fn()

    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: { executeTransaction } } as never,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: true, objectId: OBJECT_ID, addressAliases: [OWNER] },
        sponsor,
      }),
    ).resolves.toEqual({ addDigest: 'add-digest' })
    expect(urls(fetchMock)).toEqual([ADD_URL, EXECUTE_URL])
    expect(executeTransaction).not.toHaveBeenCalled()
  })

  it('refuses to sponsor an alias when the account already has one', async () => {
    const { sponsor, fetchMock } = gateway()
    const owner = signer()

    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: {} } as never,
        owner: OWNER,
        signer: owner,
        aliasAddress: ALIAS,
        acknowledged: true,
        info: {
          enabled: true,
          objectId: OBJECT_ID,
          addressAliases: [OWNER, OTHER],
        },
        sponsor,
      }),
    ).rejects.toBeInstanceOf(AliasSponsorshipNotEligibleError)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(owner.signTransaction).not.toHaveBeenCalled()
  })

  it('adds after the gateway reports aliasing is already enabled', async () => {
    const { sponsor, fetchMock } = gateway(
      alreadyEnabled(),
      prepared(await sponsoredBytes('add'), 'prep-add'),
      executed('add-digest'),
    )
    const getObject = vi
      .fn()
      .mockResolvedValueOnce(aliasesObject(OBJECT_ID, [OWNER]))

    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: { getObject } } as never,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: false, addressAliases: [] },
        sponsor,
      }),
    ).resolves.toEqual({ addDigest: 'add-digest' })
    expect(urls(fetchMock)).toEqual([ENABLE_URL, ADD_URL, EXECUTE_URL])
  })

  it('refuses to sponsor when the re-read after enable shows an alias was added', async () => {
    const { sponsor, fetchMock } = gateway(alreadyEnabled())
    const getObject = vi
      .fn()
      .mockResolvedValueOnce(aliasesObject(OBJECT_ID, [OWNER, OTHER]))

    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: { getObject } } as never,
        owner: OWNER,
        signer: signer(),
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: false, addressAliases: [] },
        sponsor,
      }),
    ).rejects.toBeInstanceOf(AliasSponsorshipNotEligibleError)
    expect(urls(fetchMock)).toEqual([ENABLE_URL])
  })

  it('does not sign gateway bytes that add a different address', async () => {
    const { sponsor } = gateway(
      prepared(await sponsoredBytes('add', OTHER), 'prep-add'),
    )
    const owner = signer()

    await expect(
      registerAcknowledgedAlias({
        suiClient: { core: {} } as never,
        owner: OWNER,
        signer: owner,
        aliasAddress: ALIAS,
        acknowledged: true,
        info: { enabled: true, objectId: OBJECT_ID, addressAliases: [OWNER] },
        sponsor,
      }),
    ).rejects.toMatchObject({ code: 'verification_failed' })
    expect(owner.signTransaction).not.toHaveBeenCalled()
  })
})
