// Exact amounts are BigInt and TEXT. Dollar figures and prices are floats and only ever shown or ranked.
export const toBig = (v: string | number | bigint | null | undefined): bigint => (v === null || v === undefined || v === '' ? 0n : BigInt(v))

export function units(raw: bigint, decimals: number): number {
  if (raw === 0n) return 0
  const neg = raw < 0n
  const s = (neg ? -raw : raw).toString().padStart(decimals + 1, '0')
  const n = Number(s.slice(0, s.length - decimals) + '.' + (s.slice(s.length - decimals) || '0'))
  return neg ? -n : n
}

/** Exact decimal text of a raw amount, cut (not rounded) to `places`. */
export function exact(raw: bigint, decimals: number, places = decimals): string {
  const neg = raw < 0n
  const s = (neg ? -raw : raw).toString().padStart(decimals + 1, '0')
  const whole = s.slice(0, s.length - decimals).replace(/\B(?=(\d{3})+$)/g, ',')
  const part = decimals ? s.slice(s.length - decimals).slice(0, places).replace(/0+$/, '') : ''
  return (neg ? '-' : '') + whole + (part ? '.' + part : '')
}

/** "0.02" to raw units, exact. Throws on anything that is not a plain positive decimal. */
export function parseUnits(text: string, decimals: number): bigint {
  const m = /^(\d{1,30})(?:\.(\d{1,30}))?$/.exec(text.trim())
  if (!m) throw new Error('Not a plain number')
  const part = m[2] ?? ''
  if (part.length > decimals) throw new Error('Too many decimals')
  return BigInt(m[1]! + part.padEnd(decimals, '0'))
}

/** part / whole in basis points, exact for big amounts. */
export const bps = (part: bigint, whole: bigint): number => (whole <= 0n ? 0 : Number((part * 1_000_000n) / whole) / 100)

export const min = (a: bigint, b: bigint) => (a < b ? a : b)
export const max = (a: bigint, b: bigint) => (a > b ? a : b)
export const abs = (a: bigint) => (a < 0n ? -a : a)

const SUB = '₀₁₂₃₄₅₆₇₈₉'
/** $0.04127, $1.208, $0.0₅312 for very small ones. */
export function price(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  if (n === 0) return '$0'
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 })
  if (n >= 1) return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
  const zeros = Math.floor(-Math.log10(n) - 1e-12)
  if (zeros < 4) return '$' + n.toFixed(zeros + 4).replace(/0+$/, '')
  const digits = Math.round(n * 10 ** (zeros + 4)).toString().replace(/0+$/, '')
  return '$0.0' + [...String(zeros)].map(d => SUB[Number(d)]).join('') + digits
}

export function money(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  const a = Math.abs(n)
  const s = n < 0 ? '-$' : '$'
  if (a >= 1e12) return s + (a / 1e12).toFixed(2) + 'T'
  if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B'
  if (a >= 999_500) return s + (a / 1e6).toFixed(2) + 'M'
  if (a >= 9_950) return s + (a / 1e3).toFixed(0) + 'k'
  if (a >= 1000) return s + (a / 1e3).toFixed(1) + 'k'
  if (a >= 10) return s + a.toFixed(0)
  if (a === 0) return '$0'
  return a < 0.01 ? 'under $0.01' : s + a.toFixed(2)
}

export function count(n: number | null | undefined): string {
  return n === null || n === undefined ? 'n/a' : Math.round(n).toLocaleString('en-US')
}

export function amount(n: number): string {
  const a = Math.abs(n)
  if (a >= 1e12) return (n / 1e12).toFixed(2) + 'T'
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (a >= 1e4) return (n / 1e3).toFixed(1) + 'k'
  if (a >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (a === 0) return '0'
  return n.toPrecision(3)
}

export function percent(n: number | null | undefined, sign = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  const a = Math.abs(n)
  const t = a >= 1000 ? Math.round(n).toLocaleString('en-US') : n.toFixed(a >= 100 ? 0 : a >= 0.95 || a === 0 ? 1 : 2)
  return (sign && n > 0 ? '+' : '') + (t.includes('.') ? t.replace(/\.?0+$/, '') : t) + '%'
}

export function ago(seconds: number, now = Date.now() / 1000): string {
  const d = Math.max(0, now - seconds)
  if (d < 60) return Math.floor(d) + 's ago'
  if (d < 3600) return Math.floor(d / 60) + 'm ago'
  if (d < 86400) return Math.floor(d / 3600) + 'h ago'
  return Math.floor(d / 86400) + (Math.floor(d / 86400) === 1 ? ' day ago' : ' days ago')
}

export function span(seconds: number): string {
  const say = (n: number, one: string) => n + ' ' + one + (n === 1 ? '' : 's')
  if (seconds < 3570) return say(Math.max(1, Math.round(seconds / 60)), 'minute')
  if (seconds < 172800) return say(Math.round(seconds / 3600), 'hour')
  return say(Math.round(seconds / 86400), 'day')
}

export function when(seconds: number): string {
  const d = new Date(seconds * 1000)
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  return `${d.getUTCDate()} ${m} ${d.getUTCFullYear()}, ${d.toISOString().slice(11, 16)} UTC`
}

export const short = (a: string) => (a.startsWith('0x') ? a.slice(0, 6) + '...' + a.slice(-4) : a.slice(0, 4) + '...' + a.slice(-4))
export const now = () => Math.floor(Date.now() / 1000)
