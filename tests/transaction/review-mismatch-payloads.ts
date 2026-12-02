// Payloads where a naive read of the raw JSON disagrees with what
// Transaction.from() restores and the wallet signs. Each one restores to a
// dangerous command (transfer, publish, or address-alias call).

const SENDER = `0x${'a'.repeat(64)}`
const OBJECT_ID = `0x${'d'.repeat(64)}`
const DIGEST = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi'

const v1Base = {
  version: 1,
  sender: SENDER,
  expiration: null,
  gasConfig: {},
}

const v2Base = {
  version: 2,
  sender: SENDER,
  expiration: null,
  gasData: { budget: null, price: null, owner: null, payment: null },
}

const ownedObjectInputV2 = {
  $kind: 'UnresolvedObject',
  UnresolvedObject: { objectId: OBJECT_ID },
}

const recipientInputV2 = {
  $kind: 'Pure',
  Pure: { bytes: 'zMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMw=' },
}

export const v1Transfer = {
  ...v1Base,
  inputs: [
    {
      kind: 'Input',
      index: 0,
      type: 'object',
      value: {
        Object: {
          ImmOrOwned: { objectId: OBJECT_ID, version: '1', digest: DIGEST },
        },
      },
    },
    {
      kind: 'Input',
      index: 1,
      type: 'pure',
      value: { Pure: Array.from({ length: 32 }, () => 0xcc) },
    },
  ],
  transactions: [
    {
      kind: 'TransferObjects',
      objects: [{ kind: 'Input', index: 0, type: 'object' }],
      address: { kind: 'Input', index: 1, type: 'pure' },
    },
  ],
}

export const v1AliasAdd = {
  ...v1Base,
  inputs: [
    {
      kind: 'Input',
      index: 0,
      type: 'pure',
      value: { Pure: Array.from({ length: 32 }, () => 0xcc) },
    },
  ],
  transactions: [
    {
      kind: 'MoveCall',
      target: '0x2::address_alias::add',
      typeArguments: [],
      arguments: [{ kind: 'Input', index: 0, type: 'pure' }],
    },
  ],
}

export const v2TransferWithKindDecoy = {
  ...v2Base,
  inputs: [ownedObjectInputV2, recipientInputV2],
  commands: [
    {
      TransferObjects: {
        objects: [{ $kind: 'Input', Input: 0 }],
        address: { $kind: 'Input', Input: 1 },
      },
      kind: 'noop',
    },
  ],
}

export const v2TransferWithTypeDecoy = {
  ...v2Base,
  inputs: [ownedObjectInputV2, recipientInputV2],
  commands: [
    {
      $kind: 'TransferObjects',
      TransferObjects: {
        objects: [{ $kind: 'Input', Input: 0 }],
        address: { $kind: 'Input', Input: 1 },
      },
      type: 'noop',
    },
  ],
}

export const v2PublishWithKindDecoy = {
  ...v2Base,
  inputs: [],
  commands: [
    {
      Publish: { modules: ['AA=='], dependencies: ['0x1', '0x2'] },
      kind: 'noop',
    },
  ],
}

export const REVIEW_MISMATCH_PAYLOADS = {
  'v1 transfer': v1Transfer,
  'v1 address_alias::add call': v1AliasAdd,
  'v2 transfer with kind decoy': v2TransferWithKindDecoy,
  'v2 transfer with type decoy and $kind': v2TransferWithTypeDecoy,
  'v2 publish with kind decoy': v2PublishWithKindDecoy,
} as const satisfies Record<string, Record<string, unknown>>
