import {
  type IntentScope,
  parseSerializedSignature,
} from '@mysten/sui/cryptography'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { fromBase64, toBase64 } from '@mysten/sui/utils'
import { parseZkLoginSignature } from '@mysten/sui/zklogin'
import { describe, expect, it } from 'vitest'
import { ZKEd25519Keypair } from '#src/crypto/zk-ed25519-keypair'
import { zkpdBase } from '#tests/crypto/zk-proof-data'
import {
  toZKEd25519KeypairData,
  Uint8ArrayFromBase64,
} from '#tests/test-utils/index'

describe('zk-ed25519-keypair (a Keypair/Signer that can ZK sign)', () => {
  it('should be constructable', async () => {
    const sut = new ZKEd25519Keypair()
    expect(sut).toBeInstanceOf(ZKEd25519Keypair)
  })

  describe('applyZKProof', () => {
    it('should not throw if given normal input', () => {
      const sut = new ZKEd25519Keypair()
      expect(() => sut.applyZKProof(zkpdBase)).not.toThrow()
    })

    it('should leave proof data and address seed unchanged when it throws', () => {
      const sut = ZKEd25519Keypair.generate()
      sut.applyZKProof(zkpdBase)
      const before = { data: sut.getProofData(), seed: sut.getAddressSeed() }

      expect(() =>
        sut.applyZKProof(
          { ...zkpdBase, userSalt: 'not a number' },
          { skipValidation: true },
        ),
      ).toThrow()

      expect(sut.getProofData()).toEqual(before.data)
      expect(sut.getAddressSeed()).toBe(before.seed)
    })
  })

  describe('requireZKProof', () => {
    it('should throw instead of returning a plain signature without a proof', async () => {
      const sut = ZKEd25519Keypair.generate()
      expect(sut.hasZKProof()).toBe(false)
      sut.requireZKProof()

      await expect(
        sut.signPersonalMessage(new Uint8Array([1])),
      ).rejects.toThrow('No zkLogin proof')
    })

    it('should sign once a proof is applied', async () => {
      const sut = ZKEd25519Keypair.generate()
      sut.requireZKProof()
      sut.applyZKProof(zkpdBase)

      expect(sut.hasZKProof()).toBe(true)
      await expect(
        sut.signPersonalMessage(new Uint8Array([1])),
      ).resolves.toBeDefined()
    })
  })

  it('should to and from ZKEd25519KeypairData correctly', () => {
    const ref = ZKEd25519Keypair.generate()
    const refZkProofData = ref.applyZKProof(zkpdBase)
    const keypairData = toZKEd25519KeypairData(ref)
    const sut = ZKEd25519Keypair.fromZKEd25519KeypairData(keypairData)
    expect(sut).toBeInstanceOf(ZKEd25519Keypair)
    expect(sut.getSecretKey()).toBe(ref.getSecretKey())
    const sutZkProofData = sut.getProofData()
    expect(sutZkProofData.maxEpoch).toBe(refZkProofData.maxEpoch)
    expect(sutZkProofData.userSalt).toBe(refZkProofData.userSalt)
    expect(sutZkProofData.keyClaimName).toBe(refZkProofData.keyClaimName)
    expect(sutZkProofData.keyClaimValue).toBe(refZkProofData.keyClaimValue)
    expect(sutZkProofData.aud).toBe(refZkProofData.aud)
    expect(sutZkProofData.partialZkLoginSignature).toEqual(
      refZkProofData.partialZkLoginSignature,
    )
    expect(sut.toSuiAddress()).toBe(ref.toSuiAddress())
  })

  it('should signWithIntent in a stable manner (none ZK)', async () => {
    const seed =
      '0x1234567890123456789018273645091827364509182736450918273645091827'
    const ref = ZKEd25519Keypair.deriveKeypairFromSeed(seed)
    const intent = 'TransactionData' as IntentScope
    const { signature } = await ref.signWithIntent(
      new Uint8Array([1, 2, 3]),
      intent,
    )
    expect(signature).toBe(
      'AGGDut/3nKJAoIzm2O5at0zy3vGfz3JT01k766dMlMjkkTC5jh/wfgcb2UUJ0YmGICRSQE+CpvJmFkpYlAsQKAgYvk4559DbUphGFS1SC26WgXBTDQnXAHEhLGib0ouhxA==',
    )
  })

  it('should signWithIntent in a stable manner (ZK)', async () => {
    const seed =
      '0x1234567890123456789018273645091827364509182736450918273645091827'
    const ref = ZKEd25519Keypair.deriveKeypairFromSeed(seed)
    ref.applyZKProof(zkpdBase)
    const bytes = Uint8ArrayFromBase64(
      'AAACACB6nRnUwhBmOSbrVJ2lmlTiV3f+9jFhv8zaCCd7WLQhLgAIAQAAAAAAAAACAgABAQEAAQEDAAAAAAEAAIkm4xFlv/IfCwFL2q8gQl48ASW+dZshGS6KlQjPcXnzAaQHRhEcp3nw0f9HRL6o78c1/DEHTE7W0Ou+c0HJrMnzshXQFAAAAAAgauRZWN2P4by/234vMwvTe0w9W3GOeMQ84iJGT4Y7Gs+JJuMRZb/yHwsBS9qvIEJePAElvnWbIRkuipUIz3F58+gDAAAAAAAAgENbCQAAAAAA',
    )
    const intent = 'TransactionData' as IntentScope
    const { signature } = await ref.signWithIntent(bytes, intent)
    expect(signature).toBe(
      'BQNMMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Nk0xMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2NwExAwJMMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Nk0xMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2NwJMMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Nk0xMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2NwIBMQEwA2IxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3OE0xMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2NwExFWlzc0Jhc2U2NERldGFpbHNWYWx1ZQIMaGVhZGVyQmFzZTY0SzcyMDIxNDcxNjY3NDg3ODg5MzU0OTc5Mjg0MjgyODMxMzU4MzEzNjk3ODU1Nzk2NTI3OTc3MTM0Njc5MjA3MzAzODQ5NDUzNjM5NwEAAAAAAAAAYQDBniBTFbodHwliNtQNpiUgZB9ONwo4MZF/A+0ERcpQeFO/HHLfFmYFXrL6fKb6eKhuOOupqvJmJpulysgN+oAGGL5OOefQ21KYRhUtUgtuloFwUw0J1wBxISxom9KLocQ=',
    )
  })

  it('should signWithIntent in a verifiable manner (ZK)', async () => {
    const signer = ZKEd25519Keypair.generate()
    const bytesToSign = new Uint8Array([1, 2, 3])
    const intent = 'TransactionData' as IntentScope
    expect(() => signer.applyZKProof(zkpdBase)).not.toThrow()
    const signatureWithBytes = await signer.signWithIntent(bytesToSign, intent)

    // getZkLoginSignature returns the base64 of the signature with a byte prefix
    // indicating the signature scheme, which is 5 for ZkLogin.
    const schemeAndZkLoginSignatureBytes = fromBase64(
      signatureWithBytes.signature,
    )
    const zkLoginSignatureBytes = schemeAndZkLoginSignatureBytes.slice(1)
    const parsedZkLoginSignature = parseZkLoginSignature(zkLoginSignatureBytes)
    const userSignature = parsedZkLoginSignature.userSignature
    // the userSignature is from toSerializedSignature where the key scheme could be Secp256r1 or ED25519 etc
    const parsedUserSignature = parseSerializedSignature(
      toBase64(userSignature),
    )

    // Verify the actual signature
    expect(parsedUserSignature).toHaveProperty('signature')
    const isValid = await signer
      .getPublicKey()
      .verifyWithIntent(
        bytesToSign,
        parsedUserSignature.signature as Uint8Array<ArrayBufferLike>,
        intent,
      )
    expect(isValid).toBe(true)
    // verify against the ZK Proof data that was applied earlier (signer.applyZKProof)
    expect(parsedZkLoginSignature.inputs.proofPoints).toStrictEqual(
      zkpdBase.partialZkLoginSignature?.proofPoints,
    )
    expect(parsedZkLoginSignature.inputs.issBase64Details).toStrictEqual(
      zkpdBase.partialZkLoginSignature?.issBase64Details,
    )
    expect(parsedZkLoginSignature.inputs.headerBase64).toBe(
      zkpdBase.partialZkLoginSignature?.headerBase64,
    )
    expect(parsedZkLoginSignature.inputs.addressSeed).toBe(
      signer.getAddressSeed(),
    )
    expect(parsedZkLoginSignature.maxEpoch).toBe(zkpdBase.maxEpoch.toString())

    // Verify that the user signature contains the correct scheme and public key
    expect(parsedUserSignature.signatureScheme).toBe(signer.getKeyScheme())
    expect(parsedUserSignature).toHaveProperty('publicKey')
    if ('publicKey' in parsedUserSignature) {
      expect(parsedUserSignature.publicKey).toBeInstanceOf(Uint8Array)
      expect(parsedUserSignature.publicKey).toStrictEqual(
        signer.getPublicKey().toRawBytes(),
      )
    }
  })

  describe('static initializer methods should be equivalent to Ed25519Keypair', () => {
    it('should generate the same', () => {
      const sut = ZKEd25519Keypair.generate()
      expect(sut).toBeInstanceOf(ZKEd25519Keypair)
      const secretKey = sut.getSecretKey()
      expect(typeof secretKey).toBe('string')
      expect(secretKey.startsWith('suiprivkey1')).toBe(true)
    })

    it('should fromSecretKey the same', () => {
      const ref = Ed25519Keypair.generate()
      const refSecretKey = ref.getSecretKey()
      const sut = ZKEd25519Keypair.fromSecretKey(refSecretKey)
      expect(sut).toBeInstanceOf(ZKEd25519Keypair)
      const secretKey = sut.getSecretKey()
      expect(typeof secretKey).toBe('string')
      expect(secretKey.startsWith('suiprivkey1')).toBe(true)
      expect(secretKey).toBe(refSecretKey)
    })

    it('should deriveKeypair the same as a keypair generated with "sui keytool"', () => {
      const mnemonic =
        'test test test test test test test test test test test junk'
      const expectedSuiAddress =
        '0xc88ef07b9b8b2fc3b7daad9478f4e1337f01792e2eab9c3794494e610636026e'
      const ref = Ed25519Keypair.deriveKeypair(mnemonic)
      const expectedSecretKey = ref.getSecretKey()

      const sut = ZKEd25519Keypair.deriveKeypair(mnemonic)
      expect(sut).toBeInstanceOf(ZKEd25519Keypair)
      const suiAddress = sut.toSuiAddress()
      expect(suiAddress).toBe(expectedSuiAddress)
      const secretKey = sut.getSecretKey()
      expect(secretKey).toBe(expectedSecretKey)
    })

    it('should deriveKeypairFromSeed the same ', () => {
      const seed =
        '0x7282340234956009475348172635490817263549081726354908172635490817'
      const ref = Ed25519Keypair.deriveKeypairFromSeed(seed)
      const expectedSecretKey = ref.getSecretKey()

      const sut = ZKEd25519Keypair.deriveKeypairFromSeed(seed)
      expect(sut).toBeInstanceOf(ZKEd25519Keypair)
      const secretKey = sut.getSecretKey()
      expect(secretKey).toBe(expectedSecretKey)
    })
  })
})
