import {
  type IntentScope,
  parseSerializedSignature,
  SIGNATURE_SCHEME_TO_FLAG,
  type SignatureScheme,
  type Signer,
} from '@mysten/sui/cryptography'
import { fromBase64 } from '@mysten/sui/utils'
import { parseZkLoginSignature } from '@mysten/sui/zklogin'
import { describe, expect, it, vi } from 'vitest'
import { type ZKProofHandling, ZKProofNotAppliedError } from '#src/crypto'
import {
  zkpdBase,
  zkpdBaseWithoutPartialSignature,
} from '#tests/crypto/zk-proof-data'

type ZKSigner = Signer & ZKProofHandling

const MESSAGE =
  'No zkLogin proof is applied; refusing to return a plain signature'

const bytes = new Uint8Array([1, 2, 3])

const signers: Array<{
  name: string
  sign: (signer: ZKSigner) => Promise<{ signature: string }>
}> = [
  { name: 'signTransaction', sign: (s) => s.signTransaction(bytes) },
  { name: 'signPersonalMessage', sign: (s) => s.signPersonalMessage(bytes) },
  {
    name: 'signWithIntent',
    sign: (s) => s.signWithIntent(bytes, 'TransactionData' as IntentScope),
  },
]

/**
 * Shared requireZKProof() behaviour for every ZK signer: refuse with a typed
 * error without a proof, sign zkLogin with one, sign plain when not required.
 */
export function describeRequireZKProof(
  create: () => Promise<ZKSigner> | ZKSigner,
  plainScheme: SignatureScheme,
): void {
  describe('requireZKProof', () => {
    for (const { name, sign } of signers) {
      describe(name, () => {
        it('rejects with ZKProofNotAppliedError when no proof is applied', async () => {
          const sut = await create()
          sut.requireZKProof()
          expect(sut.hasZKProof()).toBe(false)
          const keySign = vi.spyOn(sut, 'sign')

          const error = await sign(sut).then(
            () => undefined,
            (e: unknown) => e,
          )
          expect(error).toBeInstanceOf(ZKProofNotAppliedError)
          expect(error).toBeInstanceOf(Error)
          expect((error as Error).name).toBe('ZKProofNotAppliedError')
          expect((error as Error).message).toBe(MESSAGE)
          // Refused before the key signs: the key is never used.
          expect(keySign).not.toHaveBeenCalled()
        })

        it('returns a zkLogin signature once a proof is applied', async () => {
          const sut = await create()
          sut.requireZKProof()
          sut.applyZKProof(zkpdBase)
          expect(sut.hasZKProof()).toBe(true)
          const keySign = vi.spyOn(sut, 'sign')

          const { signature } = await sign(sut)
          expect(keySign).toHaveBeenCalledOnce()
          const serialized = fromBase64(signature)
          expect(serialized[0]).toBe(SIGNATURE_SCHEME_TO_FLAG.ZkLogin)
          expect(
            parseZkLoginSignature(serialized.slice(1)).inputs.proofPoints,
          ).toStrictEqual(zkpdBase.partialZkLoginSignature?.proofPoints)
        })

        it('rejects with ZKProofNotAppliedError when the proof is removed mid-sign', async () => {
          const sut = await create()
          sut.requireZKProof()
          sut.applyZKProof(zkpdBase)
          // The early check passes; the proof is cleared while the key signs,
          // so only the check in processSignature can refuse.
          const keySign = sut.sign.bind(sut)
          const spy = vi.spyOn(sut, 'sign').mockImplementation(async (b) => {
            sut.applyZKProof(zkpdBaseWithoutPartialSignature, {
              skipValidation: true,
            })
            return keySign(b)
          })

          await expect(sign(sut)).rejects.toThrow(ZKProofNotAppliedError)
          expect(spy).toHaveBeenCalledOnce()
          expect(sut.hasZKProof()).toBe(false)
        })

        it('returns the plain signature without requireZKProof()', async () => {
          const sut = await create()

          const { signature } = await sign(sut)
          expect(parseSerializedSignature(signature).signatureScheme).toBe(
            plainScheme,
          )
        })

        it('returns the plain signature after requireZKProof(false)', async () => {
          const sut = await create()
          sut.requireZKProof()
          sut.requireZKProof(false)

          const { signature } = await sign(sut)
          expect(parseSerializedSignature(signature).signatureScheme).toBe(
            plainScheme,
          )
        })
      })
    }
  })
}
