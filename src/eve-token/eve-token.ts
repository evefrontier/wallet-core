import { normalizeStructTag } from '@mysten/sui/utils'
import { EVE_PACKAGE_ID_BY_TENANT, TenantId } from '#src/tenant'

/** @category Constants */
export const EVE_COIN_TYPE_SUFFIX = '::EVE::EVE'

/**
 * Returns the EVE token coin type for the given tenant.
 * Format: `{packageId}::EVE::EVE` (Sui Move type used by RPC/GraphQL).
 * @param tenantId - The tenant identifier (e.g., TenantId.UTOPIA, TenantId.STILLNESS)
 * @returns The fully qualified EVE coin type string
 */
export function getEveCoinType(tenantId: TenantId): string {
  return `${EVE_PACKAGE_ID_BY_TENANT[tenantId]}${EVE_COIN_TYPE_SUFFIX}`
}

function normalizeCoinType(coinType: string): string | null {
  try {
    return normalizeStructTag(coinType)
  } catch {
    return null
  }
}

const KNOWN_EVE_COIN_TYPES = new Set(
  Object.values(TenantId).map((tenantId) =>
    normalizeStructTag(getEveCoinType(tenantId)),
  ),
)

/**
 * Returns true when the coin type is the EVE token.
 *
 * With `tenantId`, only that tenant's EVE type matches. Pass it wherever the
 * answer is shown to a user (approval screens, balance labels): without it,
 * every tenant's EVE matches, so a test or staging EVE coin would read as EVE
 * in a live wallet. Coin types are compared in normalized form, so short or
 * non-canonical spellings of the same type match.
 */
export function isEveCoinType(coinType: string, tenantId?: TenantId): boolean {
  const normalized = normalizeCoinType(coinType)
  if (!normalized) return false
  if (tenantId !== undefined) {
    return normalized === normalizeStructTag(getEveCoinType(tenantId))
  }
  return KNOWN_EVE_COIN_TYPES.has(normalized)
}
