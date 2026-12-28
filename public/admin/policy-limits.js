export const smallOrder = Object.freeze({ sampleAmount: '0.10', maxFee: '0.015', minNet: '0.085', maxBps: 1500 })

export function percentToBps(text) {
  if (typeof text !== 'string' || !/^(0|[1-9]\d{0,2})(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const bps = Number(whole + fraction.padEnd(2, '0'))
  return bps > 0 && bps <= 10000 ? bps : null
}

export function bpsToPercent(bps) {
  if (typeof bps !== 'string' && !Number.isSafeInteger(bps)) return ''
  const digits = String(bps)
  if (!/^[1-9]\d{0,4}$/.test(digits) || Number(digits) > 10000) return ''
  const padded = digits.padStart(3, '0')
  const fraction = padded.slice(-2).replace(/0+$/, '')
  return padded.slice(0, -2) + (fraction ? '.' + fraction : '')
}
