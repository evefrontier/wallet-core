import { TenantId } from '#src/tenant'
import { decodeEveClaims, type EveJwtClaims } from './claims'

/** API tiers accepted in the JWT `tier` claim. @category Constants */
export const VALID_TIERS = ['dev', 'test', 'uat', 'ptu', 'live'] as const

/**
 * Canonical `{tier}`-templated API-gateway host for {@link getApiContext}'s
 * `apiHostTemplate`. No scheme — `getApiContext` prepends `https://`.
 *
 * @category Constants
 */
export const EVE_API_HOST_TEMPLATE = 'api.{tier}.pub.evefrontier.com'

export type ApiTier = (typeof VALID_TIERS)[number]

// Tiers each tenant may use; the first is the default when the token carries
// no tier claim. Binding the tier to the tenant keeps a token for a live tenant
// from being routed (bearer token included) to a lower environment's host.
const TENANT_TIERS: Record<TenantId, readonly ApiTier[]> = {
  [TenantId.STILLNESS]: ['live'],
  [TenantId.LIMINALITY]: ['ptu'],
  [TenantId.PENUMBRA]: ['ptu'],
  [TenantId.UTOPIA]: ['uat'],
  [TenantId.UMBRA]: ['uat'],
  [TenantId.TAUCETI]: ['test', 'dev'],
  [TenantId.TIAKI]: ['test', 'dev'],
  [TenantId.TETRA]: ['test', 'dev'],
  [TenantId.TESSERACT]: ['test', 'dev'],
  [TenantId.TAURUS]: ['test', 'dev'],
  [TenantId.TUNGUSKA]: ['test', 'dev'],
}

function isTenantId(tenant: string): tenant is TenantId {
  return Object.hasOwn(TENANT_TIERS, tenant)
}

/**
 * Resolves the effective API tier for a tenant/claims combination.
 *
 * Each tenant is bound to its tiers: `stillness` is `live`, `liminality`/`penumbra`
 * are `ptu`, `utopia`/`umbra` are `uat`, and the test tenants are `test` (or
 * `dev` when the `tier` claim asks for it). A missing `tier` claim gets the
 * tenant's default; a matching claim is accepted.
 *
 * @throws when the tenant is not a known {@link TenantId}, or the `tier` claim
 * names a tier the tenant may not use.
 */
export function resolveEveTier(
  claims: Pick<EveJwtClaims, 'tenant' | 'tier'>,
): ApiTier {
  if (!isTenantId(claims.tenant)) {
    throw new Error('Unknown tenant claim in token')
  }
  const allowed = TENANT_TIERS[claims.tenant]
  if (!claims.tier) return allowed[0] as ApiTier
  const tier = allowed.find((candidate) => candidate === claims.tier)
  if (!tier) {
    throw new Error('Invalid tier claim in token')
  }
  return tier
}

export interface ApiContext {
  /** Base URL of the Eve Frontier API gateway, e.g. `https://api.test.example.com`. */
  apiBaseUrl: string
  tenant: string
  tier: ApiTier
  /** The decoded, normalized claims the context was derived from. */
  claims: EveJwtClaims
}

export interface GetApiContextOptions {
  /**
   * Host pattern for the API gateway with a literal `{tier}` placeholder,
   * e.g. `api.{tier}.example.com`. Environments front the gateway under
   * different domains, so the host is caller-supplied rather than baked in.
   */
  apiHostTemplate: string
}

/**
 * Derives the Eve Frontier API gateway base URL and tenant from a JWT.
 *
 * Decodes the token without signature verification — use this for URL
 * formation and request routing, not for trust decisions.
 *
 * @throws when the token is malformed, the host template has no `{tier}`
 * placeholder, the tenant is unknown, or the tier claim is not one the tenant
 * may use (see {@link resolveEveTier}).
 */
export function getApiContext(
  token: string,
  options: GetApiContextOptions,
): ApiContext {
  const { apiHostTemplate } = options
  if (!apiHostTemplate.includes('{tier}')) {
    throw new Error('apiHostTemplate must contain a {tier} placeholder')
  }

  const claims = decodeEveClaims(token)
  const tier = resolveEveTier(claims)

  return {
    apiBaseUrl: `https://${apiHostTemplate.replace('{tier}', tier)}`,
    tenant: claims.tenant,
    tier,
    claims,
  }
}
