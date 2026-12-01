/**
 * Alias-enforced signer wrapper (`0x2::address_alias`).
 *
 * `createAliasEnforcedSigner` wraps a zkLogin (or any Mysten) signer so that
 * signing is blocked until the owner has an enforceable address alias. The
 * wrapper delegates the actual signing to the inner signer — so zkLogin
 * signature wrapping is preserved — and only interposes an enforcement check.
 *
 * The alias-setup transaction itself is exempt (see `allowAliasSetupBypass`),
 * so the very first alias can be registered while the account still has none.
 */

import type { ClientWithCoreApi } from '@mysten/sui/client'
import type {
  IntentScope,
  PublicKey,
  SignatureScheme,
  SignatureWithBytes,
  Signer,
} from '@mysten/sui/cryptography'
import { Transaction } from '@mysten/sui/transactions'
import { normalizeSuiAddress } from '@mysten/sui/utils'
import {
  AliasEnforcementError,
  type AliasEnforcementStatus,
  checkAliasEnforcement,
} from './enforcement'
import { isAddressAliasCall } from './risk'

/** Intent scope used when signing a transaction (vs. a personal message). */
const TRANSACTION_DATA_INTENT: IntentScope = 'TransactionData'
const PERSONAL_MESSAGE_INTENT: IntentScope = 'PersonalMessage'

/** The only address-alias functions an alias-setup transaction may call. */
const ALIAS_SETUP_FUNCTIONS = new Set(['enable', 'add'])

/**
 * The signing surface the wrapper delegates to. The Mysten `Signer` base class
 * — and therefore every `ZK*` signer from the `./crypto` entrypoint — satisfies
 * this shape.
 */
export type EnforceableSigner = Pick<
  Signer,
  | 'sign'
  | 'signWithIntent'
  | 'signTransaction'
  | 'signPersonalMessage'
  | 'toSuiAddress'
  | 'getPublicKey'
  | 'getKeyScheme'
>

export interface AliasEnforcedSignerConfig {
  /** The underlying signer whose signatures are gated (e.g. a `ZKEd25519Keypair`). */
  signer: EnforceableSigner
  /** The zkLogin owner address whose alias state is enforced. */
  owner: string
  /**
   * Resolves the current enforcement status. Called before each guarded sign.
   * Use {@link createOnChainStatusResolver} for the default on-chain read, and
   * wrap it with your own memoization to avoid a network round-trip per sign.
   */
  resolveStatus: () => Promise<AliasEnforcementStatus>
  /**
   * When true (default), transactions containing an address-alias MoveCall
   * bypass enforcement so the first alias can be registered. Personal
   * messages are never enforced — they don't move assets on-chain, so alias
   * policy doesn't apply to them.
   */
  allowAliasSetupBypass?: boolean
}

/**
 * Builds a resolver that reads on-chain alias state for `owner`. The returned
 * function performs a network read on every call; callers that sign frequently
 * should memoize it and invalidate the cache after registering an alias.
 */
export function createOnChainStatusResolver(
  client: ClientWithCoreApi,
  owner: string,
): () => Promise<AliasEnforcementStatus> {
  return () => checkAliasEnforcement(client, owner)
}

/**
 * True when decoded transaction bytes are an alias-setup transaction for
 * `owner`: every command (at least one) is an `address_alias::enable` or
 * `address_alias::add` MoveCall, the sender is `owner`, and gas is paid by
 * `owner` (an unset gas owner defaults to the sender).
 *
 * Requiring *every* command to qualify keeps a caller from bundling an alias
 * call with asset-moving commands to slip the whole PTB past enforcement.
 * Limiting the functions keeps `remove` (or any other function in the module)
 * from riding the exemption, and pinning sender and gas owner keeps the
 * exemption from signing someone else's transaction. The `enable`/`add`
 * transactions this library builds each contain a single qualifying MoveCall.
 */
function isAliasSetupTransaction(bytes: Uint8Array, owner: string): boolean {
  try {
    const { commands, sender, gasData } = Transaction.from(bytes).getData()
    const normalizedOwner = normalizeSuiAddress(owner)
    const gasOwner = gasData?.owner ?? sender
    return (
      typeof sender === 'string' &&
      normalizeSuiAddress(sender) === normalizedOwner &&
      typeof gasOwner === 'string' &&
      normalizeSuiAddress(gasOwner) === normalizedOwner &&
      commands.length > 0 &&
      commands.every(
        (command) =>
          isAddressAliasCall(command) &&
          ALIAS_SETUP_FUNCTIONS.has(command.MoveCall?.function ?? ''),
      )
    )
  } catch {
    // Undecodable bytes are never treated as an alias-setup exemption.
    return false
  }
}

/**
 * A signer that enforces address-alias policy before delegating to an inner
 * signer. Implements the Mysten `Signer` surface so it drops into
 * `client.core.signAndExecuteTransaction({ signer })` and `executeAddressAliasTx`.
 */
export class AliasEnforcedSigner implements EnforceableSigner {
  readonly #signer: EnforceableSigner
  readonly #owner: string
  readonly #resolveStatus: () => Promise<AliasEnforcementStatus>
  readonly #allowAliasSetupBypass: boolean

  constructor(config: AliasEnforcedSignerConfig) {
    this.#signer = config.signer
    this.#owner = config.owner
    this.#resolveStatus = config.resolveStatus
    this.#allowAliasSetupBypass = config.allowAliasSetupBypass ?? true
  }

  async #assertAllowed(): Promise<void> {
    const status = await this.#resolveStatus()
    if (!status.satisfied) {
      throw new AliasEnforcementError(this.#owner, status)
    }
  }

  /**
   * True when enforcement should be skipped for a transaction-signing call:
   * `allowAliasSetupBypass` is enabled and the bytes decode to an alias-setup
   * transaction. Only transaction-data signing is ever eligible — personal
   * messages are never enforced in the first place.
   */
  #isAliasSetupBypass(bytes: Uint8Array): boolean {
    return (
      this.#allowAliasSetupBypass && isAliasSetupTransaction(bytes, this.#owner)
    )
  }

  /**
   * Raw byte signing, below the intent layer. The bytes carry no intent, so
   * they could be a transaction's intent digest; enforcement therefore always
   * applies here, with no alias-setup exemption. Sign through
   * `signTransaction` or `signWithIntent` to get the exemption and the
   * personal-message pass-through.
   */
  async sign(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    await this.#assertAllowed()
    return this.#signer.sign(bytes)
  }

  /**
   * Guards signing based on intent, then delegates to the inner signer.
   * Only an exact `PersonalMessage` intent skips enforcement, since personal
   * messages don't move assets on-chain. `TransactionData` bypasses
   * enforcement only for alias-setup transactions (see `#isAliasSetupBypass`);
   * every other intent is enforced. A non-string intent is refused.
   *
   * Note: this does not act as a single chokepoint. Because the wrapper
   * delegates to the inner signer's own methods, `signTransaction` and
   * `signPersonalMessage` apply enforcement independently rather than routing
   * through this method.
   */
  async signWithIntent(
    bytes: Uint8Array,
    intent: IntentScope,
  ): Promise<SignatureWithBytes> {
    if (typeof intent !== 'string') {
      throw new TypeError('signWithIntent requires an intent scope string')
    }
    const bypass =
      intent === PERSONAL_MESSAGE_INTENT ||
      (intent === TRANSACTION_DATA_INTENT && this.#isAliasSetupBypass(bytes))

    if (!bypass) {
      await this.#assertAllowed()
    }
    return this.#signer.signWithIntent(bytes, intent)
  }

  async signTransaction(bytes: Uint8Array): Promise<SignatureWithBytes> {
    if (!this.#isAliasSetupBypass(bytes)) {
      await this.#assertAllowed()
    }
    return this.#signer.signTransaction(bytes)
  }

  /**
   * Personal messages never move assets on-chain, so alias policy doesn't
   * apply — this delegates straight through without enforcement.
   */
  signPersonalMessage(
    bytes: Uint8Array,
  ): Promise<{ bytes: string; signature: string }> {
    return this.#signer.signPersonalMessage(bytes)
  }

  toSuiAddress(): string {
    return this.#signer.toSuiAddress()
  }

  getPublicKey(): PublicKey {
    return this.#signer.getPublicKey()
  }

  getKeyScheme(): SignatureScheme {
    return this.#signer.getKeyScheme()
  }
}

/**
 * Wraps a signer so signing is blocked until the owner has an enforceable
 * address alias. See {@link AliasEnforcedSignerConfig}.
 */
export function createAliasEnforcedSigner(
  config: AliasEnforcedSignerConfig,
): AliasEnforcedSigner {
  return new AliasEnforcedSigner(config)
}
