// Jupiter's public data for Solana: charts and the number of holders. It answers in a moment and has far more room than the lists,
// so everything on Solana asks here first. When it does not answer, GeckoTerminal is asked as before.
import { now } from '../util/num.ts'

const CHARTS = 'https://datapi.jup.ag/v2/charts', TOKENS = 'https://lite-api.jup.ag/tokens/v2/search'
const NAMES = { 300: '5_MINUTE', 3600: '1_HOUR' } as const
let restUntil = 0

async function get(url: string, ms: number): Promise<any> {
  if (Date.now() < restUntil) throw new Error('busy')
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(ms) })
  if (r.status === 429) { restUntil = Date.now() + 10_000; throw new Error('busy') }
  if (!r.ok) throw new Error('status ' + r.status)
  return r.json()
}

/** Candles as [time, open, high, low, close, volume in dollars], oldest first. */
export async function jupCandles(mint: string, step: 300 | 3600, count = step === 300 ? 800 : 720): Promise<number[][]> {
  const to = now()
  const j = await get(`${CHARTS}/${mint}?interval=${NAMES[step]}&baseAsset=${mint}&from=${(to - step * count) * 1000}&to=${to * 1000}&candles=${count}&type=price`, 6000)
  return (j?.candles ?? []).map((c: any) => [c.time, c.open, c.high, c.low, c.close, c.volume ?? 0].map(Number)).filter((c: number[]) => c.every(Number.isFinite) && c[0]! > 0 && c[4]! > 0)
}

/** The number of holders of up to 100 tokens in one call. */
export async function jupHolders(mints: string[]): Promise<Map<string, number>> {
  const j = await get(`${TOKENS}?query=${mints.slice(0, 100).join(',')}`, 10_000), ask = new Set(mints), out = new Map<string, number>()
  for (const t of Array.isArray(j) ? j : []) if (ask.has(t?.id) && Number.isInteger(t.holderCount) && t.holderCount > 0) out.set(t.id, t.holderCount)
  return out
}
export const jupReset = () => { restUntil = 0 }
