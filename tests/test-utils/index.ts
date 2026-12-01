// Minimal util functions to support testing

import type { ZKEd25519Keypair, ZKEd25519KeypairData } from '#src/crypto'

/**
 * Exports a keypair's ephemeral secret key and zkLogin proof data, for tests
 * of expired-session restore. Kept out of the production class so the secret
 * key is not one method call away in shipped code.
 */
export function toZKEd25519KeypairData(
  keypair: ZKEd25519Keypair,
): ZKEd25519KeypairData {
  return {
    secretKey: keypair.getSecretKey(),
    zkProofData: keypair.getProofData(),
  }
}

// Like Uint8Array.fromBase64() but not requiring Baseline 2025
export function Uint8ArrayFromBase64(base64: string): Uint8Array {
  const binaryString = atob(base64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes
}

// Like Uint8Array.fromHex() but not requiring Baseline 2025
export function Uint8ArrayFromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new Error('Invalid hex string')
  }
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16)
  }
  return bytes
}
