import { Transaction, type TransactionArgument } from '@mysten/sui/transactions'
import { toBase58, toBase64 } from '@mysten/sui/utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  executeSponsoredTransaction,
  fetchUnsignedAddressAliasTransaction,
  fetchUnsignedSponsoredTransaction,
  SponsoredTransactionActions,
  type SponsoredTransactionApiContext,
  SponsoredTransactionError,
  type SponsoredTransactionInput,
} from '#src/sponsored-transaction'
import {
  clearWorldPackageVersionCache,
  deriveEntityObjectId,
  type EntityDerivation,
  getTenantEntityDerivation,
  getTenantWorldPackageIds,
  TenantId,
} from '#src/tenant'
import { uncacheLiveWorld } from '#tests/test-utils/mvr-cache'
import { tokenWithPayload } from '../jwt/test-tokens'

const INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.UPDATE_METADATA,
  entityId: '42',
  metadata: { name: 'My SSU', description: 'desc', url: 'https://x.example' },
}

const POWER_INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.SET_POWER_GRID,
  entityId: '18446744073709551615',
  on: true,
}

const MANIFEST_ID = `0x${'5a'.repeat(32)}`

const MANIFEST_ADD_INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS,
  manifestId: MANIFEST_ID,
  characterIds: [3000010, 3000011],
}

const MANIFEST_REMOVE_INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS,
  manifestId: MANIFEST_ID,
  characterIds: [3000010, 3000011],
}

const MANIFEST_CREATE_INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.MANIFEST_CREATE,
  name: 'Corp members',
}

const MANIFEST_ATTACH_INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.MANIFEST_ATTACH,
  entityId: '42',
  manifestId: MANIFEST_ID,
}

const MANIFEST_DETACH_INPUT: SponsoredTransactionInput = {
  txAction: SponsoredTransactionActions.MANIFEST_DETACH,
  entityId: '42',
}

/** Gateway token whose `tenant` claim drives the `X-Tenant` header. */
const TOKEN = tokenWithPayload({ tenant: 'stillness' })

function jsonResponse(
  body: unknown,
  init: { status?: number; statusText?: string } = {},
): Response {
  const status = init.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? '',
    json:
      body === undefined
        ? () => Promise.reject(new Error('not json'))
        : () => Promise.resolve(body),
  } as unknown as Response
}

function contextWithResponse(
  response: Response,
  token: string = TOKEN,
): {
  context: SponsoredTransactionApiContext
  fetchMock: ReturnType<typeof vi.fn>
} {
  const fetchMock = vi.fn().mockResolvedValue(response)
  return {
    context: {
      getApiGatewayUrl: (path: string) => `https://gateway.example/${path}`,
      getApiGatewayToken: () => token,
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    },
    fetchMock,
  }
}

describe('fetchUnsignedSponsoredTransaction', () => {
  it('should POST the update-metadata action with tenant and bearer headers', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    const result = await fetchUnsignedSponsoredTransaction(INPUT, context)

    expect(result).toEqual({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/v3/transactions/sponsored/assemblies/update-metadata',
      {
        method: 'POST',
        body: JSON.stringify({
          entityId: '42',
          name: 'My SSU',
          description: 'desc',
          url: 'https://x.example',
        }),
        headers: {
          Accept: 'application/json, application/problem+json',
          'X-Tenant': 'stillness',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOKEN}`,
        },
      },
    )
  })

  it('should POST the set-power-grid action with the on flag', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedSponsoredTransaction(POWER_INPUT, context)

    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/v2/transactions/sponsored/set-power-grid',
      expect.objectContaining({
        body: JSON.stringify({ entityId: '18446744073709551615', on: true }),
      }),
    )
  })

  it('should POST the manifest-add-characters action with manifestId and characterIds', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedSponsoredTransaction(MANIFEST_ADD_INPUT, context)

    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/v2/transactions/sponsored/manifests/add-characters',
      expect.objectContaining({
        body: JSON.stringify({
          manifestId: MANIFEST_ID,
          characterIds: [3000010, 3000011],
        }),
      }),
    )
  })

  it('should POST the manifest-remove-characters action with manifestId and characterIds', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedSponsoredTransaction(MANIFEST_REMOVE_INPUT, context)

    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/v2/transactions/sponsored/manifests/remove-characters',
      expect.objectContaining({
        body: JSON.stringify({
          manifestId: MANIFEST_ID,
          characterIds: [3000010, 3000011],
        }),
      }),
    )
  })

  it.each([
    [
      'manifest-create',
      MANIFEST_CREATE_INPUT,
      'manifests/create',
      { name: 'Corp members' },
    ],
    [
      'manifest-attach',
      MANIFEST_ATTACH_INPUT,
      'manifests/attach',
      { entityId: '42', manifestId: MANIFEST_ID },
    ],
    [
      'manifest-detach',
      MANIFEST_DETACH_INPUT,
      'manifests/detach',
      { entityId: '42' },
    ],
  ])('should POST the %s action', async (_, input, path, body) => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedSponsoredTransaction(input, context)

    expect(fetchMock).toHaveBeenCalledWith(
      `https://gateway.example/v2/transactions/sponsored/${path}`,
      expect.objectContaining({ body: JSON.stringify(body) }),
    )
  })

  it('should accept a manifest name of exactly 64 UTF-8 bytes', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )
    const name = 'é'.repeat(32)

    await fetchUnsignedSponsoredTransaction(
      { ...MANIFEST_CREATE_INPUT, name },
      context,
    )

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: JSON.stringify({ name }) }),
    )
  })

  it.each([
    ['manifest-attach', MANIFEST_ATTACH_INPUT],
    ['manifest-add-characters', MANIFEST_ADD_INPUT],
  ])('should send a normalized manifestId for %s', async (_, input) => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedSponsoredTransaction(
      { ...input, manifestId: `0X${'5A'.repeat(32)}` } as never,
      context,
    )

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1].body)
    expect(body.manifestId).toBe(MANIFEST_ID)
  })

  it.each([
    ['an empty manifest name', { ...MANIFEST_CREATE_INPUT, name: '' }],
    ['a non-string manifest name', { ...MANIFEST_CREATE_INPUT, name: 7 }],
    [
      'a whitespace-only manifest name',
      { ...MANIFEST_CREATE_INPUT, name: ' \t\n' },
    ],
    [
      'a manifest name with a lone surrogate',
      { ...MANIFEST_CREATE_INPUT, name: 'a\ud800b' },
    ],
    [
      'a manifest name of 65 UTF-8 bytes in fewer characters',
      { ...MANIFEST_CREATE_INPUT, name: `${'é'.repeat(32)}a` },
    ],
    ['an attach without entityId', { ...MANIFEST_ATTACH_INPUT, entityId: '' }],
    [
      'an attach with an invalid manifestId',
      { ...MANIFEST_ATTACH_INPUT, manifestId: '0x2a' },
    ],
    [
      'an attach with a non-string manifestId',
      { ...MANIFEST_ATTACH_INPUT, manifestId: 42 },
    ],
    [
      'a detach with an entityId past u64',
      { ...MANIFEST_DETACH_INPUT, entityId: '18446744073709551616' },
    ],
    ['an invalid manifestId', { ...MANIFEST_ADD_INPUT, manifestId: '0x2a' }],
    [
      'an empty characterIds array',
      { ...MANIFEST_ADD_INPUT, characterIds: [] },
    ],
    [
      'a zero character id',
      { ...MANIFEST_ADD_INPUT, characterIds: [3000010, 0] },
    ],
    ['a negative character id', { ...MANIFEST_ADD_INPUT, characterIds: [-1] }],
    [
      'a non-integer character id',
      { ...MANIFEST_ADD_INPUT, characterIds: [3.5] },
    ],
    [
      'a character id past u32',
      { ...MANIFEST_ADD_INPUT, characterIds: [2 ** 32] },
    ],
    ['a non-array characterIds', { ...MANIFEST_ADD_INPUT, characterIds: 1 }],
  ])(
    'should throw invalid_input without calling fetch on %s',
    async (_, input) => {
      const { context, fetchMock } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(input as never, context),
      ).rejects.toMatchObject({ code: 'invalid_input' })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('should send empty metadata strings so a field can be cleared', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedSponsoredTransaction(
      { ...INPUT, metadata: { name: 'My SSU', description: '', url: '' } },
      context,
    )

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({
          entityId: '42',
          name: 'My SSU',
          description: '',
          url: '',
        }),
      }),
    )
  })

  it.each([
    ['a negative id', '-1'],
    ['a hex id', '0x2a'],
    ['an id past u64', '18446744073709551616'],
    ['an empty id', ''],
    ['a number', 42],
  ])(
    'should throw invalid_input without calling fetch on %s',
    async (_, entityId) => {
      const { context, fetchMock } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(
          // Bypass the type to exercise the runtime guard for JS callers.
          { ...INPUT, entityId: entityId as never },
          context,
        ),
      ).rejects.toMatchObject({ code: 'invalid_input' })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['missing metadata', { ...INPUT, metadata: undefined }],
    [
      'a missing metadata field',
      { ...INPUT, metadata: { name: 'My SSU', description: 'desc' } },
    ],
    ['a missing on flag', { ...POWER_INPUT, on: undefined }],
    ['a non-boolean on flag', { ...POWER_INPUT, on: 'true' }],
  ])(
    'should throw invalid_input without calling fetch on %s',
    async (_, input) => {
      const { context, fetchMock } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(input as never, context),
      ).rejects.toMatchObject({ code: 'invalid_input' })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('should throw invalid_input without calling fetch on an unknown action', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await expect(
      fetchUnsignedSponsoredTransaction(
        { ...INPUT, txAction: 'x y' as never },
        context,
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('should throw invalid_input without calling fetch when the token has no tenant claim', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      tokenWithPayload({ sub: 'user-1' }),
    )

    await expect(
      fetchUnsignedSponsoredTransaction(INPUT, context),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('should throw fetch_failed with status and body on non-OK responses', async () => {
    const { context } = contextWithResponse(
      jsonResponse(
        { detail: 'not allowed' },
        { status: 403, statusText: 'Forbidden' },
      ),
    )

    const error = await fetchUnsignedSponsoredTransaction(INPUT, context).catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(SponsoredTransactionError)
    expect(error).toMatchObject({
      code: 'fetch_failed',
      httpStatus: 403,
      raw: { detail: 'not allowed' },
    })
  })

  it('should preserve raw: null when an error body is not JSON', async () => {
    const { context } = contextWithResponse(
      jsonResponse(undefined, { status: 502, statusText: 'Bad Gateway' }),
    )

    await expect(
      fetchUnsignedSponsoredTransaction(INPUT, context),
    ).rejects.toMatchObject({ code: 'fetch_failed', raw: null })
  })

  it('should throw invalid_shape when the OK response is missing fields', async () => {
    const { context } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC' }),
    )

    await expect(
      fetchUnsignedSponsoredTransaction(INPUT, context),
    ).rejects.toMatchObject({ code: 'invalid_shape' })
  })

  it('should propagate network-level fetch rejections unwrapped', async () => {
    const failure = new TypeError('fetch failed')
    const { context } = contextWithResponse(jsonResponse({}))
    ;(context.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(failure)

    await expect(
      fetchUnsignedSponsoredTransaction(INPUT, context),
    ).rejects.toBe(failure)
  })
})

describe('fetchUnsignedAddressAliasTransaction', () => {
  const ALIAS_ADDRESS = `0x${'ab'.repeat(32)}`

  it('should POST an empty body for enable with tenant and bearer headers', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    const result = await fetchUnsignedAddressAliasTransaction(
      { action: 'enable' },
      context,
    )

    expect(result).toEqual({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/v2/transactions/sponsored/address-aliases/enable',
      {
        method: 'POST',
        body: '{}',
        headers: {
          Accept: 'application/json, application/problem+json',
          'X-Tenant': 'stillness',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOKEN}`,
        },
      },
    )
  })

  it('should POST the personal access key address for add', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-2' }),
    )

    const result = await fetchUnsignedAddressAliasTransaction(
      { action: 'add', personalAccessKeyAddress: ALIAS_ADDRESS },
      context,
    )

    expect(result).toEqual({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-2' })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/v2/transactions/sponsored/address-aliases/add',
      expect.objectContaining({
        body: JSON.stringify({ personalAccessKeyAddress: ALIAS_ADDRESS }),
      }),
    )
  })

  it('should not send the address for enable', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await fetchUnsignedAddressAliasTransaction(
      // @ts-expect-error the address is only allowed for add
      { action: 'enable', personalAccessKeyAddress: ALIAS_ADDRESS },
      context,
    )

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: '{}' }),
    )
  })

  it.each([
    undefined,
    '',
    ' ',
    'hello',
    '0x2',
    `0x${'ab'.repeat(31)}`,
    ` ${ALIAS_ADDRESS}`,
    `${ALIAS_ADDRESS} `,
  ])(
    'should throw invalid_input without calling fetch for add with address %j',
    async (address) => {
      const { context, fetchMock } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedAddressAliasTransaction(
          { action: 'add', personalAccessKeyAddress: address as string },
          context,
        ),
      ).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'personal access key address must be a valid Sui address',
      })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('should throw invalid_input without calling fetch on an unknown action', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await expect(
      // Bypass the type to exercise the runtime guard for JS callers.
      fetchUnsignedAddressAliasTransaction(
        { action: 'remove' } as never,
        context,
      ),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Unknown address alias action: remove',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('should throw invalid_input without calling fetch when the token is not a JWT', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      'not-a-jwt',
    )

    await expect(
      fetchUnsignedAddressAliasTransaction({ action: 'enable' }, context),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'API gateway token is not a decodable JWT',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('should throw fetch_failed with the problem body on non-OK responses', async () => {
    const problem = { detail: 'address aliasing is already enabled' }
    const { context } = contextWithResponse(
      jsonResponse(problem, { status: 409, statusText: 'Conflict' }),
    )

    const error = await fetchUnsignedAddressAliasTransaction(
      { action: 'enable' },
      context,
    ).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(SponsoredTransactionError)
    expect(error).toMatchObject({
      code: 'fetch_failed',
      message: 'Failed to prepare address alias transaction: 409 Conflict',
      httpStatus: 409,
      raw: problem,
    })
  })

  it('should preserve raw: null when an error body is not JSON', async () => {
    const { context } = contextWithResponse(
      jsonResponse(undefined, { status: 502, statusText: 'Bad Gateway' }),
    )

    await expect(
      fetchUnsignedAddressAliasTransaction({ action: 'enable' }, context),
    ).rejects.toMatchObject({
      code: 'fetch_failed',
      httpStatus: 502,
      raw: null,
    })
  })

  it('should throw invalid_shape when the OK response is missing fields', async () => {
    const { context } = contextWithResponse(
      jsonResponse({ preparationId: 'prep-1' }),
    )

    await expect(
      fetchUnsignedAddressAliasTransaction({ action: 'enable' }, context),
    ).rejects.toMatchObject({
      code: 'invalid_shape',
      message:
        'Address alias API returned invalid shape: expected { bcsDataB64Bytes: string, preparationId: string }',
      httpStatus: 200,
      raw: { preparationId: 'prep-1' },
    })
  })
})

describe('executeSponsoredTransaction', () => {
  const PARAMS = { preparationId: 'prep-1', userSignatureB64Bytes: 'c2ln' }

  it('should reject a success response without a digest', async () => {
    const { context } = contextWithResponse(
      jsonResponse({ executionStatus: 'success' }),
    )

    await expect(
      executeSponsoredTransaction(
        { preparationId: 'prep-1', userSignatureB64Bytes: 'sig' },
        context,
      ),
    ).rejects.toMatchObject({ code: 'invalid_shape' })
  })

  it('should verify prepared bytes when an expected sender is set', async () => {
    const { context } = contextWithResponse(
      jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
    )

    await expect(
      fetchUnsignedSponsoredTransaction(INPUT, {
        ...context,
        expectedSender: `0x${'a'.repeat(64)}`,
      }),
    ).rejects.toMatchObject({ code: 'verification_failed' })
  })

  describe('automatic entity-action verification', () => {
    const USER = `0x${'a'.repeat(64)}`
    const WORLD = `0x${'7'.repeat(64)}`
    const TAUCETI_TOKEN = tokenWithPayload({ tenant: 'tauceti' })
    const TAUCETI_WORLD = getTenantWorldPackageIds(TenantId.TAUCETI)[0] ?? ''
    const TAUCETI_DERIVATION = getTenantEntityDerivation(
      TenantId.TAUCETI,
    ) as EntityDerivation
    const OVERRIDE: EntityDerivation = {
      objectRegistryId: `0x${'9'.repeat(64)}`,
      entityKeyType: `${WORLD}::entity_key::EntityKey`,
    }

    const ref = (fill: string) => ({
      objectId: `0x${fill.repeat(64)}`,
      version: '1',
      digest: toBase58(new Uint8Array(32).fill(1)),
    })

    const shared = (tx: Transaction, objectId: string, mutable = true) =>
      tx.sharedObjectRef({ objectId, initialSharedVersion: '1', mutable })

    async function sponsored(
      build: (tx: Transaction) => void,
    ): Promise<string> {
      const tx = new Transaction()
      tx.setSender(USER)
      tx.setGasOwner(`0x${'5'.repeat(64)}`)
      tx.setGasPrice(1_000)
      tx.setGasBudget(1_000_000)
      tx.setGasPayment([ref('b')])
      build(tx)
      return toBase64(await tx.build())
    }

    /** The gateway's owner request on `entityObjectId` (`prepareOwnerRequest`). */
    const ownerRequestBytes = (
      pkg: string,
      entityObjectId: string,
      action: (
        tx: Transaction,
        entity: ReturnType<typeof shared>,
      ) => TransactionArgument,
    ) =>
      sponsored((tx) => {
        const entity = shared(tx, entityObjectId)
        const character = shared(tx, `0x${'2'.repeat(64)}`)
        const borrowed = tx.moveCall({
          target: `${pkg}::entity::borrow_access`,
          arguments: [
            character,
            tx.objectRef(ref('c')),
            tx.receivingRef(ref('d')),
          ],
        })
        const cap = borrowed[0] as TransactionArgument
        const receipt = borrowed[1] as TransactionArgument
        const request = action(tx, entity)
        tx.moveCall({
          target: `${pkg}::entity::verify_owner`,
          arguments: [entity, request, cap],
        })
        tx.moveCall({
          target: `${pkg}::entity::complete_request`,
          arguments: [entity, request],
        })
        tx.moveCall({
          target: `${pkg}::entity::return_access`,
          arguments: [character, cap, receipt],
        })
      })

    const detachBytes = (pkg: string, entityObjectId: string) =>
      ownerRequestBytes(pkg, entityObjectId, (tx, entity) =>
        tx.moveCall({
          target: `${pkg}::access::detach_manifest`,
          arguments: [entity],
        }),
      )

    const attachBytes = (entityObjectId: string, manifestId: string) =>
      ownerRequestBytes(TAUCETI_WORLD, entityObjectId, (tx, entity) =>
        tx.moveCall({
          target: `${TAUCETI_WORLD}::access::attach_manifest`,
          arguments: [
            entity,
            shared(tx, manifestId, false),
            tx.objectRef(ref('e')),
          ],
        }),
      )

    const addCharactersBytes = (characterObjectIds: string[]) =>
      sponsored((tx) => {
        const value = tx.pure.vector('address', characterObjectIds)
        tx.moveCall({
          target: `${TAUCETI_WORLD}::manifest::add_characters`,
          arguments: [shared(tx, MANIFEST_ID), tx.objectRef(ref('e')), value],
        })
      })

    const taucetiEntity = (entityId: string) =>
      deriveEntityObjectId('tauceti', entityId, TAUCETI_DERIVATION)

    async function prepare(
      input: SponsoredTransactionInput,
      bcsDataB64Bytes: string,
      overrides: Partial<SponsoredTransactionApiContext> = {},
      token: string = TAUCETI_TOKEN,
    ) {
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
        token,
      )
      return fetchUnsignedSponsoredTransaction(input, {
        ...context,
        expectedSender: USER,
        ...overrides,
      })
    }

    it('accepts an action on the entity derived from entityId', async () => {
      const bcsDataB64Bytes = await detachBytes(
        TAUCETI_WORLD,
        taucetiEntity('42'),
      )

      await expect(
        prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('rejects an action on another entity', async () => {
      const bcsDataB64Bytes = await detachBytes(
        TAUCETI_WORLD,
        taucetiEntity('43'),
      )

      await expect(
        prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    it('accepts a manifest-attach of the requested manifest to the requested entity', async () => {
      const bcsDataB64Bytes = await attachBytes(
        taucetiEntity('42'),
        MANIFEST_ID,
      )

      await expect(
        prepare(MANIFEST_ATTACH_INPUT, bcsDataB64Bytes),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it.each([
      [
        'another manifest',
        () => attachBytes(taucetiEntity('42'), `0x${'e'.repeat(64)}`),
      ],
      ['another entity', () => attachBytes(taucetiEntity('43'), MANIFEST_ID)],
    ])('rejects a manifest-attach to %s', async (_, bytes) => {
      await expect(
        prepare(MANIFEST_ATTACH_INPUT, await bytes()),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    it('derives the characters of add-characters from characterIds, in order', async () => {
      const characters = ['3000010', '3000011'].map(taucetiEntity)
      const accepted = await addCharactersBytes(characters)
      const reordered = await addCharactersBytes([...characters].reverse())

      await expect(prepare(MANIFEST_ADD_INPUT, accepted)).resolves.toEqual({
        bcsDataB64Bytes: accepted,
        preparationId: 'prep-1',
      })
      await expect(
        prepare(MANIFEST_ADD_INPUT, reordered),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    it('prefers the context ObjectRegistry and EntityKey type over the generated ones', async () => {
      const overridden = deriveEntityObjectId('tauceti', '42', OVERRIDE)
      const bcsDataB64Bytes = await detachBytes(TAUCETI_WORLD, overridden)

      await expect(
        prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, OVERRIDE),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
      await expect(
        prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    describe('following world upgrades', () => {
      const UPGRADED = `0x${'c'.repeat(64)}`
      const OLDER = `0x${'d'.repeat(64)}`
      const STRANGER = `0x${'e'.repeat(64)}`
      const PINNED = getTenantWorldPackageIds(TenantId.TAUCETI)

      beforeEach(() => clearWorldPackageVersionCache())

      /**
       * A gRPC client for a chain where the pinned packages, UPGRADED and
       * OLDER are versions of one package, STRANGER is a package of its own,
       * and any other id is not found.
       * `offline` fails every request.
       */
      const grpc = (offline: boolean | (() => boolean) = false) => {
        const lineage = [...PINNED, UPGRADED, OLDER]
        const listPackageVersions = vi.fn(
          async ({ packageId }: { packageId?: string }) => {
            if (typeof offline === 'function' ? offline() : offline) {
              throw new Error('offline')
            }
            if (packageId === STRANGER) {
              return { response: { versions: [{ packageId: STRANGER }] } }
            }
            if (!packageId || !lineage.includes(packageId)) {
              throw new Error('NOT_FOUND')
            }
            return {
              response: {
                versions: lineage.map((id) => ({ packageId: id })),
              },
            }
          },
        )
        return {
          movePackageService: { listPackageVersions },
        } as unknown as NonNullable<
          SponsoredTransactionApiContext['suiGrpcClient']
        > & {
          movePackageService: {
            listPackageVersions: typeof listPackageVersions
          }
        }
      }

      it.each([
        ['a newer', UPGRADED],
        ['an older', OLDER],
      ])(
        'accepts calls into %s version of a pinned package',
        async (_, pkg) => {
          const bcsDataB64Bytes = await detachBytes(pkg, taucetiEntity('42'))

          await expect(
            prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
              suiGrpcClient: grpc(),
            }),
          ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
        },
      )

      it('asks the fullnode only when the bytes call an unpinned package', async () => {
        const bcsDataB64Bytes = await detachBytes(
          TAUCETI_WORLD,
          taucetiEntity('42'),
        )
        const suiGrpcClient = grpc()

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, { suiGrpcClient }),
        ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).not.toHaveBeenCalled()
      })

      it('refuses a package that is not a version of a pinned one', async () => {
        const bcsDataB64Bytes = await detachBytes(STRANGER, taucetiEntity('42'))

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
            suiGrpcClient: grpc(),
          }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
      })

      it('refuses an unpinned package when the lookup fails', async () => {
        const bcsDataB64Bytes = await detachBytes(UPGRADED, taucetiEntity('42'))

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
            suiGrpcClient: grpc(true),
          }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
      })

      it('remembers accepted and refused packages', async () => {
        const accepted = await detachBytes(UPGRADED, taucetiEntity('42'))
        const refused = await detachBytes(STRANGER, taucetiEntity('42'))
        const suiGrpcClient = grpc()

        for (const bytes of [accepted, accepted, refused, refused]) {
          await prepare(MANIFEST_DETACH_INPUT, bytes, {
            suiGrpcClient,
          }).catch(() => undefined)
        }

        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).toHaveBeenCalledTimes(2)
      })

      it('accepts a mix of pinned and upgraded calls with one lookup', async () => {
        const bcsDataB64Bytes = await ownerRequestBytes(
          TAUCETI_WORLD,
          taucetiEntity('42'),
          (tx, entity) =>
            tx.moveCall({
              target: `${UPGRADED}::access::detach_manifest`,
              arguments: [entity],
            }),
        )
        const suiGrpcClient = grpc()

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, { suiGrpcClient }),
        ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).toHaveBeenCalledOnce()
      })

      it('keeps context-supplied packages next to upgraded ones', async () => {
        const bcsDataB64Bytes = await ownerRequestBytes(
          WORLD,
          taucetiEntity('42'),
          (tx, entity) =>
            tx.moveCall({
              target: `${UPGRADED}::access::detach_manifest`,
              arguments: [entity],
            }),
        )

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
            worldPackageIds: [WORLD],
            suiGrpcClient: grpc(),
          }),
        ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
      })

      it('refuses undecodable bytes without asking the fullnode', async () => {
        const suiGrpcClient = grpc()

        await expect(
          prepare(MANIFEST_DETACH_INPUT, 'AAEC', { suiGrpcClient }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).not.toHaveBeenCalled()
      })

      it('refuses an upgraded call next to a stranger call', async () => {
        const bcsDataB64Bytes = await ownerRequestBytes(
          UPGRADED,
          taucetiEntity('42'),
          (tx, entity) =>
            tx.moveCall({
              target: `${STRANGER}::access::detach_manifest`,
              arguments: [entity],
            }),
        )

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
            suiGrpcClient: grpc(),
          }),
        ).rejects.toMatchObject({
          code: 'verification_failed',
          message: expect.stringMatching(/not a world package/),
        })
      })

      it('still refuses the entity checks on an upgraded package', async () => {
        const bcsDataB64Bytes = await detachBytes(UPGRADED, taucetiEntity('43'))

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
            suiGrpcClient: grpc(),
          }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
      })

      it('accepts a manifest creation on an upgraded package', async () => {
        const bcsDataB64Bytes = await sponsored((tx) => {
          const cap = tx.moveCall({
            target: `${UPGRADED}::manifest::new`,
            arguments: [tx.pure.string('Corp members')],
          })
          tx.transferObjects([cap], USER)
        })

        await expect(
          prepare(MANIFEST_CREATE_INPUT, bcsDataB64Bytes, {
            suiGrpcClient: grpc(),
          }),
        ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
      })

      it('does not ask the fullnode about framework calls', async () => {
        const bcsDataB64Bytes = await ownerRequestBytes(
          TAUCETI_WORLD,
          taucetiEntity('42'),
          (tx, entity) => {
            tx.moveCall({
              target: '0x2::transfer::public_share_object',
              arguments: [entity],
            })
            return tx.moveCall({
              target: `${TAUCETI_WORLD}::access::detach_manifest`,
              arguments: [entity],
            })
          },
        )
        const suiGrpcClient = grpc()

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, { suiGrpcClient }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).not.toHaveBeenCalled()
      })

      it('asks again after a failed lookup', async () => {
        const bcsDataB64Bytes = await detachBytes(UPGRADED, taucetiEntity('42'))
        let offline = true
        const suiGrpcClient = grpc(() => offline)

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, { suiGrpcClient }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
        offline = false
        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, { suiGrpcClient }),
        ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).toHaveBeenCalledTimes(2)
      })

      it('does not look up packages for an unknown tenant', async () => {
        const bcsDataB64Bytes = await detachBytes(
          UPGRADED,
          deriveEntityObjectId('nosuch', '42', OVERRIDE),
        )
        const suiGrpcClient = grpc()

        await expect(
          prepare(
            MANIFEST_DETACH_INPUT,
            bcsDataB64Bytes,
            { ...OVERRIDE, worldPackageIds: [WORLD], suiGrpcClient },
            tokenWithPayload({ tenant: 'nosuch' }),
          ),
        ).rejects.toMatchObject({ code: 'verification_failed' })
        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).not.toHaveBeenCalled()
      })

      it('reports a failed lookup to onWorldPackageLookupError', async () => {
        const bcsDataB64Bytes = await detachBytes(UPGRADED, taucetiEntity('42'))
        const onWorldPackageLookupError = vi.fn()

        await expect(
          prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, {
            suiGrpcClient: grpc(true),
            onWorldPackageLookupError,
          }),
        ).rejects.toMatchObject({ code: 'verification_failed' })
        expect(onWorldPackageLookupError).toHaveBeenCalledWith(
          expect.objectContaining({ message: 'offline' }),
        )
      })

      it('does not look up packages without expectedSender', async () => {
        const suiGrpcClient = grpc()
        const { context } = contextWithResponse(
          jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
          TAUCETI_TOKEN,
        )

        await fetchUnsignedSponsoredTransaction(MANIFEST_DETACH_INPUT, {
          ...context,
          suiGrpcClient,
        })

        expect(
          suiGrpcClient.movePackageService.listPackageVersions,
        ).not.toHaveBeenCalled()
      })
    })

    it('verifies a tenant the cache does not cover when the context supplies it', async () => {
      const entity = deriveEntityObjectId('stillness', '42', OVERRIDE)
      const bcsDataB64Bytes = await detachBytes(WORLD, entity)

      await expect(
        prepare(
          MANIFEST_DETACH_INPUT,
          bcsDataB64Bytes,
          { ...OVERRIDE, worldPackageIds: [WORLD] },
          TOKEN,
        ),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('fails closed for a tenant with no known ObjectRegistry and none supplied', async () => {
      uncacheLiveWorld()
      const bcsDataB64Bytes = await detachBytes(WORLD, taucetiEntity('42'))

      await expect(
        prepare(
          MANIFEST_DETACH_INPUT,
          bcsDataB64Bytes,
          { worldPackageIds: [WORLD] },
          TOKEN,
        ),
      ).rejects.toMatchObject({
        code: 'verification_failed',
        message: expect.stringMatching(/objectRegistryId/),
      })
    })

    it('fails before calling the gateway when no ObjectRegistry is known', async () => {
      uncacheLiveWorld()
      const { context, fetchMock } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
        TOKEN,
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_DETACH_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).rejects.toMatchObject({
        code: 'verification_failed',
        message: expect.stringMatching(/tenant "stillness".*objectRegistryId/),
      })
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('fails closed for a tenant with no cached world ids and none supplied', async () => {
      uncacheLiveWorld()
      const entity = deriveEntityObjectId('stillness', '42', OVERRIDE)
      const bcsDataB64Bytes = await detachBytes(WORLD, entity)

      await expect(
        prepare(MANIFEST_DETACH_INPUT, bcsDataB64Bytes, OVERRIDE, TOKEN),
      ).rejects.toMatchObject({
        code: 'verification_failed',
        message: expect.stringMatching(/No world package ids/),
      })
    })

    it('does not need an ObjectRegistry without an expected sender', async () => {
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_DETACH_INPUT, context),
      ).resolves.toEqual({ bcsDataB64Bytes: 'AAEC', preparationId: 'prep-1' })
    })

    async function manifestCreateBytes(recipient: string): Promise<string> {
      return sponsored((tx) => {
        const cap = tx.moveCall({
          target: `${WORLD}::manifest::new`,
          arguments: [tx.pure.string('Corp members')],
        })
        tx.transferObjects([cap], recipient)
      })
    }

    it('accepts a manifest-create whose cap goes to the expected sender', async () => {
      const bcsDataB64Bytes = await manifestCreateBytes(USER)

      await expect(
        prepare(
          MANIFEST_CREATE_INPUT,
          bcsDataB64Bytes,
          { worldPackageIds: [WORLD] },
          TOKEN,
        ),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('rejects a manifest-create whose cap goes elsewhere', async () => {
      const bcsDataB64Bytes = await manifestCreateBytes(`0x${'e'.repeat(64)}`)

      await expect(
        prepare(
          MANIFEST_CREATE_INPUT,
          bcsDataB64Bytes,
          { worldPackageIds: [WORLD] },
          TOKEN,
        ),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })
  })

  it('should POST the signature to the execute endpoint and return the digest and status', async () => {
    const { context, fetchMock } = contextWithResponse(
      jsonResponse({ digest: '0xabc', executionStatus: 'success' }),
    )

    const result = await executeSponsoredTransaction(PARAMS, context)

    expect(result).toEqual({ digest: '0xabc', executionStatus: 'success' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example/transactions/sponsored/execute',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(PARAMS),
      }),
    )
  })

  it('should throw execute_failed when the tx executed on-chain but did not succeed', async () => {
    const { context } = contextWithResponse(
      jsonResponse({
        digest: '0xabc',
        executionStatus: 'failure',
        executionErrorMessage: 'MoveAbort',
      }),
    )

    await expect(
      executeSponsoredTransaction(PARAMS, context),
    ).rejects.toMatchObject({ code: 'execute_failed', message: 'MoveAbort' })
  })

  it('should throw execute_failed when a 2xx response omits executionStatus', async () => {
    const { context } = contextWithResponse(jsonResponse({ digest: '0xabc' }))

    await expect(
      executeSponsoredTransaction(PARAMS, context),
    ).rejects.toMatchObject({ code: 'execute_failed', httpStatus: 200 })
  })

  it('should throw execute_failed with status and body on non-OK responses', async () => {
    const { context } = contextWithResponse(
      jsonResponse({ detail: 'expired' }, { status: 410, statusText: 'Gone' }),
    )

    const error = await executeSponsoredTransaction(PARAMS, context).catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(SponsoredTransactionError)
    expect(error).toMatchObject({
      code: 'execute_failed',
      httpStatus: 410,
      raw: { detail: 'expired' },
    })
  })
})
