import { bcs } from '@mysten/sui/bcs'
import { Transaction } from '@mysten/sui/transactions'
import { normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import { isAddressAliasCall } from '#src/address-alias'
import { requiresAcknowledgement, reviewTransaction } from '#src/transaction'
import type { AddressAliasRequest } from './http'
import { SponsoredTransactionError } from './http'

const SUI_FRAMEWORK = normalizeSuiAddress('0x2')

/** What a gateway-prepared transaction is expected to do. */
export type SponsoredTransactionExpectation =
  /** An entity action (`update-metadata`, `set-power-grid`). */
  | { kind: 'entity-action' }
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

/**
 * Decodes gateway-prepared transaction bytes and checks they do what was
 * requested before the user signs them:
 *
 * - the sender is the signing account, and a different account (the sponsor)
 *   owns gas;
 * - an address alias transaction is a single `0x2::address_alias::enable` or
 *   `add` call, and `add` registers exactly the requested address;
 * - an entity action raises no danger-class finding from `reviewTransaction`
 *   (no transfers, publishes, alias changes or asset-moving framework calls).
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

  if (requiresAcknowledgement(reviewTransaction(data))) {
    fail('The sponsored entity transaction contains a dangerous command')
  }
  return { sender: data.sender, gasOwner }
}
