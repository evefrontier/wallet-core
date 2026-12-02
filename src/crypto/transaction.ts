import type { SuiGrpcClient } from '@mysten/sui/grpc'
import type { Transaction } from '@mysten/sui/transactions'
import { normalizeSuiAddress } from '@mysten/sui/utils'

export type BuildTransactionBytesOptions = {
  /**
   * Keep a sender already set on the transaction instead of overwriting it.
   * A sender that is not `sender` is refused with
   * {@link TransactionSenderMismatchError}: signing a transaction whose sender
   * a dApp chose would make the user the gas payer for someone else's actions.
   */
  setSenderIfNotSet?: boolean
}

/** Thrown when a transaction's sender is not the account that will sign it. */
export class TransactionSenderMismatchError extends Error {
  readonly expectedSender: string
  readonly actualSender: string

  constructor(expectedSender: string, actualSender: string) {
    super(
      `Transaction sender ${actualSender} is not the signing account ${expectedSender}`,
    )
    this.name = 'TransactionSenderMismatchError'
    this.expectedSender = expectedSender
    this.actualSender = actualSender
  }
}

/**
 * Sets the sender on a transaction and builds its BCS transaction bytes.
 *
 * By default the sender is always set to `sender`, replacing any sender the
 * transaction already carries. With `setSenderIfNotSet`, an existing sender is
 * kept only when it is the same account; otherwise this throws
 * {@link TransactionSenderMismatchError} before building.
 *
 * A gas owner other than `sender` is left in place: that is a sponsored
 * transaction, where someone else pays and must also sign.
 */
export async function buildTransactionBytes(
  tx: Transaction,
  sender: string,
  suiClient: SuiGrpcClient,
  options: BuildTransactionBytesOptions = {},
): Promise<Uint8Array> {
  if (options.setSenderIfNotSet === true) {
    const existing = tx.getData().sender
    if (
      existing &&
      normalizeSuiAddress(existing) !== normalizeSuiAddress(sender)
    ) {
      throw new TransactionSenderMismatchError(sender, existing)
    }
    tx.setSenderIfNotSet(sender)
  } else {
    tx.setSender(sender)
  }

  return tx.build({ client: suiClient })
}
