/**
 * One-time alias-key provisioning and acknowledgement-gated registration
 * (`0x2::address_alias`).
 *
 * @experimental This module's API has not been architecturally agreed on and
 * may change or be removed without a major version bump.
 *
 * `generateAliasKey` mints a fresh client-only keypair for the user to record
 * once (mnemonic + private key). wallet-core keeps no reference to it — keeping
 * the material out of storage is the consumer's responsibility. Once the user
 * acknowledges they have saved it, `registerAcknowledgedAlias` registers the
 * key's address on-chain as an alias of the zkLogin account, which unblocks
 * signing. Pass a `sponsor` to have the gateway pay the gas for the account's
 * first alias.
 */

import type { ClientWithCoreApi } from '@mysten/sui/client'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { fromBase64, normalizeSuiAddress } from '@mysten/sui/utils'
import { generateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import {
  type AddressAliasRequest,
  executeSponsoredTransaction,
  fetchUnsignedAddressAliasTransaction,
  type SponsoredTransactionApiContext,
} from '#src/sponsored-transaction'
import type { AddressAliasesInfo } from './config'
import type { LedgerProvisionedAlias } from './provision-ledger'
import type { PasskeyProvisionedAlias } from './provision-passkey'
import { addressAliasesObjectId, getAddressAliases } from './query'
import {
  addAddressAliasTxBytes,
  executeAddressAliasTx,
  executeEnableAddressAliasTx,
  type TransactionBytesSigner,
} from './transaction'
import { validateNewAddressAlias } from './validation'

/** Delays (ms) between re-read attempts when recovering from an enable race. */
const ENABLE_RACE_REREAD_DELAYS_MS = [500, 1000, 1500]

/**
 * Re-reads the `AddressAliasesInfo`, retrying a few times with short
 * delays to ride out read-after-write lag on the indexer/read path.
 */
async function retryForAddressAliasesInfo(
  read: () => Promise<AddressAliasesInfo>,
): Promise<AddressAliasesInfo> {
  for (const delayMs of ENABLE_RACE_REREAD_DELAYS_MS) {
    const info = await read()
    if (info.objectId) {
      return info
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
  return await read()
}

/** Default BIP39 entropy strength in bits (24-word mnemonic). */
const MNEMONIC_STRENGTH_BITS = 256

/**
 * A freshly generated client-only alias key. Display it to the user once and
 * never persist it: `mnemonic` and `privateKey` are two representations of the
 * same key, and `address` is the value registered on-chain as the alias.
 *
 * Both secrets are JavaScript strings, which are immutable and cannot be wiped
 * from memory. Drop every reference as soon as the user has saved them (clear
 * UI state, avoid logging or copying them into long-lived stores) so they can
 * be garbage-collected.
 */
export interface GeneratedAliasKey {
  /** BIP39 mnemonic (24 words) — the recovery phrase to display once. */
  mnemonic: string
  /** Bech32 `suiprivkey1…` secret key derived from the mnemonic. */
  privateKey: string
  /** The Sui address to register as an alias. */
  address: string
}

/**
 * Generates a new client-only alias keypair. The returned material is the only
 * copy — wallet-core retains no reference. Show it to the user once, capture
 * their acknowledgement, then register {@link GeneratedAliasKey.address} with
 * {@link registerAcknowledgedAlias}.
 */
export function generateAliasKey(): GeneratedAliasKey {
  const mnemonic = generateMnemonic(wordlist, MNEMONIC_STRENGTH_BITS)
  const keypair = Ed25519Keypair.deriveKeypair(mnemonic)
  return {
    mnemonic,
    privateKey: keypair.getSecretKey(),
    address: keypair.toSuiAddress(),
  }
}

/** Which key backs a provisioned alias. */
export type AliasSource = 'generated' | 'passkey' | 'ledger'

/**
 * A generated-mnemonic alias in the common {@link ProvisionedAlias} shape.
 * Displayed once, never persisted.
 */
export interface GeneratedProvisionedAlias extends GeneratedAliasKey {
  source: 'generated'
}

/**
 * The result of provisioning an alias by any source, discriminated on `source`.
 * Every variant carries an `address` to register on-chain with
 * {@link registerAcknowledgedAlias}; the remaining fields are the
 * source-specific material needed to reconstruct the signer for recovery.
 */
export type ProvisionedAlias =
  | GeneratedProvisionedAlias
  | PasskeyProvisionedAlias
  | LedgerProvisionedAlias

/**
 * Generates a mnemonic-backed alias in the unified {@link ProvisionedAlias}
 * shape — the fallback source when neither a passkey nor a Ledger is available.
 * Thin wrapper over {@link generateAliasKey}; the same "display once, never
 * persist" rule applies.
 */
export function provisionGeneratedAlias(): GeneratedProvisionedAlias {
  return { source: 'generated', ...generateAliasKey() }
}

/**
 * Thrown when {@link registerAcknowledgedAlias} is called without the user
 * having acknowledged that they saved the alias key. Acknowledgement gates
 * on-chain registration so an alias is never registered for a key the user
 * cannot recover.
 */
export class AliasAcknowledgementRequiredError extends Error {
  readonly code = 'alias_acknowledgement_required'

  constructor() {
    super(
      'Alias registration requires the user to acknowledge they saved the alias key.',
    )
    this.name = 'AliasAcknowledgementRequiredError'
  }
}

/**
 * Thrown when {@link registerAcknowledgedAlias} is given a `sponsor` for an
 * account that already has an alias other than its owner. Only the first alias
 * is sponsored; register further aliases without a sponsor.
 */
export class AliasSponsorshipNotEligibleError extends Error {
  readonly code = 'alias_sponsorship_not_eligible'

  constructor() {
    super('Only the first address alias of an account is sponsored.')
    this.name = 'AliasSponsorshipNotEligibleError'
  }
}

// Throws unless the account has no alias besides its owner.
function assertSponsorshipEligible(aliases: string[], owner: string): void {
  const self = normalizeSuiAddress(owner)
  if (aliases.some((alias) => normalizeSuiAddress(alias) !== self)) {
    throw new AliasSponsorshipNotEligibleError()
  }
}

// Prepares the alias transaction on the gateway, signs it and has the gateway
// execute it. `expectedSender` makes wallet-core verify the bytes before the
// owner signs them.
async function executeSponsoredAliasTx(
  request: AddressAliasRequest,
  owner: string,
  signer: TransactionBytesSigner,
  sponsor: SponsoredTransactionApiContext,
): Promise<string> {
  const context = { ...sponsor, expectedSender: owner }
  const { bcsDataB64Bytes, preparationId } =
    await fetchUnsignedAddressAliasTransaction(request, context)
  const { signature } = await signer.signTransaction(
    fromBase64(bcsDataB64Bytes),
  )
  const { digest } = await executeSponsoredTransaction(
    { preparationId, userSignatureB64Bytes: signature },
    context,
  )
  return digest
}

export interface RegisterAcknowledgedAliasParams {
  suiClient: ClientWithCoreApi
  /** The zkLogin owner address; the sender of the enable/add transactions. */
  owner: string
  /** The zkLogin signer authorizing the enable/add transactions. */
  signer: TransactionBytesSigner
  /** The alias address to register (from {@link generateAliasKey}). */
  aliasAddress: string
  /**
   * Must be `true`: the user has acknowledged saving the alias key. This is a
   * caller-supplied boolean, not proof: set it only from an explicit user
   * action (a checkbox or confirmation step), never by default.
   */
  acknowledged: boolean
  /**
   * Pre-read aliases info. When omitted it is fetched via `getAddressAliases`.
   * Pass it to avoid a redundant read when the caller already has it.
   */
  info?: Awaited<ReturnType<typeof getAddressAliases>>
  /** Overrides the default address-alias gas budget for both transactions. */
  gasBudget?: number
  /**
   * API gateway context. When set, the gateway pays the gas for `enable` and
   * `add`, and `gasBudget` is ignored. Only an account with no alias besides
   * its owner is sponsored; otherwise this throws
   * {@link AliasSponsorshipNotEligibleError} before anything is sent.
   */
  sponsor?: SponsoredTransactionApiContext
}

/** Digests produced by {@link registerAcknowledgedAlias}. */
export interface RegisterAcknowledgedAliasResult {
  /** Digest of the `enable` transaction, when the object had to be minted. */
  enableDigest?: string
  /** Digest of the `add` transaction that registered the alias. */
  addDigest: string
}

/**
 * Registers `aliasAddress` as an on-chain alias of `owner`, gated on user
 * acknowledgement.
 *
 * Mints the owner's `AddressAliases` object first when it does not exist yet
 * (enable and add cannot share one PTB). The object id is derived from the
 * owner, so `add` targets it without reading it back after `enable`. Throws
 * {@link AliasAcknowledgementRequiredError} when not acknowledged, or a
 * validation error when the alias address is invalid, self, a duplicate, or
 * over the maximum.
 *
 * Safe to retry: if a prior call minted the object but failed before `add`, a
 * subsequent call re-reads `enabled: true`, skips `enable`, and only runs `add`.
 *
 * Also safe under a genuine race: if a concurrent caller's `enable` wins
 * (observed on devnet as a shared-object version-contention rejection on
 * `AddressAliasState`, not an on-chain `EAliasAlreadyExists` abort), this
 * re-reads live state before giving up and proceeds to `add` once the object
 * is confirmed to exist. With a `sponsor`, the gateway's 409 for an account
 * that already has aliasing enabled takes the same path.
 */
export async function registerAcknowledgedAlias({
  suiClient,
  owner,
  signer,
  aliasAddress,
  acknowledged,
  info,
  gasBudget,
  sponsor,
}: RegisterAcknowledgedAliasParams): Promise<RegisterAcknowledgedAliasResult> {
  if (acknowledged !== true) {
    throw new AliasAcknowledgementRequiredError()
  }

  const aliasesInfo = info ?? (await getAddressAliases(suiClient, owner))

  const validationError = validateNewAddressAlias({
    addressAlias: aliasAddress,
    existing: aliasesInfo.addressAliases,
    owner,
  })
  if (validationError) {
    throw new Error(validationError)
  }

  // Validation passed, so the address is well-formed; normalize it to the full
  // 32-byte form (also stripping any surrounding whitespace) before it reaches
  // the transaction builder or the self comparison.
  const normalizedAlias = normalizeSuiAddress(aliasAddress.trim())
  if (normalizedAlias === normalizeSuiAddress(owner)) {
    throw new Error('Cannot register the owner address as its own alias')
  }
  if (sponsor) {
    assertSponsorshipEligible(aliasesInfo.addressAliases, owner)
  }

  let enableDigest: string | undefined
  // The object id is derived from the owner, so it is known before `enable`
  // mints the object and needs no read after it.
  const aliasesObjectId = addressAliasesObjectId(owner)
  if (!aliasesInfo.enabled) {
    try {
      enableDigest = sponsor
        ? await executeSponsoredAliasTx(
            { action: 'enable' },
            owner,
            signer,
            sponsor,
          )
        : (
            await executeEnableAddressAliasTx({
              suiClient,
              sender: owner,
              signer,
              gasBudget,
            })
          ).digest

      // Wait for the minted object to propagate so the `add` transaction below
      // can resolve it as an input.
      await suiClient.core.waitForTransaction({ digest: enableDigest })
    } catch (enableError) {
      // A concurrent caller (e.g. EVE Vault and the game client registering
      // at the same time) can win the race for the shared `AddressAliasState`
      // object at `0xa`, causing our `enable` to be rejected at the RPC/
      // consensus level (object version contention) rather than failing with
      // an on-chain `EAliasAlreadyExists` abort. Re-read live state before
      // giving up: if the object now exists, someone else's `enable` landed.
      // Revalidate the full alias list before `add`, since the other caller
      // may already have added this alias or filled the available capacity.
      // The read path can lag shortly behind a very recent write, so retry the
      // re-read a few times before concluding the object genuinely does not
      // exist.
      const addressAliasInfo = await retryForAddressAliasesInfo(() =>
        getAddressAliases(suiClient, owner),
      )
      if (!addressAliasInfo.enabled) {
        throw enableError
      }
      const validationError = validateNewAddressAlias({
        addressAlias: aliasAddress,
        existing: addressAliasInfo.addressAliases,
        owner,
      })
      if (validationError) {
        throw new Error(validationError)
      }
      if (sponsor) {
        assertSponsorshipEligible(addressAliasInfo.addressAliases, owner)
      }
    }
  }

  const addDigest = sponsor
    ? await executeSponsoredAliasTx(
        { action: 'add', personalAccessKeyAddress: normalizedAlias },
        owner,
        signer,
        sponsor,
      )
    : await executeAddressAliasTx({
        suiClient,
        sender: owner,
        signer,
        buildBytes: (sender, client) =>
          addAddressAliasTxBytes(
            sender,
            aliasesObjectId,
            normalizedAlias,
            client,
            gasBudget,
          ),
      })

  return enableDigest === undefined
    ? { addDigest }
    : { enableDigest, addDigest }
}
