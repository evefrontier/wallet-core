import { bcs } from '@mysten/sui/bcs'
import { type Argument, Transaction } from '@mysten/sui/transactions'
import { normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import { isAddressAliasCall } from '#src/address-alias'
import { getTenantWorldPackageIds, type TenantId } from '#src/tenant'
import { requiresAcknowledgement, reviewTransaction } from '#src/transaction'
import { SponsoredTransactionActions } from './actions'
import type { AddressAliasRequest } from './http'
import { SponsoredTransactionError } from './http'

const SUI_FRAMEWORK = normalizeSuiAddress('0x2')
/** The Move stdlib and Sui framework packages, normalized. */
export const FRAMEWORK_PACKAGES: ReadonlySet<string> = new Set([
  normalizeSuiAddress('0x1'),
  SUI_FRAMEWORK,
])

/**
 * `module::function` names in `0x1`/`0x2` that an entity action may call
 * besides its world packages. An allow list, not a deny list: the framework
 * has many functions that send assets away (`sui::transfer`,
 * `coin::send_funds`, kiosk listings, ...), and a deny list misses some.
 * Empty until a gateway-built entity transaction is seen to need one; add the
 * exact function here when it does.
 */
const ENTITY_FRAMEWORK_CALL_ALLOWLIST: ReadonlySet<string> = new Set<string>()

/**
 * The entity action a gateway-prepared transaction must perform, with the
 * object ids it must act on. Entity and character object ids are derived from
 * their item ids (see `deriveEntityObjectId` in `@evefrontier/wallet-core/tenant`).
 */
export type EntityActionTarget =
  | {
      action: SponsoredTransactionActions.UPDATE_METADATA
      entityObjectId: string
      metadata: { name: string; description: string; url: string }
    }
  | {
      action: SponsoredTransactionActions.SET_POWER_GRID
      entityObjectId: string
      on: boolean
    }
  | {
      action: SponsoredTransactionActions.MANIFEST_ATTACH
      entityObjectId: string
      manifestId: string
    }
  | {
      action: SponsoredTransactionActions.MANIFEST_DETACH
      entityObjectId: string
    }
  | {
      action:
        | SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS
        | SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS
      manifestId: string
      /** In request order: the gateway passes them in that order. */
      characterObjectIds: readonly string[]
    }

/** What a gateway-prepared transaction is expected to do. */
export type SponsoredTransactionExpectation =
  /**
   * An entity action performing `target`. Every MoveCall must target one of
   * the tenant's world packages: those the MVR cache knows for `tenantId`
   * plus any in `worldPackageIds`. Pass `worldPackageIds` for tenants whose
   * tier the cache does not cover yet; with no known ids, verification fails.
   */
  | {
      kind: 'entity-action'
      target: EntityActionTarget
      tenantId?: TenantId
      worldPackageIds?: readonly string[]
    }
  /**
   * A manifest creation named `name`: a world `manifest::new` call whose cap
   * is transferred to the sender, and nothing else. World packages are known
   * as for `entity-action`.
   */
  | {
      kind: 'manifest-create'
      name: string
      tenantId?: TenantId
      worldPackageIds?: readonly string[]
    }
  /** An address alias `enable` or `add` for the given request. */
  | { kind: 'address-alias'; request: AddressAliasRequest }

export interface VerifySponsoredTransactionParams {
  /** The account that will sign: must be the transaction's sender. */
  sender: string
  expectation: SponsoredTransactionExpectation
}

/** Facts read from verified bytes, for display before the user signs. */
export interface VerifiedSponsoredTransaction {
  sender: string
  /** The sponsor paying gas; never the sender. */
  gasOwner: string
  /** For an alias `add`: the address being registered, in normalized form. */
  aliasAddress?: string
}

function fail(message: string): never {
  throw new SponsoredTransactionError('verification_failed', message)
}

function decode(bcsDataB64Bytes: string) {
  try {
    return Transaction.from(bcsDataB64Bytes).getData()
  } catch {
    return fail('Sponsored transaction bytes could not be decoded')
  }
}

function addressPureBytes(address: string): string {
  return toBase64(bcs.Address.serialize(normalizeSuiAddress(address)).toBytes())
}

function verifyAliasTransaction(
  data: ReturnType<typeof decode>,
  request: AddressAliasRequest,
): string | undefined {
  const [command, ...rest] = data.commands
  const moveCall = command?.MoveCall
  if (
    !command ||
    rest.length > 0 ||
    !moveCall ||
    !isAddressAliasCall(command) ||
    normalizeSuiAddress(moveCall.package) !== SUI_FRAMEWORK ||
    moveCall.function !== request.action
  ) {
    fail(
      `Expected a single 0x2::address_alias::${request.action} call in the sponsored transaction`,
    )
  }

  if (request.action !== 'add') return undefined

  const expected = addressPureBytes(request.personalAccessKeyAddress)
  const passesAlias = moveCall.arguments.some(
    (argument) =>
      argument.$kind === 'Input' &&
      data.inputs[argument.Input]?.Pure?.bytes === expected,
  )
  if (!passesAlias) {
    fail('The sponsored alias transaction does not add the requested address')
  }
  return normalizeSuiAddress(request.personalAccessKeyAddress)
}

/** The world package ids the transaction may call; fails when none are known. */
function allowedWorldPackages(expectation: {
  tenantId?: TenantId
  worldPackageIds?: readonly string[]
}): Set<string> {
  const allowed = new Set(
    [
      ...(expectation.worldPackageIds ?? []),
      ...(expectation.tenantId !== undefined
        ? getTenantWorldPackageIds(expectation.tenantId)
        : []),
    ].map((id) => normalizeSuiAddress(id)),
  )
  if (allowed.size === 0) {
    fail(
      'No world package ids are known for this tenant; pass worldPackageIds to verify entity actions',
    )
  }
  return allowed
}

/** Whether `argument` is the (first) result of the command at `commandIndex`. */
function isResultOf(argument: Argument | undefined, commandIndex: number) {
  return (
    (argument?.$kind === 'Result' && argument.Result === commandIndex) ||
    (argument?.$kind === 'NestedResult' &&
      argument.NestedResult[0] === commandIndex &&
      argument.NestedResult[1] === 0)
  )
}

function verifyManifestCreateTransaction(
  data: ReturnType<typeof decode>,
  sender: string,
  expectation: Extract<
    SponsoredTransactionExpectation,
    { kind: 'manifest-create' }
  >,
): void {
  const allowed = allowedWorldPackages(expectation)
  const [create, transfer, ...rest] = data.commands
  const moveCall = create?.MoveCall
  const nameArgument = moveCall?.arguments[0]
  if (
    rest.length > 0 ||
    !moveCall ||
    !allowed.has(normalizeSuiAddress(moveCall.package)) ||
    moveCall.module !== 'manifest' ||
    moveCall.function !== 'new' ||
    moveCall.typeArguments.length > 0 ||
    moveCall.arguments.length !== 1 ||
    nameArgument?.$kind !== 'Input' ||
    data.inputs[nameArgument.Input]?.Pure?.bytes !==
      toBase64(bcs.string().serialize(expectation.name).toBytes())
  ) {
    fail(
      'Expected a world manifest::new call for the requested name in the sponsored transaction',
    )
  }

  const transferObjects = transfer?.TransferObjects
  const recipient = transferObjects?.address
  if (
    transferObjects?.objects.length !== 1 ||
    !isResultOf(transferObjects.objects[0], 0) ||
    recipient?.$kind !== 'Input' ||
    data.inputs[recipient.Input]?.Pure?.bytes !== addressPureBytes(sender)
  ) {
    fail(
      'The sponsored manifest transaction does not transfer the new manifest cap to the signing account',
    )
  }
}

/**
 * The call that performs each entity action: its world module and functions,
 * and the argument that is the entity (or, for character changes, the
 * manifest). Exactly one such call is allowed.
 */
const ACTION_CALLS: Record<
  EntityActionTarget['action'],
  { module: string; functions: readonly string[]; objectArgument: number }
> = {
  [SponsoredTransactionActions.UPDATE_METADATA]: {
    module: 'metadata',
    functions: ['edit'],
    objectArgument: 0,
  },
  [SponsoredTransactionActions.SET_POWER_GRID]: {
    module: 'power_grid',
    functions: ['set_power_grid'],
    objectArgument: 0,
  },
  [SponsoredTransactionActions.MANIFEST_ATTACH]: {
    module: 'access',
    functions: ['attach_manifest', 'attach_listed_manifest'],
    objectArgument: 0,
  },
  [SponsoredTransactionActions.MANIFEST_DETACH]: {
    module: 'access',
    functions: ['detach_manifest'],
    objectArgument: 0,
  },
  [SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS]: {
    module: 'manifest',
    functions: ['add_characters'],
    objectArgument: 0,
  },
  [SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS]: {
    module: 'manifest',
    functions: ['remove_characters'],
    objectArgument: 0,
  },
}

/**
 * World calls the gateway wraps an action in: borrowing and returning the
 * owner's access, opening, authorizing and completing the request. None of
 * them performs an action on its own.
 */
const REQUEST_FRAME_CALLS: ReadonlySet<string> = new Set([
  'entity::borrow_access',
  'entity::return_access',
  'entity::interact',
  'entity::verify_owner',
  'access::verify_owner',
  'access::resolve',
  'entity::complete_request',
  'manifest::verify_character',
])

/**
 * Where the caller's own character may be passed as a mutable shared object.
 * Its item id is not known here, so the positions are fixed and every one of
 * them must pass the same object: the first one seen is the caller's
 * character.
 */
const ACTING_CHARACTER_ARGUMENTS: ReadonlySet<string> = new Set([
  'entity::borrow_access#0',
  'entity::return_access#0',
  'access::attach_listed_manifest#2',
])

/**
 * The only places a request frame call takes an owned or receiving object:
 * the owner's access cap and its receiving ticket, and the listed character's
 * cap. Anywhere else the signer's own objects would be handed to a world call.
 */
const FRAME_OWNED_ARGUMENTS: ReadonlySet<string> = new Set([
  'entity::borrow_access#1',
  'entity::borrow_access#2',
  'manifest::verify_character#3',
])

/**
 * The key a frame call is counted under: each is allowed at most once per
 * transaction, and the two owner checks share one slot.
 */
function frameCallKey(name: string): string {
  return name.endsWith('::verify_owner') ? 'verify_owner' : name
}

type TransactionData = ReturnType<typeof decode>
type MoveCallData = NonNullable<TransactionData['commands'][number]['MoveCall']>

function pureBytesAt(
  data: TransactionData,
  argument: Argument | undefined,
): string | undefined {
  return argument?.$kind === 'Input'
    ? (data.inputs[argument.Input]?.Pure?.bytes ?? undefined)
    : undefined
}

function sharedObjectIdAt(
  data: TransactionData,
  argument: Argument | undefined,
): string | undefined {
  if (argument?.$kind !== 'Input') return undefined
  const objectId = data.inputs[argument.Input]?.Object?.SharedObject?.objectId
  return objectId !== undefined ? normalizeSuiAddress(objectId) : undefined
}

function pure<T>(
  schema: { serialize(value: T): { toBytes(): Uint8Array } },
  value: T,
) {
  return toBase64(schema.serialize(value).toBytes())
}

/** Checks the action call's own arguments beyond the entity. */
function verifyActionValues(
  data: TransactionData,
  call: MoveCallData,
  target: EntityActionTarget,
): void {
  const args = call.arguments
  const matches = (() => {
    switch (target.action) {
      case SponsoredTransactionActions.UPDATE_METADATA:
        return (
          pureBytesAt(data, args[2]) ===
            pure(bcs.string(), target.metadata.name) &&
          pureBytesAt(data, args[3]) ===
            pure(bcs.string(), target.metadata.description) &&
          pureBytesAt(data, args[4]) === pure(bcs.string(), target.metadata.url)
        )
      case SponsoredTransactionActions.SET_POWER_GRID:
        return pureBytesAt(data, args[2]) === pure(bcs.bool(), target.on)
      case SponsoredTransactionActions.MANIFEST_ATTACH:
        return (
          sharedObjectIdAt(data, args[1]) ===
          normalizeSuiAddress(target.manifestId)
        )
      case SponsoredTransactionActions.MANIFEST_DETACH:
        return true
      case SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS:
      case SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS:
        return (
          pureBytesAt(data, args[2]) ===
          pure(
            bcs.vector(bcs.Address),
            target.characterObjectIds.map((id) => normalizeSuiAddress(id)),
          )
        )
    }
  })()
  if (!matches) {
    fail(
      `The sponsored ${target.action} transaction does not pass the requested values`,
    )
  }
}

function verifyEntityTransaction(
  data: TransactionData,
  expectation: Extract<
    SponsoredTransactionExpectation,
    { kind: 'entity-action' }
  >,
): void {
  const allowed = allowedWorldPackages(expectation)
  const { target } = expectation
  const actionCall = ACTION_CALLS[target.action]
  const targetObjectId = normalizeSuiAddress(
    'entityObjectId' in target ? target.entityObjectId : target.manifestId,
  )
  const actionCalls: MoveCallData[] = []
  const frameCalls = new Map<string, number>()
  let actingCharacter: string | undefined

  for (const command of data.commands) {
    const moveCall = command.MoveCall
    if (!moveCall) {
      fail(
        `The sponsored entity transaction contains a ${command.$kind} command`,
      )
    }
    const pkg = normalizeSuiAddress(moveCall.package)
    const name = `${moveCall.module}::${moveCall.function}`
    const isWorldCall = allowed.has(pkg)
    const isAllowedFrameworkCall =
      FRAMEWORK_PACKAGES.has(pkg) && ENTITY_FRAMEWORK_CALL_ALLOWLIST.has(name)
    if (!isWorldCall && !isAllowedFrameworkCall) {
      fail(
        `The sponsored entity transaction calls ${moveCall.package}::${name}, which is not a world package`,
      )
    }
    const isActionCall =
      isWorldCall &&
      moveCall.module === actionCall.module &&
      actionCall.functions.includes(moveCall.function)
    if (isActionCall) {
      actionCalls.push(moveCall)
    } else if (!isAllowedFrameworkCall && !REQUEST_FRAME_CALLS.has(name)) {
      fail(`The sponsored ${target.action} transaction also calls ${name}`)
    }
    const isFrameCall = !isActionCall && REQUEST_FRAME_CALLS.has(name)
    if (isFrameCall) {
      const key = frameCallKey(name)
      frameCalls.set(key, (frameCalls.get(key) ?? 0) + 1)
    }

    moveCall.arguments.forEach((argument, index) => {
      if (argument.$kind !== 'Input') return
      const object = data.inputs[argument.Input]?.Object

      // A frame call only takes the caller's owned objects where the gateway
      // passes them.
      if (
        isFrameCall &&
        (object?.ImmOrOwnedObject || object?.Receiving) &&
        !FRAME_OWNED_ARGUMENTS.has(`${name}#${index}`)
      ) {
        fail(
          `The sponsored ${target.action} transaction passes an owned object to ${name}`,
        )
      }

      // Only the requested object, and the caller's character where the
      // gateway passes it, may be changed.
      const shared = object?.SharedObject
      if (!shared?.mutable) return
      const objectId = normalizeSuiAddress(shared.objectId)
      if (objectId === targetObjectId) return
      if (ACTING_CHARACTER_ARGUMENTS.has(`${name}#${index}`)) {
        actingCharacter ??= objectId
        if (objectId === actingCharacter) return
        fail(
          `The sponsored ${target.action} transaction passes ${shared.objectId} as the caller's character, but ${actingCharacter} was already passed as it`,
        )
      }
      fail(
        `The sponsored ${target.action} transaction changes ${shared.objectId}, which is not the requested object`,
      )
    })
  }

  // The gateway wraps an action in each frame call at most once, and every
  // borrowed access is returned.
  for (const [key, count] of frameCalls) {
    if (count > 1) {
      fail(
        `The sponsored ${target.action} transaction calls ${key} ${count} times`,
      )
    }
  }
  if (
    (frameCalls.get('entity::borrow_access') ?? 0) !==
    (frameCalls.get('entity::return_access') ?? 0)
  ) {
    fail(
      `The sponsored ${target.action} transaction does not return the access it borrows`,
    )
  }

  const [call, ...rest] = actionCalls
  if (
    !call ||
    rest.length > 0 ||
    sharedObjectIdAt(data, call.arguments[actionCall.objectArgument]) !==
      targetObjectId
  ) {
    fail(
      `Expected a single world ${actionCall.module}::${actionCall.functions.join('/')} call on the requested object in the sponsored transaction`,
    )
  }
  verifyActionValues(data, call, target)

  if (requiresAcknowledgement(reviewTransaction(data))) {
    fail('The sponsored entity transaction contains a dangerous command')
  }
}

/**
 * Decodes gateway-prepared transaction bytes and checks they do what was
 * requested before the user signs them:
 *
 * - the sender is the signing account, and a different account (the sponsor)
 *   owns gas;
 * - an address alias transaction is a single `0x2::address_alias::enable` or
 *   `add` call, and `add` registers exactly the requested address;
 * - a manifest creation is a single world `manifest::new` call for the
 *   requested name whose cap is transferred to the sender;
 * - an entity action is only Move calls, into the tenant's world packages
 *   (plus any allow-listed `0x1`/`0x2` functions, currently none):
 *   - exactly one performs the requested action (e.g. `metadata::edit`,
 *     `access::attach_manifest`) on the requested entity (or, for character
 *     changes, manifest) with the requested values;
 *   - the others only borrow, authorize and complete the request;
 *   - no shared object is changed but that one and, where the gateway passes
 *     it, the caller's character;
 *   - nothing raises a danger-class finding from `reviewTransaction` (no
 *     transfers, publishes, alias changes or asset-moving framework calls).
 *
 * Returns the decoded sender, gas owner and (for `add`) alias address so the
 * wallet can show them. Throws `SponsoredTransactionError` with code
 * `verification_failed` otherwise.
 */
export function verifySponsoredTransactionBytes(
  bcsDataB64Bytes: string,
  { sender, expectation }: VerifySponsoredTransactionParams,
): VerifiedSponsoredTransaction {
  const data = decode(bcsDataB64Bytes)

  if (
    !data.sender ||
    normalizeSuiAddress(data.sender) !== normalizeSuiAddress(sender)
  ) {
    fail('The sponsored transaction sender is not the signing account')
  }
  const gasOwner = data.gasData.owner
  if (
    !gasOwner ||
    normalizeSuiAddress(gasOwner) === normalizeSuiAddress(data.sender)
  ) {
    fail('The sponsored transaction is not paid for by a sponsor')
  }

  if (expectation.kind === 'address-alias') {
    const aliasAddress = verifyAliasTransaction(data, expectation.request)
    return {
      sender: data.sender,
      gasOwner,
      ...(aliasAddress !== undefined ? { aliasAddress } : {}),
    }
  }

  if (expectation.kind === 'manifest-create') {
    verifyManifestCreateTransaction(data, data.sender, expectation)
    return { sender: data.sender, gasOwner }
  }

  verifyEntityTransaction(data, expectation)
  return { sender: data.sender, gasOwner }
}
