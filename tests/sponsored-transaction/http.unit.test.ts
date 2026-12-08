import { Transaction } from '@mysten/sui/transactions'
import { toBase58, toBase64 } from '@mysten/sui/utils'
import { describe, expect, it, vi } from 'vitest'
import {
  executeSponsoredTransaction,
  fetchUnsignedAddressAliasTransaction,
  fetchUnsignedSponsoredTransaction,
  SponsoredTransactionActions,
  type SponsoredTransactionApiContext,
  SponsoredTransactionError,
  type SponsoredTransactionInput,
} from '#src/sponsored-transaction'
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

    async function entityBytes(): Promise<string> {
      const ref = (fill: string) => ({
        objectId: `0x${fill.repeat(64)}`,
        version: '1',
        digest: toBase58(new Uint8Array(32).fill(1)),
      })
      const tx = new Transaction()
      tx.setSender(USER)
      tx.setGasOwner(`0x${'5'.repeat(64)}`)
      tx.setGasPrice(1_000)
      tx.setGasBudget(1_000_000)
      tx.setGasPayment([ref('b')])
      tx.moveCall({
        target: `${WORLD}::metadata::edit`,
        arguments: [tx.objectRef(ref('f'))],
      })
      return toBase64(await tx.build())
    }

    it('accepts world calls when worldPackageIds names the package', async () => {
      const bcsDataB64Bytes = await entityBytes()
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('fails closed for a tenant with no cached world ids and none supplied', async () => {
      const bcsDataB64Bytes = await entityBytes()
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(INPUT, {
          ...context,
          expectedSender: USER,
        }),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    async function manifestCreateBytes(recipient: string): Promise<string> {
      const tx = new Transaction()
      tx.setSender(USER)
      tx.setGasOwner(`0x${'5'.repeat(64)}`)
      tx.setGasPrice(1_000)
      tx.setGasBudget(1_000_000)
      tx.setGasPayment([
        {
          objectId: `0x${'b'.repeat(64)}`,
          version: '1',
          digest: toBase58(new Uint8Array(32).fill(1)),
        },
      ])
      const cap = tx.moveCall({
        target: `${WORLD}::manifest::new`,
        arguments: [tx.pure.string('Corp members')],
      })
      tx.transferObjects([cap], recipient)
      return toBase64(await tx.build())
    }

    it('accepts a manifest-create whose cap goes to the expected sender', async () => {
      const bcsDataB64Bytes = await manifestCreateBytes(USER)
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_CREATE_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('rejects a manifest-create whose cap goes elsewhere', async () => {
      const bcsDataB64Bytes = await manifestCreateBytes(`0x${'e'.repeat(64)}`)
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_CREATE_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    async function manifestAttachBytes(manifestId: string): Promise<string> {
      const ref = (fill: string) => ({
        objectId: `0x${fill.repeat(64)}`,
        version: '1',
        digest: toBase58(new Uint8Array(32).fill(1)),
      })
      const tx = new Transaction()
      tx.setSender(USER)
      tx.setGasOwner(`0x${'5'.repeat(64)}`)
      tx.setGasPrice(1_000)
      tx.setGasBudget(1_000_000)
      tx.setGasPayment([ref('b')])
      tx.moveCall({
        target: `${WORLD}::access::attach_manifest`,
        arguments: [
          tx.objectRef(ref('f')),
          tx.sharedObjectRef({
            objectId: manifestId,
            initialSharedVersion: '1',
            mutable: false,
          }),
          tx.objectRef(ref('c')),
        ],
      })
      return toBase64(await tx.build())
    }

    it('accepts a manifest-attach of the requested manifest', async () => {
      const bcsDataB64Bytes = await manifestAttachBytes(MANIFEST_ID)
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_ATTACH_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('rejects a manifest-attach of another manifest', async () => {
      const bcsDataB64Bytes = await manifestAttachBytes(`0x${'e'.repeat(64)}`)
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_ATTACH_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).rejects.toMatchObject({ code: 'verification_failed' })
    })

    async function manifestBytes(): Promise<string> {
      const ref = (fill: string) => ({
        objectId: `0x${fill.repeat(64)}`,
        version: '1',
        digest: toBase58(new Uint8Array(32).fill(1)),
      })
      const tx = new Transaction()
      tx.setSender(USER)
      tx.setGasOwner(`0x${'5'.repeat(64)}`)
      tx.setGasPrice(1_000)
      tx.setGasBudget(1_000_000)
      tx.setGasPayment([ref('b')])
      // A manifest add/remove MoveCall per character id, mirroring the
      // gateway's batching for this action.
      for (const fill of ['c', 'd']) {
        tx.moveCall({
          target: `${WORLD}::manifest::add_character`,
          arguments: [tx.objectRef(ref(fill))],
        })
      }
      return toBase64(await tx.build())
    }

    it('accepts a manifest-shaped transaction with multiple MoveCalls to the same world package', async () => {
      const bcsDataB64Bytes = await manifestBytes()
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_ADD_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [WORLD],
        }),
      ).resolves.toEqual({ bcsDataB64Bytes, preparationId: 'prep-1' })
    })

    it('rejects a manifest-shaped transaction whose MoveCalls target a package outside worldPackageIds', async () => {
      const bcsDataB64Bytes = await manifestBytes()
      const { context } = contextWithResponse(
        jsonResponse({ bcsDataB64Bytes, preparationId: 'prep-1' }),
      )

      await expect(
        fetchUnsignedSponsoredTransaction(MANIFEST_REMOVE_INPUT, {
          ...context,
          expectedSender: USER,
          worldPackageIds: [`0x${'9'.repeat(64)}`],
        }),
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
