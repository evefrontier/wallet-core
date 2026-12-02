import { isValidSuiAddress, normalizeSuiAddress } from '@mysten/sui/utils'
import { excludeAddress, includesAddress } from './address'
import { type AddressAliasesInfo, MAX_ADDRESS_ALIASES } from './config'
import { hasEnforceableAlias } from './enforcement'

export type ValidateAddressAliasParams = {
  addressAlias: string
  existing: string[]
}

export type ValidateNewAddressAliasParams = ValidateAddressAliasParams & {
  /**
   * The account the alias is for. When given, the owner's own address is
   * rejected: it provides no key continuity and does not satisfy enforcement.
   */
  owner?: string
}

/**
 * Returns the first blocking error for a candidate address alias, or `null` when
 * it is safe to submit. Pass `owner` so the owner's own address is rejected.
 */
export const validateNewAddressAlias = ({
  addressAlias,
  existing,
  owner,
}: ValidateNewAddressAliasParams): string | null => {
  const trimmed = addressAlias.trim()

  if (!trimmed) {
    return 'Enter an address to add as an address alias'
  }
  if (!isValidSuiAddress(trimmed)) {
    return 'Not a valid Sui address'
  }
  if (
    owner !== undefined &&
    normalizeSuiAddress(trimmed) === normalizeSuiAddress(owner.trim())
  ) {
    return 'Cannot register the owner address as its own alias'
  }
  if (includesAddress(existing, trimmed)) {
    return 'Address is already an address alias'
  }
  if (existing.length >= MAX_ADDRESS_ALIASES) {
    return `Maximum of ${MAX_ADDRESS_ALIASES} address aliases reached`
  }
  return null
}

/**
 * Returns an error when the address is not a current address alias, or `null`
 * when it is safe to remove.
 */
export const validateExistingAddressAlias = ({
  addressAlias,
  existing,
}: ValidateAddressAliasParams): string | null => {
  const trimmed = addressAlias.trim()

  if (!trimmed) {
    return 'Enter an address to remove'
  }
  if (!isValidSuiAddress(trimmed)) {
    return 'Not a valid Sui address'
  }
  if (!includesAddress(existing, trimmed)) {
    return 'Address is not an existing address alias'
  }
  return null
}

export type ValidateAddressAliasRemovalParams = {
  /** Address the caller wants to remove from their aliases. */
  addressAlias: string
  /** Owner of the `AddressAliases` object (the account being protected). */
  owner: string
  /** Current on-chain alias state, the authoritative source of truth. */
  info: AddressAliasesInfo
}

/**
 * Returns the first blocking error for removing an alias, or `null` when it is
 * safe to remove. Runs {@link validateExistingAddressAlias}, then — only when
 * aliasing is enabled — blocks removal that would leave the owner with no alias
 * other than itself (see {@link hasEnforceableAlias}).
 */
export const validateAddressAliasRemoval = ({
  addressAlias,
  owner,
  info,
}: ValidateAddressAliasRemovalParams): string | null => {
  const base = validateExistingAddressAlias({
    addressAlias,
    existing: info.addressAliases,
  })
  if (base) return base

  if (!info.enabled) return null

  const remaining = excludeAddress(info.addressAliases, addressAlias.trim())
  const stillEnforceable = hasEnforceableAlias(
    { ...info, addressAliases: remaining },
    owner,
  )
  if (!stillEnforceable) {
    return 'You can’t remove your last recovery alias. Add another personal access key before removing this one.'
  }
  return null
}
