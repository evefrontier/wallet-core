import { Transaction } from '@mysten/sui/transactions'
import { isValidSuiAddress, normalizeSuiAddress } from '@mysten/sui/utils'
import { decodeEveClaims } from '#src/jwt'
import {
  deriveEntityObjectId,
  type EntityDerivation,
  getTenantEntityDerivation,
  getTenantWorldPackageIds,
  resolveWorldPackageVersions,
  TenantId,
  type WorldPackageVersionsClient,
} from '#src/tenant'
import {
  isNonEmptyString,
  isObjectRecord,
  isPositiveSafeIntegerArrayBelow,
  isUnsignedDecimalIntegerStringBelow,
} from '#src/utils'
import { SponsoredTransactionActions } from './actions'
import {
  type EntityActionTarget,
  FRAMEWORK_PACKAGES,
  type SponsoredTransactionExpectation,
  verifySponsoredTransactionBytes,
} from './verify'
import type {
  SponsoredTransactionInput,
  SponsoredTransactionOutput,
} from './wallet-standard-extension-method'

/** Gateway `executionStatus` value for an on-chain success (vs `'failure'`). */
const EXECUTION_STATUS_SUCCESS = 'success'

/** Entity ids are Move `u64`s. */
const ENTITY_ID_UPPER_BOUND = 2n ** 64n

/** Manifest character ids are Move `u32`s. */
const CHARACTER_ID_UPPER_BOUND = 2 ** 32

/** The service caps manifest names in bytes, since the sponsor pays to store them. */
const MANIFEST_NAME_MAX_BYTES = 64

/** Matches an unpaired UTF-16 surrogate; with `u`, a valid pair is one code point. */
const LONE_SURROGATE = /\p{Surrogate}/u

const VALID_TX_ACTIONS = new Set<string>(
  Object.values(SponsoredTransactionActions),
)

/**
 * Gateway path for each entity action. Paths are not uniform across actions
 * (version, and whether the path nests under `assemblies/` or `manifests/`),
 * so each is listed explicitly rather than derived from the action name.
 */
const ACTION_PATHS: Record<SponsoredTransactionActions, string> = {
  [SponsoredTransactionActions.UPDATE_METADATA]:
    'v3/transactions/sponsored/assemblies/update-metadata',
  [SponsoredTransactionActions.SET_POWER_GRID]:
    'v2/transactions/sponsored/set-power-grid',
  [SponsoredTransactionActions.MANIFEST_CREATE]:
    'v2/transactions/sponsored/manifests/create',
  [SponsoredTransactionActions.MANIFEST_ATTACH]:
    'v2/transactions/sponsored/manifests/attach',
  [SponsoredTransactionActions.MANIFEST_DETACH]:
    'v2/transactions/sponsored/manifests/detach',
  [SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS]:
    'v2/transactions/sponsored/manifests/add-characters',
  [SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS]:
    'v2/transactions/sponsored/manifests/remove-characters',
}

const ADDRESS_ALIAS_ACTIONS = ['enable', 'add'] as const
const VALID_ADDRESS_ALIAS_ACTIONS = new Set<string>(ADDRESS_ALIAS_ACTIONS)

/** Gateway address alias preparation: `enable` aliasing, or `add` an alias. */
export type AddressAliasAction = (typeof ADDRESS_ALIAS_ACTIONS)[number]

/** Address alias preparation request; only `add` carries an address. */
export type AddressAliasRequest =
  | { action: 'enable' }
  | { action: 'add'; personalAccessKeyAddress: string }

/** Failure modes of the sponsored transaction API calls. */
export type SponsoredTransactionErrorCode =
  | 'fetch_failed'
  | 'invalid_input'
  | 'invalid_shape'
  | 'execute_failed'
  | 'verification_failed'

/**
 * Thrown when the sponsored transaction API returns a non-OK response or an
 * unexpected payload shape. Carries the HTTP status and raw response body
 * (when parseable) so consumers can log or map it to their own error
 * surface (e.g. JSON-RPC error codes). Network-level failures from `fetch`
 * itself are not wrapped and propagate as-is.
 */
export class SponsoredTransactionError extends Error {
  readonly code: SponsoredTransactionErrorCode
  readonly httpStatus?: number
  /** Parsed response body, or `null` when the body was not valid JSON. */
  readonly raw: unknown

  constructor(
    code: SponsoredTransactionErrorCode,
    message: string,
    options: { httpStatus?: number; raw?: unknown } = {},
  ) {
    super(message)
    this.name = 'SponsoredTransactionError'
    this.code = code
    if (typeof options.httpStatus === 'number') {
      this.httpStatus = options.httpStatus
    }
    this.raw = options.raw ?? null
  }
}

/**
 * Caller-supplied connection to the Eve Frontier API gateway. URL formation
 * and token acquisition stay with the consumer; this module only performs
 * the calls.
 */
export interface SponsoredTransactionApiContext {
  /** Resolves a gateway-relative path (e.g. `transactions/sponsored/execute`) to a full URL. */
  getApiGatewayUrl: (path: string) => string
  /** Returns the bearer token; its `tenant` claim also sets the `X-Tenant` header. */
  getApiGatewayToken: () => string
  /** Fetch override for tests or non-global fetch environments. Defaults to `globalThis.fetch`. */
  fetch?: typeof globalThis.fetch
  /**
   * The account that will sign the prepared transactions. When set, the
   * prepare calls decode the returned bytes with
   * {@link verifySponsoredTransactionBytes} and throw `verification_failed`
   * unless they do what was requested. Set it unless the gateway is fully
   * trusted: without it, gateway-built bytes are returned after a shape check
   * only.
   */
  expectedSender?: string
  /**
   * Extra world package ids entity actions may call, on top of those the MVR
   * cache knows for the token's tenant. Needed for tenants whose tier the
   * cache does not cover yet (uat, ptu, live); without any known ids, entity
   * verification fails. Only used when `expectedSender` is set.
   */
  worldPackageIds?: readonly string[]
  /**
   * Sui gRPC client (a `SuiGrpcClient`) used to follow world contract
   * upgrades. When the prepared bytes call a package the MVR cache does not
   * pin for the token's tenant, the fullnode is asked whether it is a version
   * (older or newer) of a pinned package; if so it is allowed. Actions that
   * call only pinned packages make no extra request. The lookup gives up
   * after 5 seconds; if it fails, the unknown package is refused as before.
   * A fresh redeploy (new packages, registry and derived ids) still needs a
   * new MVR cache. Only used when `expectedSender` is set.
   */
  suiGrpcClient?: WorldPackageVersionsClient
  /**
   * Called when a world package lookup fails or times out, so a refusal that
   * follows an outage can be told apart from a refused package.
   */
  onWorldPackageLookupError?: (error: unknown) => void
  /**
   * The world `ObjectRegistry` shared object, which entity and character
   * object ids are derived from. Overrides the generated value for the
   * token's tenant; needed, with `entityKeyType`, for tenants whose tier the
   * cache does not cover yet (uat, ptu, live). Without one, entity
   * verification fails. Only used when `expectedSender` is set.
   */
  objectRegistryId?: string
  /**
   * The type-origin tag of the world `entity_key::EntityKey`, e.g.
   * `0x…::entity_key::EntityKey`. Overrides the MVR cache's for the token's
   * tenant; see `objectRegistryId`.
   */
  entityKeyType?: string
}

/** The world packages a gateway-built transaction may call, from the token's tenant and the context. */
function worldPackageScope(context: SponsoredTransactionApiContext): {
  tenantId?: TenantId
  worldPackageIds?: readonly string[]
} {
  const tenant = resolveTenant(context.getApiGatewayToken())
  const tenantId = (Object.values(TenantId) as string[]).includes(tenant)
    ? (tenant as TenantId)
    : undefined
  return {
    ...(tenantId !== undefined ? { tenantId } : {}),
    ...(context.worldPackageIds !== undefined
      ? { worldPackageIds: context.worldPackageIds }
      : {}),
  }
}

/**
 * How entity object ids are derived for the token's tenant: the context's
 * override, else the generated value for the tenant's tier.
 */
function entityDerivation(
  context: SponsoredTransactionApiContext,
  tenantId: TenantId | undefined,
  tenant: string,
): EntityDerivation {
  const known =
    tenantId !== undefined ? getTenantEntityDerivation(tenantId) : undefined
  const objectRegistryId = context.objectRegistryId ?? known?.objectRegistryId
  const entityKeyType = context.entityKeyType ?? known?.entityKeyType
  if (objectRegistryId === undefined || entityKeyType === undefined) {
    throw new SponsoredTransactionError(
      'verification_failed',
      `No ObjectRegistry or EntityKey type is known for tenant "${tenant}"; pass objectRegistryId and entityKeyType to verify entity actions`,
    )
  }
  return { objectRegistryId, entityKeyType }
}

/** The entity action `input` requests, on the object ids derived from it. */
function entityActionTarget(
  input: Exclude<
    SponsoredTransactionInput,
    { txAction: SponsoredTransactionActions.MANIFEST_CREATE }
  >,
  tenant: string,
  derivation: EntityDerivation,
): EntityActionTarget {
  switch (input.txAction) {
    case SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS:
    case SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS:
      return {
        action: input.txAction,
        manifestId: input.manifestId,
        characterObjectIds: input.characterIds.map((id) =>
          deriveEntityObjectId(tenant, id, derivation),
        ),
      }
  }
  const entityObjectId = deriveEntityObjectId(
    tenant,
    input.entityId,
    derivation,
  )
  switch (input.txAction) {
    case SponsoredTransactionActions.UPDATE_METADATA:
      return {
        action: input.txAction,
        entityObjectId,
        metadata: input.metadata,
      }
    case SponsoredTransactionActions.SET_POWER_GRID:
      return { action: input.txAction, entityObjectId, on: input.on }
    case SponsoredTransactionActions.MANIFEST_ATTACH:
      return {
        action: input.txAction,
        entityObjectId,
        manifestId: input.manifestId,
      }
    case SponsoredTransactionActions.MANIFEST_DETACH:
      return { action: input.txAction, entityObjectId }
  }
}

/**
 * What the bytes prepared for `input` must do. Creating a manifest transfers
 * its cap to the signer, which the entity-action check rejects as a transfer,
 * so it is checked against its exact shape instead. Every other action must
 * act on the entity (or manifest and characters) derived from the request.
 */
function inputExpectation(
  input: SponsoredTransactionInput,
  context: SponsoredTransactionApiContext,
): SponsoredTransactionExpectation {
  const scope = worldPackageScope(context)
  if (input.txAction === SponsoredTransactionActions.MANIFEST_CREATE) {
    return { kind: 'manifest-create', name: input.name, ...scope }
  }
  const tenant = resolveTenant(context.getApiGatewayToken())
  return {
    kind: 'entity-action',
    target: entityActionTarget(
      input,
      tenant,
      entityDerivation(context, scope.tenantId, tenant),
    ),
    ...scope,
  }
}

/** The packages `bcsDataB64Bytes` calls; `[]` if it does not decode. */
function calledPackages(bcsDataB64Bytes: string): string[] {
  try {
    return Transaction.from(bcsDataB64Bytes)
      .getData()
      .commands.flatMap((command) =>
        command.MoveCall ? [normalizeSuiAddress(command.MoveCall.package)] : [],
      )
  } catch {
    return []
  }
}

/**
 * Adds upgrades of the tenant's world packages to `expectation`, asking the
 * chain only when the bytes call a package that is not already allowed.
 */
async function withWorldUpgrades(
  bcsDataB64Bytes: string,
  context: SponsoredTransactionApiContext,
  expectation: SponsoredTransactionExpectation,
): Promise<SponsoredTransactionExpectation> {
  if (
    expectation.kind === 'address-alias' ||
    expectation.tenantId === undefined ||
    context.suiGrpcClient === undefined
  ) {
    return expectation
  }
  const known = new Set(
    [
      ...getTenantWorldPackageIds(expectation.tenantId),
      ...(expectation.worldPackageIds ?? []),
    ].map((id) => normalizeSuiAddress(id)),
  )
  const unknown = calledPackages(bcsDataB64Bytes).filter(
    (pkg) => !known.has(pkg) && !FRAMEWORK_PACKAGES.has(pkg),
  )
  if (unknown.length === 0) return expectation
  const versions = await resolveWorldPackageVersions(
    context.suiGrpcClient,
    expectation.tenantId,
    unknown,
    context.onWorldPackageLookupError
      ? { onError: context.onWorldPackageLookupError }
      : {},
  )
  if (versions.length === 0) return expectation
  return {
    ...expectation,
    worldPackageIds: [...(expectation.worldPackageIds ?? []), ...versions],
  }
}

/**
 * Verifies `unsigned` when `expectedSender` is set. Build `expectation` before
 * the gateway request, so a missing override fails without a round-trip.
 */
async function verifyIfExpected(
  unsigned: UnsignedSponsoredTransaction,
  context: SponsoredTransactionApiContext,
  expectation: SponsoredTransactionExpectation | undefined,
): Promise<UnsignedSponsoredTransaction> {
  if (context.expectedSender !== undefined && expectation !== undefined) {
    verifySponsoredTransactionBytes(unsigned.bcsDataB64Bytes, {
      sender: context.expectedSender,
      expectation: await withWorldUpgrades(
        unsigned.bcsDataB64Bytes,
        context,
        expectation,
      ),
    })
  }
  return unsigned
}

/** Reads the `X-Tenant` value from the gateway token's `tenant` claim. */
function resolveTenant(token: string): string {
  let tenant = ''
  try {
    tenant = decodeEveClaims(token).tenant
  } catch {
    throw new SponsoredTransactionError(
      'invalid_input',
      'API gateway token is not a decodable JWT',
    )
  }
  if (!tenant) {
    throw new SponsoredTransactionError(
      'invalid_input',
      'API gateway token has no tenant claim',
    )
  }
  return tenant
}

/** An unsigned sponsored transaction prepared by the gateway. */
export interface UnsignedSponsoredTransaction {
  /** BCS transaction bytes, base64 encoded, ready to sign. */
  bcsDataB64Bytes: string
  /** Correlates the later execute call with this preparation. */
  preparationId: string
}

async function postJson(
  path: string,
  body: Record<string, unknown>,
  context: SponsoredTransactionApiContext,
): Promise<{ response: Response; raw: unknown }> {
  const doFetch = context.fetch ?? globalThis.fetch
  const token = context.getApiGatewayToken()
  const response = await doFetch(context.getApiGatewayUrl(path), {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      Accept: 'application/json, application/problem+json',
      'X-Tenant': resolveTenant(token),
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
  })

  // Error bodies may be non-JSON (e.g. gateway HTML error pages); a parse
  // failure is preserved as raw: null and surfaced via the thrown error.
  let raw: unknown = null
  try {
    raw = await response.json()
  } catch {
    raw = null
  }

  return { response, raw }
}

/** Maps a gateway preparation response to its unsigned transaction. */
function parseUnsignedTransaction(
  response: Response,
  raw: unknown,
  failureMessage: string,
  apiName: string,
): UnsignedSponsoredTransaction {
  if (!response.ok) {
    throw new SponsoredTransactionError(
      'fetch_failed',
      `${failureMessage}: ${response.status} ${response.statusText}`,
      { httpStatus: response.status, raw },
    )
  }

  if (
    !isObjectRecord(raw) ||
    !isNonEmptyString(raw.bcsDataB64Bytes) ||
    !isNonEmptyString(raw.preparationId)
  ) {
    throw new SponsoredTransactionError(
      'invalid_shape',
      `${apiName} returned invalid shape: expected { bcsDataB64Bytes: string, preparationId: string }`,
      { httpStatus: response.status, raw },
    )
  }

  return {
    bcsDataB64Bytes: raw.bcsDataB64Bytes,
    preparationId: raw.preparationId,
  }
}

/** Validates and returns `entityId`, shared by the entity-scoped actions. */
function validatedEntityId(entityId: unknown): string {
  if (!isUnsignedDecimalIntegerStringBelow(entityId, ENTITY_ID_UPPER_BOUND)) {
    throw new SponsoredTransactionError(
      'invalid_input',
      `Entity id must be a uint64 decimal string: ${String(entityId)}`,
    )
  }
  return entityId
}

/**
 * Validates `manifestId` and returns it normalized: the gateway accepts only a
 * lowercase `0x` prefix, which `isValidSuiAddress` does not require.
 */
function validatedManifestId(manifestId: unknown): string {
  if (typeof manifestId !== 'string' || !isValidSuiAddress(manifestId)) {
    throw new SponsoredTransactionError(
      'invalid_input',
      'manifestId must be a valid Sui object id',
    )
  }
  return normalizeSuiAddress(manifestId)
}

/**
 * Builds the gateway request body for `input`, rejecting fields the types
 * cannot enforce for JS callers or dynamically-built inputs.
 */
function sponsoredTransactionBody(
  input: SponsoredTransactionInput,
): Record<string, unknown> {
  switch (input.txAction) {
    case SponsoredTransactionActions.UPDATE_METADATA: {
      const entityId = validatedEntityId(input.entityId)
      const metadata: unknown = input.metadata
      if (
        !isObjectRecord(metadata) ||
        typeof metadata.name !== 'string' ||
        typeof metadata.description !== 'string' ||
        typeof metadata.url !== 'string'
      ) {
        throw new SponsoredTransactionError(
          'invalid_input',
          'update-metadata requires string metadata name, description and url',
        )
      }
      return {
        entityId,
        name: metadata.name,
        description: metadata.description,
        url: metadata.url,
      }
    }
    case SponsoredTransactionActions.SET_POWER_GRID: {
      const entityId = validatedEntityId(input.entityId)
      const on: unknown = input.on
      if (typeof on !== 'boolean') {
        throw new SponsoredTransactionError(
          'invalid_input',
          'set-power-grid requires a boolean on',
        )
      }
      return { entityId, on }
    }
    case SponsoredTransactionActions.MANIFEST_CREATE: {
      const name: unknown = input.name
      // A lone surrogate is encoded as U+FFFD by the byte count here but is
      // not valid JSON text for the gateway, so reject it rather than count it.
      if (
        !isNonEmptyString(name) ||
        name.trim() === '' ||
        LONE_SURROGATE.test(name) ||
        new TextEncoder().encode(name).length > MANIFEST_NAME_MAX_BYTES
      ) {
        throw new SponsoredTransactionError(
          'invalid_input',
          `manifest-create requires a non-blank, well-formed name of at most ${MANIFEST_NAME_MAX_BYTES} UTF-8 bytes`,
        )
      }
      return { name }
    }
    case SponsoredTransactionActions.MANIFEST_ATTACH:
      return {
        entityId: validatedEntityId(input.entityId),
        manifestId: validatedManifestId(input.manifestId),
      }
    case SponsoredTransactionActions.MANIFEST_DETACH:
      return { entityId: validatedEntityId(input.entityId) }
    case SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS:
    case SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS: {
      const manifestId = validatedManifestId(input.manifestId)
      const { characterIds } = input
      if (
        !isPositiveSafeIntegerArrayBelow(characterIds, CHARACTER_ID_UPPER_BOUND)
      ) {
        throw new SponsoredTransactionError(
          'invalid_input',
          'characterIds must be a non-empty array of positive uint32 character ids',
        )
      }
      return { manifestId, characterIds }
    }
  }
}

/**
 * Requests an unsigned sponsored transaction from the API gateway for the
 * given entity action. Sign the returned `bcsDataB64Bytes`, then submit
 * via {@link executeSponsoredTransaction}.
 *
 * @throws SponsoredTransactionError on invalid input (`invalid_input`),
 * non-OK responses (`fetch_failed`) or unexpected response shape
 * (`invalid_shape`).
 */
export async function fetchUnsignedSponsoredTransaction(
  input: SponsoredTransactionInput,
  context: SponsoredTransactionApiContext,
): Promise<UnsignedSponsoredTransaction> {
  // Guard against unknown values before hitting the gateway (types don't
  // constrain JS callers or dynamically-built inputs), so a typo fails here
  // rather than as a 404 from an unroutable path.
  if (!VALID_TX_ACTIONS.has(input.txAction)) {
    throw new SponsoredTransactionError(
      'invalid_input',
      `Unknown transaction action: ${input.txAction}`,
    )
  }

  const body = sponsoredTransactionBody(input)
  const expectation =
    context.expectedSender !== undefined
      ? inputExpectation(input, context)
      : undefined

  const { response, raw } = await postJson(
    ACTION_PATHS[input.txAction],
    body,
    context,
  )

  return verifyIfExpected(
    parseUnsignedTransaction(
      response,
      raw,
      'Failed to fetch sponsored transaction',
      'Sponsored tx API',
    ),
    context,
    expectation,
  )
}

/**
 * Submits the user's signature for a previously prepared sponsored
 * transaction; the gateway co-signs and executes it.
 *
 * @throws SponsoredTransactionError on non-OK responses or a failed execution
 * (`execute_failed`), or a success without a digest (`invalid_shape`).
 */
export async function executeSponsoredTransaction(
  params: {
    preparationId: string
    /** The user's transaction signature, base64 encoded. */
    userSignatureB64Bytes: string
  },
  context: SponsoredTransactionApiContext,
): Promise<SponsoredTransactionOutput> {
  const { response, raw } = await postJson(
    'transactions/sponsored/execute',
    {
      preparationId: params.preparationId,
      userSignatureB64Bytes: params.userSignatureB64Bytes,
    },
    context,
  )

  if (!response.ok) {
    throw new SponsoredTransactionError(
      'execute_failed',
      `Failed to execute sponsored transaction: ${response.status} ${response.statusText}`,
      { httpStatus: response.status, raw },
    )
  }

  const result = isObjectRecord(raw) ? raw : {}
  const executionStatus = isNonEmptyString(result.executionStatus)
    ? result.executionStatus
    : ''
  const executionErrorMessage = isNonEmptyString(result.executionErrorMessage)
    ? result.executionErrorMessage
    : undefined

  // A 2xx means submitted, not executed: on-chain execution can still fail,
  // so a non-success executionStatus is an error, not a successful digest.
  if (executionStatus !== EXECUTION_STATUS_SUCCESS) {
    throw new SponsoredTransactionError(
      'execute_failed',
      executionErrorMessage ??
        `Sponsored transaction execution did not succeed (executionStatus: ${
          executionStatus || 'unknown'
        })`,
      { httpStatus: response.status, raw },
    )
  }

  // A success without a digest gives the caller nothing to look up on chain;
  // never stand in a placeholder that reads like a real digest.
  if (!isNonEmptyString(result.digest)) {
    throw new SponsoredTransactionError(
      'invalid_shape',
      'Sponsored transaction execution succeeded without a digest',
      { httpStatus: response.status, raw },
    )
  }

  return {
    digest: result.digest,
    executionStatus,
    ...(executionErrorMessage !== undefined ? { executionErrorMessage } : {}),
  }
}

/**
 * Requests an unsigned address alias transaction from the API gateway:
 * `enable` turns on aliasing for the token's account, `add` registers
 * `personalAccessKeyAddress` as an alias. Sign the returned
 * `bcsDataB64Bytes`, then submit via {@link executeSponsoredTransaction}.
 *
 * The gateway returns rejections as `fetch_failed` with the problem body in
 * `raw`. `enable` on an account that already has aliasing enabled is answered
 * with `httpStatus` 409, which is the signal to check. Other rejections have
 * no stable error code, only a free-text `raw.detail`.
 *
 * @throws SponsoredTransactionError on invalid arguments (`invalid_input`),
 * non-OK responses (`fetch_failed`) or unexpected response shape
 * (`invalid_shape`).
 */
export async function fetchUnsignedAddressAliasTransaction(
  request: AddressAliasRequest,
  context: SponsoredTransactionApiContext,
): Promise<UnsignedSponsoredTransaction> {
  // Guards JS callers, which the discriminated union does not cover.
  if (!VALID_ADDRESS_ALIAS_ACTIONS.has(request.action)) {
    throw new SponsoredTransactionError(
      'invalid_input',
      `Unknown address alias action: ${request.action}`,
    )
  }

  const body: Record<string, unknown> = {}
  if (request.action === 'add') {
    if (!isValidSuiAddress(request.personalAccessKeyAddress)) {
      throw new SponsoredTransactionError(
        'invalid_input',
        'personal access key address must be a valid Sui address',
      )
    }
    body.personalAccessKeyAddress = request.personalAccessKeyAddress
  }

  const { response, raw } = await postJson(
    `v2/transactions/sponsored/address-aliases/${request.action}`,
    body,
    context,
  )

  return verifyIfExpected(
    parseUnsignedTransaction(
      response,
      raw,
      'Failed to prepare address alias transaction',
      'Address alias API',
    ),
    context,
    { kind: 'address-alias', request },
  )
}
