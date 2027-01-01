// Jupiter's public data for Solana: lists, prices, holders, charts, trades and pools. It answers in a moment and has far more room
// than GeckoTerminal, so everything on Solana asks here first. When it does not answer, GeckoTerminal is asked.
import { now } from '../util/num.ts'

const DATA = 'https://datapi.jup.ag', TOKENS = 'https://lite-api.jup.ag/tokens/v2'
const NAMES = { 300: '5_MINUTE', 3600: '1_HOUR' } as const
/** When a server asked for a rest, by server: a busy list does not hold up the charts. */
const rest = new Map<string, number>()

async function get(url: string, ms: number): Promise<any> {
  const host = new URL(url).host
  if (Date.now() < (rest.get(host) ?? 0)) throw new Error('busy')
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(ms) })
  if (r.status === 429) { rest.set(host, Date.now() + 10_000); throw new Error('busy') }
  if (!r.ok) throw new Error('status ' + r.status)
  return r.json()
}

/** Candles as [time, open, high, low, close, volume in dollars], oldest first. */
export async function jupCandles(mint: string, step: 300 | 3600, count = step === 300 ? 800 : 720): Promise<number[][]> {
  const to = now()
  const j = await get(`${DATA}/v2/charts/${mint}?interval=${NAMES[step]}&baseAsset=${mint}&from=${(to - step * count) * 1000}&to=${to * 1000}&candles=${count}&type=price`, 6000)
  return (j?.candles ?? []).map((c: any) => [c.time, c.open, c.high, c.low, c.close, c.volume ?? 0].map(Number)).filter((c: number[]) => c.every(Number.isFinite) && c[0]! > 0 && c[4]! > 0)
}

interface Stats { priceChange?: number; buyVolume?: number; sellVolume?: number; numBuys?: number; numSells?: number; numTraders?: number }
export interface JupToken {
  id: string; name?: string; symbol?: string; decimals: number; totalSupply?: number; launchpad?: string; graduatedPool?: string; holderCount?: number; mcap?: number; fdv?: number; usdPrice?: number; liquidity?: number
  stats5m?: Stats; stats1h?: Stats; stats6h?: Stats; stats24h?: Stats; firstPool?: { id: string; createdAt: string }; audit?: { topHoldersPercentage?: number }
}
export interface JupTrade { type: 'buy' | 'sell'; usdVolume: number; usdPrice: number; amount: number; traderAddress: string; txHash: string; actionId: string; timestamp: string }
export interface JupPool { id: string; dex: string; type: string; quoteAsset: string; createdAt: string; liquidity?: number }
const rows = <T>(j: any): T[] => (Array.isArray(j) ? j : [])

/** Everything about up to 100 tokens in one call. */
export const jupTokens = async (mints: string[]) => { const ask = new Set(mints); return rows<JupToken>(await get(`${TOKENS}/search?query=${mints.slice(0, 100).join(',')}`, 10_000)).filter(t => ask.has(t?.id)) }
export const JUP_LISTS = ['toptrending/1h', 'toptraded/24h', 'recent', 'toptrending/24h'] as const
export const jupList = async (name: (typeof JUP_LISTS)[number]) => rows<JupToken>(await get(`${TOKENS}/${name}?limit=100`, 10_000))
export const jupTrades = async (mint: string) => rows<JupTrade>((await get(`${DATA}/v1/txs/${mint}?limit=100`, 6000))?.txs)
export const jupPools = async (mint: string) => rows<JupPool>((await get(`${DATA}/v1/pools?assetIds=${mint}`, 6000))?.pools).sort((a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0))
/** The hundred biggest wallets, pools among them. */
export const jupBiggest = async (mint: string) => rows<{ address: string; amount: number }>((await get(`${DATA}/v1/holders/${mint}`, 5000))?.holders).filter(h => h?.address && h.amount > 0)
export const jupReset = () => rest.clear()
