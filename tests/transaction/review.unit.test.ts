import { describe, expect, it } from 'vitest'
import { requiresAcknowledgement, reviewTransaction } from '#src/transaction'
import {
  REVIEW_MISMATCH_PAYLOADS,
  v1Transfer,
  v2TransferWithKindDecoy,
  v2TransferWithTypeDecoy,
} from './review-mismatch-payloads'

const UNVERIFIED = {
  severity: 'danger',
  title: 'Unverified transaction format',
  detail: 'The transaction payload could not be decoded for review.',
}

describe('reviewTransaction', () => {
  it('flags high-risk programmable transaction commands', () => {
    const findings = reviewTransaction({
      commands: [
        {
          TransferObjects: { objects: [{ Input: 0 }], address: { Input: 1 } },
        },
        {
          MoveCall: {
            package: '0x2',
            module: 'coin',
            function: 'transfer',
          },
        },
        { MakeMoveVec: { type: null, objects: [{ Input: 2 }] } },
      ],
    })

    expect(findings).toEqual(
      expect.arrayContaining([
        {
          severity: 'danger',
          title: 'Transfers objects',
          detail: 'This can move owned objects or tokens out of your account.',
        },
        {
          severity: 'warning',
          title: 'Calls Move code',
          detail: 'Review the package, module, and function before approving.',
        },
        {
          severity: 'warning',
          title: 'Builds object vectors',
          detail: 'This can pass multiple objects into a Move call.',
        },
      ]),
    )
  })

  it('flags package publishing and upgrades as dangerous', () => {
    const findings = reviewTransaction({
      commands: [{ Publish: { modules: [] } }, { Upgrade: { modules: [] } }],
    })

    expect(findings).toEqual(
      expect.arrayContaining([
        {
          severity: 'danger',
          title: 'Publishes Move code',
          detail: 'This can add new on-chain package code from your account.',
        },
        {
          severity: 'danger',
          title: 'Upgrades Move code',
          detail:
            'This can change package behavior controlled by your account.',
        },
      ]),
    )
  })

  it('flags address-alias module calls as dangerous', () => {
    const findings = reviewTransaction({
      commands: [
        {
          MoveCall: {
            package:
              '0x0000000000000000000000000000000000000000000000000000000000000002',
            module: 'address_alias',
            function: 'add',
          },
        },
      ],
    })

    expect(findings).toContainEqual({
      severity: 'danger',
      title: 'Modifies address aliases',
      detail: 'This can add or remove address aliases for your account.',
    })
  })

  it('matches short-form alias packages and dedupes repeated alias calls', () => {
    const findings = reviewTransaction({
      commands: [
        {
          MoveCall: {
            package: '0x2',
            module: 'address_alias',
            function: 'add',
          },
        },
        {
          MoveCall: {
            package:
              '0x0000000000000000000000000000000000000000000000000000000000000002',
            module: 'address_alias',
            function: 'remove',
          },
        },
      ],
    })

    // Short-form ("0x2") and fully padded packages both match, and the two
    // alias calls collapse to a single finding.
    expect(
      findings.filter((f) => f.title === 'Modifies address aliases'),
    ).toEqual([
      {
        severity: 'danger',
        title: 'Modifies address aliases',
        detail: 'This can add or remove address aliases for your account.',
      },
    ])
  })

  it('does not flag or throw on a malformed alias package value', () => {
    const findings = reviewTransaction({
      commands: [
        {
          MoveCall: {
            package: 'not-a-real-address',
            module: 'address_alias',
            function: 'add',
          },
        },
      ],
    })

    expect(findings.some((f) => f.title === 'Modifies address aliases')).toBe(
      false,
    )
  })

  it('flags shared object references', () => {
    const findings = reviewTransaction({
      inputs: [
        {
          Object: {
            SharedObject: {
              objectId: '0xshared',
              initialSharedVersion: 1,
              mutable: true,
            },
          },
        },
      ],
    })

    expect(findings).toContainEqual({
      severity: 'warning',
      title: 'Uses shared objects',
      detail: 'Shared object calls can change state used by other accounts.',
    })
  })

  it('flags an undecodable transaction as danger', () => {
    expect(reviewTransaction(undefined)).toEqual([
      {
        severity: 'danger',
        title: 'Unverified transaction format',
        detail: 'The transaction payload could not be decoded for review.',
      },
    ])
  })

  it('treats a payload with no commands or inputs as unverified, not as its metadata keys', () => {
    // Command-like keys living in metadata must not be misread as commands; and
    // because there is nothing reviewable, the payload is flagged unverified
    // rather than silently passing as safe.
    expect(
      reviewTransaction({
        metadata: {
          MoveCall: 'display label only',
          SharedObject: 'not an input object',
        },
      }),
    ).toEqual([
      {
        severity: 'danger',
        title: 'Unverified transaction format',
        detail: 'The transaction payload could not be decoded for review.',
      },
    ])
  })

  describe('raw payloads that restore to a different transaction', () => {
    it.each(Object.entries(REVIEW_MISMATCH_PAYLOADS))(
      '%s requires acknowledgement',
      (_name, payload) => {
        expect(requiresAcknowledgement(reviewTransaction(payload))).toBe(true)
      },
    )

    it('treats a v1 transactions array as unverified', () => {
      expect(reviewTransaction(v1Transfer)).toEqual([UNVERIFIED])
    })

    it('treats an unknown version as unverified', () => {
      expect(
        reviewTransaction({ version: 3, commands: [], inputs: [] }),
      ).toEqual([UNVERIFIED])
    })

    it('does not let a kind decoy hide the real command key', () => {
      expect(reviewTransaction(v2TransferWithKindDecoy)).toContainEqual(
        expect.objectContaining({ title: 'Transfers objects' }),
      )
    })

    it('prefers $kind over a type decoy', () => {
      expect(reviewTransaction(v2TransferWithTypeDecoy)).toContainEqual(
        expect.objectContaining({ title: 'Transfers objects' }),
      )
    })

    it('ignores a $kind that names a key the command does not have', () => {
      expect(
        reviewTransaction({
          commands: [
            {
              $kind: 'MoveCall',
              Publish: { modules: [], dependencies: [] },
            },
          ],
        }),
      ).toContainEqual(
        expect.objectContaining({ title: 'Publishes Move code' }),
      )
    })
  })

  describe('asset-moving Move calls and gas-coin spends', () => {
    const MOVES_ASSETS = expect.objectContaining({
      severity: 'danger',
      title: 'Moves assets through Move code',
    })
    const SPENDS_GAS_COIN = expect.objectContaining({
      severity: 'warning',
      title: 'Spends SUI from your gas coin',
    })
    const SPENDS_COINS = expect.objectContaining({
      severity: 'warning',
      title: 'Spends coins from your account',
    })

    it('flags a gas-coin split moved on by public_transfer (local-chain drain shape)', () => {
      const findings = reviewTransaction({
        version: 2,
        inputs: [{ $kind: 'Pure', Pure: { bytes: 'AA==' } }],
        commands: [
          {
            $kind: 'SplitCoins',
            SplitCoins: {
              coin: { $kind: 'GasCoin', GasCoin: true },
              amounts: [{ $kind: 'Input', Input: 0 }],
            },
          },
          {
            $kind: 'MoveCall',
            MoveCall: {
              package: '0x2',
              module: 'transfer',
              function: 'public_transfer',
              typeArguments: ['0x2::coin::Coin<0x2::sui::SUI>'],
              arguments: [
                { $kind: 'NestedResult', NestedResult: [0, 0] },
                { $kind: 'Input', Input: 0 },
              ],
            },
          },
        ],
      })

      expect(findings).toEqual(
        expect.arrayContaining([SPENDS_GAS_COIN, MOVES_ASSETS]),
      )
      expect(requiresAcknowledgement(findings)).toBe(true)
    })

    it.each([
      ['transfer', 'public_transfer'],
      ['transfer', 'transfer'],
      ['transfer', 'public_share_object'],
      ['transfer', 'public_freeze_object'],
      ['pay', 'split_and_transfer'],
      ['pay', 'join_vec_and_transfer'],
      ['sui', 'transfer'],
      ['coin', 'send_funds'],
      ['balance', 'send_funds'],
    ])('flags 0x2::%s::%s as danger', (module, fn) => {
      expect(
        reviewTransaction({
          commands: [
            {
              MoveCall: {
                package: `0x${'0'.repeat(63)}2`,
                module,
                function: fn,
              },
            },
          ],
        }),
      ).toContainEqual(MOVES_ASSETS)
    })

    it('flags the gas coin passed into a Move call', () => {
      expect(
        reviewTransaction({
          commands: [
            {
              MoveCall: {
                package: '0xabc',
                module: 'shop',
                function: 'buy',
                arguments: [{ GasCoin: true }],
              },
            },
          ],
        }),
      ).toContainEqual(SPENDS_GAS_COIN)
    })

    it('flags an unresolved CoinWithBalance intent', () => {
      expect(
        reviewTransaction({
          version: 2,
          commands: [
            {
              $kind: '$Intent',
              $Intent: {
                name: 'CoinWithBalance',
                inputs: {},
                data: { type: 'gas', balance: '5' },
              },
            },
          ],
        }),
      ).toContainEqual(SPENDS_COINS)
    })

    it('does not require acknowledgement for a gas split paying a third-party Move call', () => {
      const findings = reviewTransaction({
        version: 2,
        inputs: [{ $kind: 'Pure', Pure: { bytes: 'AA==' } }],
        commands: [
          {
            $kind: 'SplitCoins',
            SplitCoins: {
              coin: { $kind: 'GasCoin', GasCoin: true },
              amounts: [{ $kind: 'Input', Input: 0 }],
            },
          },
          {
            $kind: 'MoveCall',
            MoveCall: {
              package: '0xabc',
              module: 'shop',
              function: 'buy',
              typeArguments: [],
              arguments: [{ $kind: 'NestedResult', NestedResult: [0, 0] }],
            },
          },
        ],
      })

      expect(findings).toContainEqual(SPENDS_GAS_COIN)
      expect(requiresAcknowledgement(findings)).toBe(false)
    })

    it('keeps an ordinary third-party Move call a warning', () => {
      const findings = reviewTransaction({
        commands: [
          {
            MoveCall: {
              package: '0xabc',
              module: 'transfer',
              function: 'public_transfer',
              arguments: [{ Input: 0 }],
            },
          },
        ],
      })
      expect(requiresAcknowledgement(findings)).toBe(false)
    })
  })

  it('supports command arrays nested under data', () => {
    expect(
      reviewTransaction({
        data: {
          commands: [{ kind: 'MoveCall' }],
        },
      }),
    ).toContainEqual({
      severity: 'warning',
      title: 'Calls Move code',
      detail: 'Review the package, module, and function before approving.',
    })
  })
})

describe('requiresAcknowledgement', () => {
  it('requires acknowledgement for danger findings', () => {
    expect(requiresAcknowledgement(reviewTransaction(undefined))).toBe(true)
    expect(
      requiresAcknowledgement(
        reviewTransaction({
          commands: [{ TransferObjects: { objects: [], address: {} } }],
        }),
      ),
    ).toBe(true)
  })

  it('does not require acknowledgement for warning-only findings', () => {
    expect(
      requiresAcknowledgement(
        reviewTransaction({ commands: [{ kind: 'MoveCall' }] }),
      ),
    ).toBe(false)
  })

  it('does not require acknowledgement when there are no findings', () => {
    expect(requiresAcknowledgement(reviewTransaction({ commands: [] }))).toBe(
      false,
    )
  })
})
