import { describe, expect, it } from 'vitest'
import { formatByDecimals } from '#src/utils'

describe('formatByDecimals', () => {
  it('formats amounts by their decimals', () => {
    expect(formatByDecimals('1500000000', 9)).toBe('1.5')
    expect(formatByDecimals('-1500000000', 9)).toBe('-1.5')
    expect(formatByDecimals('42', 0)).toBe('42')
  })

  it('rejects decimals outside the u8 range or non-integers', () => {
    for (const decimals of [-1, 256, 1.5, Number.NaN]) {
      expect(() => formatByDecimals('1', decimals)).toThrow(RangeError)
    }
  })
})
