/**
 * @packageDocumentation
 *
 * Transaction input normalization for wallet approval and signing flows.
 *
 * Wallets receive pending transactions in several shapes: BCS bytes as
 * base64, serialized transaction objects (JSON or already-parsed), and a
 * deprecated comma-separated decimal byte format still emitted by older
 * dapps. `parseTransactionBytes` accepts any of them and produces:
 *
 * - `displayValue` — pretty-printed JSON for approval/review UIs
 * - `reviewValue` — the SDK-restored transaction for programmatic risk review
 *   (e.g. `reviewTransaction`, or `isAddressAliasCall` from the
 *   `./address-alias` entrypoint)
 * - `transactionForSigning` — a string `Transaction.from()` accepts
 *   (normalized base64 for byte inputs, normalized v2 JSON for object and
 *   JSON-string inputs)
 *
 * Review and signing see the same restored transaction. Sign
 * `transactionForSigning` only, and refuse to sign when it is absent: never
 * fall back to the raw pending value, which the SDK may read differently from
 * how it was reviewed.
 *
 * It never throws: uninterpretable input comes back with only
 * `displayValue`, so review UIs can surface it without offering signing.
 *
 * ### Quick example
 *
 * ```ts
 * import { parseTransactionBytes } from '@evefrontier/wallet-core/transaction'
 * import { Transaction } from '@mysten/sui/transactions'
 *
 * const { displayValue, reviewValue, transactionForSigning } =
 *   await parseTransactionBytes(pendingTransaction)
 *
 * if (!transactionForSigning) {
 *   return showUnsignableWarning(displayValue)
 * }
 * const tx = Transaction.from(transactionForSigning)
 * ```
 *
 * ### Simulating the outcome
 *
 * Once a transaction is built, `simulateTransactionOutcome` asks the fullnode
 * for its projected effect on the sender's account — net balance changes, gas,
 * changed objects, and emitted events — shaped for an approval popup. Coin
 * display facts (decimals, symbol, name) are resolved through an injected
 * {@link CoinMetadataResolver}, so this package stays free of any particular
 * metadata source. `classifyBuildFailure` turns an error thrown while
 * building/simulating into a predicted failure, or `null` when the failure is
 * transient and the outcome is unknown.
 *
 * ```ts
 * import {
 *   simulateTransactionOutcome,
 *   classifyBuildFailure,
 * } from '@evefrontier/wallet-core/transaction'
 *
 * try {
 *   const outcome = await simulateTransactionOutcome({
 *     transactionBytes,
 *     sender,
 *     suiClient,
 *     resolveCoinMetadata: (coinType) => myMetadataSource(coinType),
 *   })
 * } catch (err) {
 *   const predicted = classifyBuildFailure(err)
 *   if (!predicted) throw err // simulation unavailable
 * }
 * ```
 */
export {
  CachedCoinMetadataResolver,
  type CachedCoinMetadataResolverOptions,
  COIN_METADATA_CACHE_TTL_MS,
  type CoinMetadataLookup,
  type CoinMetadataLookupClient,
  getKnownCoinMetadata,
  type ResolvedCoinMetadata,
  type ResolvedCoinMetadataResolver,
  SuiCoinMetadataResolver,
} from './coin-metadata'
export {
  type ParseTransactionBytesResult,
  parseTransactionBytes,
} from './parse'
export {
  PREDICTED_FAILURE_ACKNOWLEDGEMENT,
  requiresAcknowledgement,
  reviewTransaction,
  type TransactionRiskFinding,
  type TransactionRiskSeverity,
} from './review'
export {
  type CoinMetadata,
  type CoinMetadataResolver,
  classifyBuildFailure,
  type ObjectChangeKind,
  type SimulatedBalanceChange,
  type SimulatedEvent,
  type SimulatedGas,
  type SimulatedObjectChange,
  simulateTransactionOutcome,
  type TransactionSimulation,
} from './simulate'
