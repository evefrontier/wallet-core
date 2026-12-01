import { normalizeSuiAddress } from '@mysten/sui/utils'
import { isAddressAliasCall, isRecord } from '#src/address-alias'

export type TransactionRiskSeverity = 'danger' | 'warning'

export type TransactionRiskFinding = {
  severity: TransactionRiskSeverity
  title: string
  detail: string
}

// Acknowledgement copy shown when a simulation predicts an on-chain failure but
// the static review is otherwise clean. Shared by every signing path.
export const PREDICTED_FAILURE_ACKNOWLEDGEMENT =
  'This transaction is expected to fail on-chain. I understand and want to approve anyway.'

// Single catalog of every user-facing risk finding. The three review paths
// below (per-command, per-input, and payload-level) all reference entries here.
const FINDINGS = {
  publish: {
    severity: 'danger',
    title: 'Publishes Move code',
    detail: 'This can add new on-chain package code from your account.',
  },
  upgrade: {
    severity: 'danger',
    title: 'Upgrades Move code',
    detail: 'This can change package behavior controlled by your account.',
  },
  transferObjects: {
    severity: 'danger',
    title: 'Transfers objects',
    detail: 'This can move owned objects or tokens out of your account.',
  },
  addressAlias: {
    severity: 'danger',
    title: 'Modifies address aliases',
    detail: 'This can add or remove address aliases for your account.',
  },
  movesAssets: {
    severity: 'danger',
    title: 'Moves assets through Move code',
    detail:
      'This calls a Sui framework function that transfers, shares, or freezes objects or coins.',
  },
  // Spending SUI or a coin balance is how ordinary purchases pay, so these
  // are warnings: making them danger would train users to click through the
  // acknowledgement. Danger comes from where value leaves the account
  // (TransferObjects, asset-moving framework calls), which these feed into.
  spendsGasCoin: {
    severity: 'warning',
    title: 'Spends SUI from your gas coin',
    detail:
      'This takes SUI from the coin that pays for gas and passes it to other commands.',
  },
  spendsCoins: {
    severity: 'warning',
    title: 'Spends coins from your account',
    detail:
      'This withdraws a coin balance from your account when the transaction is built.',
  },
  moveCall: {
    severity: 'warning',
    title: 'Calls Move code',
    detail: 'Review the package, module, and function before approving.',
  },
  makeMoveVec: {
    severity: 'warning',
    title: 'Builds object vectors',
    detail: 'This can pass multiple objects into a Move call.',
  },
  sharedObject: {
    severity: 'warning',
    title: 'Uses shared objects',
    detail: 'Shared object calls can change state used by other accounts.',
  },
  unverified: {
    severity: 'danger',
    title: 'Unverified transaction format',
    detail: 'The transaction payload could not be decoded for review.',
  },
} as const satisfies Record<string, TransactionRiskFinding>

// Normalized PTB command name → finding. Only these are matched by command key
// (see getCommandName); the other catalog entries are surfaced directly.
const COMMAND_RISK_RULES: Record<string, TransactionRiskFinding> = {
  publish: FINDINGS.publish,
  upgrade: FINDINGS.upgrade,
  transferobjects: FINDINGS.transferObjects,
  movecall: FINDINGS.moveCall,
  makemovevec: FINDINGS.makeMoveVec,
}

const SUI_FRAMEWORK = normalizeSuiAddress('0x2')

// Sui framework functions that move, share, or freeze the objects passed to
// them. A plain MoveCall is only a warning, but these change who owns an
// asset, so they are danger-class like a TransferObjects command.
const ASSET_MOVING_FRAMEWORK_CALLS = new Set([
  'transfer::transfer',
  'transfer::public_transfer',
  'transfer::share_object',
  'transfer::public_share_object',
  'transfer::freeze_object',
  'transfer::public_freeze_object',
  'transfer::party_transfer',
  'transfer::public_party_transfer',
  'pay::split_and_transfer',
  'pay::join_vec_and_transfer',
])

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function dedupeFindings(
  findings: TransactionRiskFinding[],
): TransactionRiskFinding[] {
  const seen = new Set<string>()

  return findings.filter((finding) => {
    const key = `${finding.severity}:${finding.title}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Returns the array at `key` (top-level or nested under `data`), or undefined
// when the transaction has no such field at all. Distinguishing "absent" from
// "present but empty" lets reviewTransaction tell a recognizable transaction
// shape (empty `commands` is a genuine no-op) from an unrecognized payload.
function findTransactionArray(
  transaction: Record<string, unknown>,
  key: string,
): unknown[] | undefined {
  const value = transaction[key]
  if (Array.isArray(value)) return value

  const data = transaction.data
  if (isRecord(data) && Array.isArray(data[key])) return data[key]

  return undefined
}

// Every risk-rule name a command could be read as. The SDK selects a command
// by `$kind` (when it names a key the command actually has); without one, it
// picks the real command key and drops anything else. A raw `kind`/`type`
// field must therefore never hide a recognized command key: collect them all,
// so a decoy can only add findings, never remove them.
function getCommandNames(command: unknown): string[] {
  if (typeof command === 'string') return [normalizeKey(command)]
  if (!isRecord(command)) return []

  const sdkKind = command.$kind
  if (typeof sdkKind === 'string' && sdkKind in command) {
    return [normalizeKey(sdkKind)]
  }

  const names = new Set<string>()
  for (const field of ['kind', 'type'] as const) {
    const value = command[field]
    if (typeof value === 'string') names.add(normalizeKey(value))
  }
  for (const key of Object.keys(command)) {
    const normalized = normalizeKey(key)
    if (normalized in COMMAND_RISK_RULES) names.add(normalized)
  }
  return [...names]
}

function getVariant(
  command: Record<string, unknown>,
  name: string,
): Record<string, unknown> | undefined {
  const camel = `${name[0]?.toLowerCase()}${name.slice(1)}`
  const value = command[name] ?? command[camel]
  return isRecord(value) ? value : undefined
}

function isGasCoinArgument(argument: unknown): boolean {
  if (!isRecord(argument)) return false
  return (
    argument.GasCoin === true ||
    argument.$kind === 'GasCoin' ||
    argument.kind === 'GasCoin'
  )
}

/**
 * True for a MoveCall into a Sui framework function that transfers, shares or
 * freezes what it is given. Internal: shared with sponsored-transaction
 * verification, not part of the public entrypoint.
 */
export function isAssetMovingFrameworkCall(
  moveCall: Record<string, unknown>,
): boolean {
  const { package: pkg, module, function: fn } = moveCall
  if (typeof pkg !== 'string' || typeof module !== 'string') return false
  if (typeof fn !== 'string') return false
  return (
    normalizeSuiAddress(pkg) === SUI_FRAMEWORK &&
    ASSET_MOVING_FRAMEWORK_CALLS.has(`${module}::${fn}`)
  )
}

// Findings a command's arguments imply, beyond its kind: framework calls that
// move assets, and any use of the gas coin as a source of SUI.
function reviewCommandArguments(command: unknown): TransactionRiskFinding[] {
  if (!isRecord(command)) return []
  const findings: TransactionRiskFinding[] = []

  const moveCall = getVariant(command, 'MoveCall')
  if (moveCall) {
    if (isAssetMovingFrameworkCall(moveCall)) {
      findings.push(FINDINGS.movesAssets)
    }
    const args = Array.isArray(moveCall.arguments) ? moveCall.arguments : []
    if (args.some(isGasCoinArgument)) findings.push(FINDINGS.spendsGasCoin)
  }

  const splitCoins = getVariant(command, 'SplitCoins')
  if (splitCoins && isGasCoinArgument(splitCoins.coin)) {
    findings.push(FINDINGS.spendsGasCoin)
  }

  const intent = getVariant(command, '$Intent')
  if (intent?.name === 'CoinWithBalance') findings.push(FINDINGS.spendsCoins)

  return findings
}

function reviewCommands(commands: unknown[]): TransactionRiskFinding[] {
  return commands.flatMap((command) => {
    const findings = getCommandNames(command).flatMap((name) => {
      const finding = COMMAND_RISK_RULES[name]
      return finding ? [finding] : []
    })
    findings.push(...reviewCommandArguments(command))
    if (isAddressAliasCall(command)) findings.push(FINDINGS.addressAlias)
    return findings
  })
}

function hasSharedObjectInput(input: unknown): boolean {
  if (!isRecord(input)) return false

  const object = input.Object ?? input.object
  if (!isRecord(object)) return false

  return isRecord(object.SharedObject ?? object.sharedObject ?? object.Shared)
}

function reviewInputs(inputs: unknown[]): TransactionRiskFinding[] {
  return inputs.some(hasSharedObjectInput) ? [FINDINGS.sharedObject] : []
}

function hasUnsupportedVersion(transaction: Record<string, unknown>): boolean {
  const data = isRecord(transaction.data) ? transaction.data : undefined
  return [transaction.version, data?.version].some(
    (version) => version !== undefined && version !== 2,
  )
}

export function reviewTransaction(
  transaction: unknown,
): TransactionRiskFinding[] {
  if (!isRecord(transaction)) return [FINDINGS.unverified]

  // Only v2 transaction data is reviewed. A legacy v1 payload keeps its
  // commands under `transactions`, which the SDK migrates on restore; reading
  // it raw would miss every command. Callers should review the restored form
  // from parseTransactionBytes instead.
  if (
    findTransactionArray(transaction, 'transactions') !== undefined ||
    hasUnsupportedVersion(transaction)
  ) {
    return [FINDINGS.unverified]
  }

  const commands = findTransactionArray(transaction, 'commands')
  const inputs = findTransactionArray(transaction, 'inputs')

  // A decoded object carrying neither a `commands` nor an `inputs` array is not
  // a transaction shape we know how to review (e.g. the SDK's JSON format
  // drifted, or the payload isn't a programmable transaction at all). Treat it
  // as unverified (danger) rather than silently "safe" — this is the fail-safe
  // that stops an unrecognized payload from bypassing the approval gate.

  if (commands === undefined && inputs === undefined) {
    return [FINDINGS.unverified]
  }

  return dedupeFindings([
    ...reviewCommands(commands ?? []),
    ...reviewInputs(inputs ?? []),
  ])
}

/**
 * Whether the user must explicitly acknowledge before approving. True when any
 * finding is danger-class — including an undecodable payload, which is the
 * blind-signing case the approval gate exists to prevent.
 */
export function requiresAcknowledgement(
  findings: TransactionRiskFinding[],
): boolean {
  return findings.some((finding) => finding.severity === 'danger')
}
