// The same way of writing numbers as on the server.
const SUB = '₀₁₂₃₄₅₆₇₈₉'
export function price(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  if (n === 0) return '$0'
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 })
  if (n >= 1) return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
  const zeros = Math.floor(-Math.log10(n) - 1e-12)
  if (zeros < 4) return '$' + n.toFixed(zeros + 4).replace(/0+$/, '')
  return '$0.0' + [...String(zeros)].map(d => SUB[+d]).join('') + String(Math.round(n * 10 ** (zeros + 4))).replace(/0+$/, '')
}
export function money(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T'
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B'
  if (n >= 999500) return '$' + (n / 1e6).toFixed(2) + 'M'
  if (n >= 9950) return '$' + (n / 1e3).toFixed(0) + 'k'
  if (n >= 1000) return '$' + (n / 1e3).toFixed(1) + 'k'
  if (n >= 10) return '$' + n.toFixed(0)
  return n === 0 ? '$0' : n < 0.01 ? 'under $0.01' : '$' + n.toFixed(2)
}
export function ago(ts) {
  const s = Math.max(0, Date.now() / 1000 - ts)
  if (s < 60) return Math.floor(s) + 's ago'
  if (s < 3600) return Math.floor(s / 60) + 'm ago'
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'
  const d = Math.floor(s / 86400)
  return d + (d === 1 ? ' day ago' : ' days ago')
}
