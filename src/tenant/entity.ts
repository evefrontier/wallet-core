import { bcs } from '@mysten/sui/bcs'
import { deriveObjectID } from '@mysten/sui/utils'
import { OBJECT_REGISTRY_IDS } from './mvr/objectRegistry.generated'
import { getWorldType, TENANT_CONFIG, type TenantId } from './tenants'

/** BCS of the world `entity_key::EntityKey { id: u64, tenant: String }`. */
const EntityKeyBcs = bcs.struct('EntityKey', {
  id: bcs.u64(),
  tenant: bcs.string(),
})

/**
 * What deriving a world entity's object id needs: the world `ObjectRegistry`
 * shared object and the type-origin tag of `entity_key::EntityKey`.
 * @category Utilities
 */
export interface EntityDerivation {
  objectRegistryId: string
  entityKeyType: string
}

/**
 * The object id of a world entity (a creation, character, ...) from its
 * in-game item id, as the world derives it:
 * `derived_object(ObjectRegistry, EntityKey { id, tenant })`.
 * @category Utilities
 */
export const deriveEntityObjectId = (
  tenant: string,
  itemId: bigint | number | string,
  derivation: EntityDerivation,
): string =>
  deriveObjectID(
    derivation.objectRegistryId,
    derivation.entityKeyType,
    EntityKeyBcs.serialize({ id: BigInt(itemId), tenant }).toBytes(),
  )

/**
 * The entity derivation for a tenant's world tier, from the embedded MVR cache
 * and the generated ObjectRegistry ids, or `undefined` when the tier is not
 * covered (today: `uat`, `ptu` and `live`). Regenerate both with
 * `bun run gen:mvr`.
 * @category Utilities
 */
export const getTenantEntityDerivation = (
  tenant: TenantId,
): EntityDerivation | undefined => {
  const tier = TENANT_CONFIG[tenant].worldTier
  const objectRegistryId = OBJECT_REGISTRY_IDS[tier]
  if (objectRegistryId === undefined) return undefined
  let entityKeyType: string
  try {
    entityKeyType = getWorldType(tier, 'core::entity_key::EntityKey')
  } catch {
    return undefined
  }
  return { objectRegistryId, entityKeyType }
}
