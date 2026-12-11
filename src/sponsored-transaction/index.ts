/**
 * @packageDocumentation
 *
 * Types and helpers for Eve Frontier sponsored transaction flows.
 *
 * ## Usage
 *
 * The sponsored-transaction entrypoint groups together:
 *
 * - `SponsoredTransactionActions`, the entity actions the gateway sponsors
 * - transaction input and output types for the sponsored signing method
 * - `SponsoredTransactionMethod`, the wallet-facing method signature
 * - `fetchUnsignedSponsoredTransaction` / `executeSponsoredTransaction`, the
 *   API gateway calls implementing the prepare → sign → execute flow. The
 *   gateway connection (URL formation, bearer token) is supplied by the
 *   caller via `SponsoredTransactionApiContext`, and the `X-Tenant` header is
 *   read from the token's `tenant` claim; failures throw
 *   `SponsoredTransactionError` for consumers to map to their own error
 *   surface.
 * - `fetchUnsignedAddressAliasTransaction`, the same prepare step for
 *   enabling address aliasing or adding an alias; execute it with
 *   `executeSponsoredTransaction`.
 *
 * These exports are intended to be shared between transaction-building code and
 * wallet feature definitions so both sides agree on payload shape.
 *
 * ### Prepare, sign, execute
 *
 * ```ts
 * const unsigned = await fetchUnsignedSponsoredTransaction(input, apiContext)
 * const { signature } = await keypair.signTransaction(
 *   fromBase64(unsigned.bcsDataB64Bytes),
 * )
 * const { digest } = await executeSponsoredTransaction(
 *   { preparationId: unsigned.preparationId, userSignatureB64Bytes: signature },
 *   apiContext,
 * )
 * ```
 *
 * ### Quick example
 *
 * ```ts
 * import {
 *   SponsoredTransactionActions,
 *   type SponsoredTransactionInput,
 * } from '@evefrontier/wallet-core/sponsored-transaction'
 *
 * const rename: SponsoredTransactionInput = {
 *   txAction: SponsoredTransactionActions.UPDATE_METADATA,
 *   entityId: '42',
 *   metadata: { name: 'My SSU', description: '', url: '' },
 * }
 *
 * const powerOn: SponsoredTransactionInput = {
 *   txAction: SponsoredTransactionActions.SET_POWER_GRID,
 *   entityId: '42',
 *   on: true,
 * }
 *
 * const addCharacters: SponsoredTransactionInput = {
 *   txAction: SponsoredTransactionActions.MANIFEST_ADD_CHARACTERS,
 *   manifestId: '0x5a6b...',
 *   characterIds: [3000010, 3000011],
 * }
 * ```
 *
 * ### Verifying prepared transactions
 *
 * Set `expectedSender` on the `SponsoredTransactionApiContext` and the
 * prepare calls check the returned bytes before handing them back. An entity
 * action must act on the entity whose object id is derived from `entityId`
 * and the token's tenant (and, for character changes, on the requested
 * manifest and the characters derived from `characterIds`), with the
 * requested values. The derivation needs the world `ObjectRegistry` id and
 * `EntityKey` type: built in for tiers the MVR cache covers, otherwise pass
 * `objectRegistryId` and `entityKeyType`, as with `worldPackageIds`. Without
 * them, verification fails.
 *
 * ### Following world upgrades
 *
 * A world contract upgrade gives each world package a new id. Pass a
 * `suiGrpcClient` and verification also accepts any version, older or newer,
 * of the packages the MVR cache pins for the token's tenant, asking the
 * fullnode only when the bytes call a package it does not pin. Any other
 * package is still refused, and a failed or timed-out lookup refuses it too
 * (`onWorldPackageLookupError` reports it). A fresh redeploy still needs a new
 * MVR cache.
 *
 * ### Setting up a manifest
 *
 * The contract shares a new manifest inside the call that creates it, so
 * creating, attaching and filling one are separate transactions, each
 * prepared, signed and executed in turn:
 *
 * 1. `MANIFEST_CREATE` with a `name` (at most 64 UTF-8 bytes); the signer
 *    becomes the author. Read the new manifest's id from the
 *    `ManifestCreated` event of the executed transaction, by its digest.
 * 2. `MANIFEST_ATTACH` with the entity's `entityId` and that `manifestId`.
 * 3. `MANIFEST_ADD_CHARACTERS`, including the owner if they should be on it.
 *
 * `MANIFEST_DETACH` with an `entityId` removes the main manifest again.
 *
 * ```ts
 * const create: SponsoredTransactionInput = {
 *   txAction: SponsoredTransactionActions.MANIFEST_CREATE,
 *   name: 'Corp members',
 * }
 *
 * const attach: SponsoredTransactionInput = {
 *   txAction: SponsoredTransactionActions.MANIFEST_ATTACH,
 *   entityId: '42',
 *   manifestId: '0x5a6b...',
 * }
 * ```
 *
 * The gateway returns rejections as `fetch_failed` with the problem body in
 * `raw`: `httpStatus` 403 when the signer does not own the entity, or is
 * neither the manifest's author nor on it, and 409 when attaching the
 * manifest that is already attached.
 */
export * from './actions'
export * from './http'
export * from './verify'
export * from './wallet-standard-extension-method'
