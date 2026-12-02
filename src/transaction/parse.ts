import { Transaction } from '@mysten/sui/transactions'
import { fromBase64, toBase64 } from '@mysten/sui/utils'

export type ParseTransactionBytesResult = {
  /** Display-ready, pretty-printed string for approval/review UIs */
  displayValue: string
  /**
   * Transaction value for review logic. When `transactionForSigning` is set this
   * is the SDK-restored transaction data (`Transaction.from(...).getData()`), so
   * review sees exactly what will be signed. Display formatting must not affect this.
   */
  reviewValue?: unknown
  /**
   * Signing-ready transaction string for Transaction.from(): normalized base64
   * for bytes, normalized v2 transaction JSON for objects and JSON strings.
   * Absent when the input cannot be restored; wallets must then refuse to sign
   * and must never fall back to signing the raw input.
   */
  transactionForSigning?: string
}

function bytesToReviewValue(bytes: Uint8Array): unknown {
  return Transaction.from(bytes).getData()
}

/**
 * Restores transaction JSON the way the signer will (`Transaction.from`, which
 * migrates v1 payloads and selects each command by `$kind`), then returns that
 * restored data for both review and signing. Returns null when the SDK rejects
 * the input.
 */
function normalizeTransactionJson(
  json: string,
): ParseTransactionBytesResult | null {
  try {
    const data = Transaction.from(json).getData()
    return toDisplayResult(data, JSON.stringify(data))
  } catch {
    return null
  }
}

function parseJsonString(value: string): { ok: true; value: unknown } | null {
  try {
    return { ok: true, value: JSON.parse(value) }
  } catch {
    return null
  }
}

function toDisplayResult(
  reviewValue: unknown,
  transactionForSigning?: string,
): ParseTransactionBytesResult {
  return {
    displayValue: JSON.stringify(reviewValue, null, 2),
    reviewValue,
    ...(transactionForSigning && { transactionForSigning }),
  }
}

/**
 * Normalizes a raw pending-transaction value (as handed to a wallet by a
 * dapp or read back from storage) into display-, review-, and signing-ready
 * forms.
 *
 * - If object or JSON string: restores it with `Transaction.from()` and returns
 *   the restored data for display and review, and its JSON for signing
 * - If comma-separated bytes (deprecated dapp format): parses to human-readable JSON and base64 for signing
 * - If base64: parses to human-readable JSON for display, normalized base64 for signing
 * - Otherwise: returns the original string as `displayValue`
 *   (and sets `reviewValue` when it is valid JSON)
 *
 * Review and signing always use the same restored transaction, so a payload
 * the SDK reads differently from its raw JSON (a legacy v1 shape, or a decoy
 * `kind` key) cannot pass review as something other than what is signed.
 *
 * Never throws: values that cannot be interpreted as a transaction come back
 * with only `displayValue` set (and `reviewValue` when the string is valid
 * JSON), letting review UIs surface them without offering signing.
 */
export async function parseTransactionBytes(
  transaction: string | Record<string, unknown>,
): Promise<ParseTransactionBytesResult> {
  return typeof transaction === 'string'
    ? parseTransactionString(transaction)
    : parseTransactionObject(transaction)
}

function parseTransactionObject(
  transaction: Record<string, unknown>,
): ParseTransactionBytesResult {
  let json: string
  try {
    json = JSON.stringify(transaction)
  } catch {
    // JSON.stringify throws on bigint values and circular references. Such
    // objects cannot be faithfully serialized for signing, so degrade to a
    // display/review-only result.
    return {
      displayValue: safeStringify(transaction),
      reviewValue: transaction,
    }
  }

  return (
    normalizeTransactionJson(json) ?? {
      displayValue: JSON.stringify(transaction, null, 2),
      reviewValue: transaction,
    }
  )
}

/** Best-effort pretty-print for objects JSON.stringify rejects (bigint, cycles). */
function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>()
  return JSON.stringify(
    value,
    (_key, v: unknown) => {
      if (typeof v === 'bigint') return v.toString()
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[Circular]'
        seen.add(v)
      }
      return v
    },
    2,
  )
}

async function parseTransactionString(
  transaction: string,
): Promise<ParseTransactionBytesResult> {
  const trimmed = transaction.trim()
  // A comma signals the deprecated comma-separated byte format; base64 never contains one.
  const parser = trimmed.includes(',')
    ? parseCommaSeparatedBytes
    : parseBase64Bytes

  const result = await parser(trimmed, transaction)
  if (result.transactionForSigning || result.reviewValue !== undefined) {
    return result
  }

  if (trimmed.startsWith('{')) {
    const normalized = normalizeTransactionJson(trimmed)
    if (normalized) return normalized
  }

  const parsed = parseJsonString(transaction)
  return parsed ? { ...result, reviewValue: parsed.value } : result
}

async function parseCommaSeparatedBytes(
  trimmed: string,
  original: string,
): Promise<ParseTransactionBytesResult> {
  try {
    const bytes = new Uint8Array(trimmed.split(',').map(parseByteValue))
    return toDisplayResult(bytesToReviewValue(bytes), toBase64(bytes))
  } catch {
    return { displayValue: original }
  }
}

async function parseBase64Bytes(
  trimmed: string,
  original: string,
): Promise<ParseTransactionBytesResult> {
  try {
    return toDisplayResult(bytesToReviewValue(fromBase64(trimmed)), trimmed)
  } catch {
    return { displayValue: original }
  }
}

function parseByteValue(value: string): number {
  const trimmed = value.trim()
  // Number('') is 0, so empty segments (e.g. from "1,2,3,") must be rejected explicitly
  if (trimmed === '') {
    throw new Error('Empty byte value')
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 255) {
    throw new Error(`Invalid byte value: ${trimmed}`)
  }
  return num
}
