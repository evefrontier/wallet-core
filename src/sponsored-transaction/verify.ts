import { bcs } from '@mysten/sui/bcs'
import { type Argument, Transaction } from '@mysten/sui/transactions'
import { normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import { isAddressAliasCall } from '#src/address-alias'
import { getTenantWorldPackageIds, type TenantId } from '#src/tenant'
import { requiresAcknowledgement, reviewTransaction } from '#src/transaction'
import type { AddressAliasRequest } from './http'
import { SponsoredTransactionError } from './http'

const SUI_FRAMEWORK = normalizeSuiAddress('0x2')
const FRAMEWORK_PACKAGES = new Set([normalizeSuiAddress('0x1'), SUI_FRAMEWORK])

/**
 * `module::function` names in `0x1`/`0x2` that an entity action may call
 * besides its world packages. An allow list, not a deny list: the framework
 * has many functions that send assets away (`sui::transfer`,
 * `coin::send_funds`, kiosk listings, ...), and a deny list misses some.
 * Empty until a gateway-built entity transaction is seen to need one; add the
 * exact function here when it does.
 */
const ENTITY_FRAMEWORK_CALL_ALLOWLIST: ReadonlySet<string> = new Set<string>()

/** What a gateway-prepared transaction is expected to do. */
export type SponsoredTransactionExpectation =
  /**
   * An entity action (`update-metadata`, `set-power-grid`, manifest detach
   * and character changes). Every MoveCall must target one of the
   * tenant's world packages: those the MVR cache knows for `tenantId` plus
   * any in `worldPackageIds`. Pass `worldPackageIds` for tenants whose tier
   * the cache does not cover yet; with no known ids, verification fails.
   */
  | {
      kind: 'entity-action'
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
  /**
   * A manifest attach: an `entity-action` that also makes exactly one world
   * `access::attach_manifest` or `attach_listed_manifest` call, and passes it
   * the manifest `manifestId`. The entity it attaches to is not checked.
   */
  | {
      kind: 'manifest-attach'
      manifestId: string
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

/** The access functions that attach a manifest; both take it as argument 1. */
const ATTACH_MANIFEST_FUNCTIONS = new Set([
  'attach_manifest',
  'attach_listed_manifest',
])

function verifyManifestAttachTransaction(
  data: ReturnType<typeof decode>,
  expectation: Extract<
    SponsoredTransactionExpectation,
    { kind: 'manifest-attach' }
  >,
): void {
  verifyEntityTransaction(data, expectation)

  const manifestId = normalizeSuiAddress(expectation.manifestId)
  const attaches = data.commands.flatMap((command) => {
    const moveCall = command.MoveCall
    return moveCall?.module === 'access' &&
      ATTACH_MANIFEST_FUNCTIONS.has(moveCall.function)
      ? [moveCall]
      : []
  })
  const [attach, ...rest] = attaches
  const manifestArgument = attach?.arguments[1]
  const manifestObjectId =
    manifestArgument?.$kind === 'Input'
      ? data.inputs[manifestArgument.Input]?.Object?.SharedObject?.objectId
      : undefined
  if (
    rest.length > 0 ||
    manifestObjectId === undefined ||
    normalizeSuiAddress(manifestObjectId) !== manifestId
  ) {
    fail(
      'Expected a single world access::attach_manifest call for the requested manifest in the sponsored transaction',
    )
  }
}

function verifyEntityTransaction(
  data: ReturnType<typeof decode>,
  expectation: {
    tenantId?: TenantId
    worldPackageIds?: readonly string[]
  },
): void {
  const allowed = allowedWorldPackages(expectation)

  for (const command of data.commands) {
    const moveCall = command.MoveCall
    if (!moveCall) continue
    const pkg = normalizeSuiAddress(moveCall.package)
    if (allowed.has(pkg)) continue
    const isAllowedFrameworkCall =
      FRAMEWORK_PACKAGES.has(pkg) &&
      ENTITY_FRAMEWORK_CALL_ALLOWLIST.has(
        `${moveCall.module}::${moveCall.function}`,
      )
    if (!isAllowedFrameworkCall) {
      fail(
        `The sponsored entity transaction calls ${moveCall.package}::${moveCall.module}::${moveCall.function}, which is not a world package`,
      )
    }
  }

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
 * - a manifest attach is an entity action with a single world
 *   `access::attach_manifest` or `attach_listed_manifest` call that passes
 *   the requested manifest (the entity is not checked);
 * - an entity action calls only the tenant's world packages (plus any
 *   allow-listed `0x1`/`0x2` functions, currently none) and raises no
 *   danger-class finding from
 *   `reviewTransaction` (no transfers, publishes, alias changes or
 *   asset-moving framework calls).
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

  if (expectation.kind === 'manifest-attach') {
    verifyManifestAttachTransaction(data, expectation)
    return { sender: data.sender, gasOwner }
  }

  verifyEntityTransaction(data, expectation)
  return { sender: data.sender, gasOwner }
}
