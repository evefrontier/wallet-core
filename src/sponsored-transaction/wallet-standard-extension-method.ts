import type { SponsoredTransactionActions } from './actions'

/** Display fields for an entity. An edit replaces all three; send `''` to clear one. */
export interface SponsoredTransactionMetadata {
  name: string
  description: string
  url: string
}

interface SponsoredTransactionBase {
  /** In-game entity id (`EntityKey.id`), uint64 decimal string; the tenant comes from the token. */
  entityId: string
}

export interface UpdateMetadataInput extends SponsoredTransactionBase {
  txAction: SponsoredTransactionActions.UPDATE_METADATA
  metadata: SponsoredTransactionMetadata
}

export interface SetPowerGridInput extends SponsoredTransactionBase {
  txAction: SponsoredTransactionActions.SET_POWER_GRID
  /** Switch the entity's power grid on (`true`) or off (`false`). */
  on: boolean
}

/**
 * Creates an empty manifest whose cap goes to the signer, who becomes its
 * author. The new manifest's id is in the `ManifestCreated` event of the
 * executed transaction.
 */
export interface ManifestCreateInput {
  txAction: SponsoredTransactionActions.MANIFEST_CREATE
  /** Name of the new manifest: non-empty, at most 64 UTF-8 bytes. */
  name: string
}

/**
 * Makes a manifest the main manifest of an entity the signer owns, replacing
 * any other. The signer must be the manifest's author or on it.
 */
export interface ManifestAttachInput extends SponsoredTransactionBase {
  txAction: SponsoredTransactionActions.MANIFEST_ATTACH
  /** Object id of the manifest (0x-prefixed Sui address). */
  manifestId: string
}

/**
 * Removes the main manifest of an entity the signer owns; the rules of its
 * policy stay. An entity without a main manifest gets a transaction too.
 */
export interface ManifestDetachInput extends SponsoredTransactionBase {
  txAction: SponsoredTransactionActions.MANIFEST_DETACH
}

interface ManifestCharactersInputBase {
  /** Object id of the manifest (0x-prefixed Sui address). */
  manifestId: string
  /** Characters to add or remove, by item id (positive uint32). */
  characterIds: readonly number[]
}

export interface ManifestAddCharactersInput
  extends ManifestCharactersInputBase {
  txAction: SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS
}

export interface ManifestRemoveCharactersInput
  extends ManifestCharactersInputBase {
  txAction: SponsoredTransactionActions.MANIFEST_REMOVE_CHARACTERS
}

export type SponsoredTransactionInput =
  | UpdateMetadataInput
  | SetPowerGridInput
  | ManifestCreateInput
  | ManifestAttachInput
  | ManifestDetachInput
  | ManifestAddCharactersInput
  | ManifestRemoveCharactersInput

export type SponsoredTransactionOutput = {
  /** The transaction digest */
  digest: string
  /** On-chain execution status reported by the gateway (e.g. `success`). */
  executionStatus: string
  /** Error message when the on-chain execution failed; absent on success. */
  executionErrorMessage?: string
}

export type SponsoredTransactionMethod = (
  input: SponsoredTransactionInput,
) => Promise<SponsoredTransactionOutput>
