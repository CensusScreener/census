// The board: trending, new, on a curve, top. Payment has no place in any of these queries.
import { db } from '../db.ts'
import { config } from '../config.ts'
import type { Token } from './store.ts'
import { now } from '../util/num.ts'

export const TABS = ['trending', 'new', 'curve', 'top'] as const
export type Tab = (typeof TABS)[number]
export const SORTS: Record<string, string> = { price: 'price', '1h': 'ch1h', '24h': 'ch24h', volume: 'vol24h', liquidity: 'liquidity', cap: 'mcap', holders: 'holders', age: 'created_at', progress: 'pad_progress' }

export interface Query { tab: Tab; chain?: number; sort?: string; up?: boolean; minLiquidity?: number; minVolume?: number; minHolders?: number; maxAge?: number; pad?: string; page?: boolean; n?: number; from?: number }

export function list(q: Query): Token[] {
  const b = config.board, w: string[] = [], a: (string | number)[] = [], t = now()
  if (q.chain) { w.push('chain=?'); a.push(q.chain) }
  let order: string
  if (q.tab === 'trending') { w.push('score>0', 'last_trade>?'); a.push(t - 86400); order = 'score DESC' }
  else if (q.tab === 'new') { w.push('created_at IS NOT NULL', 'price IS NOT NULL', "name<>''"); order = 'created_at DESC, id DESC' }
  else if (q.tab === 'curve') { w.push("pad_state='curve'", 'price IS NOT NULL', 'last_trade>?', 'pad_progress<100'); a.push(t - 21600); order = 'pad_progress DESC, id DESC' }
  else {
    // volume only counts here with real liquidity under it and enough different wallets behind it
    w.push('last_trade>?', 'liquidity>=?', '(traders24h>=? OR (traders24h=0 AND buys24h+sells24h>=?))'); a.push(t - 86400, b.minLiquidityTopUsd, b.minTradersTrending * 2, b.minTradersTrending * 16)
    order = `min(vol24h, liquidity*${Number(b.maxVolumeToLiquidity)}) DESC`
  }
  if (q.minLiquidity) { w.push('liquidity>=?'); a.push(q.minLiquidity) }
  if (q.minVolume) { w.push('vol24h>=?'); a.push(q.minVolume) }
  if (q.minHolders) { w.push('holders>=?'); a.push(q.minHolders) }
  if (q.maxAge) { w.push('created_at>?'); a.push(t - q.maxAge) }
  if (q.pad) { w.push('pad=?'); a.push(q.pad) }
  if (q.page) w.push('page=1')
  if (q.sort && SORTS[q.sort]) { w.push(SORTS[q.sort] + ' IS NOT NULL'); order = `${SORTS[q.sort]} ${q.up ? 'ASC' : 'DESC'}, id DESC` }
  const n = Math.min(q.n ?? b.pageSize, 100)
  return db.all<Token>(`SELECT * FROM tokens WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, ...a, n, Math.min(q.from ?? 0, 5000))
}

/** Name or ticker, best known first. Lookalikes come right under the one with the most liquidity, and the page says how many share a ticker. */
export function search(text: string, chain?: number, n = 30): Token[] {
  const words = text.normalize('NFC').replace(/["*^$]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 5)
  if (!words.length) return []
  const exact = text.trim().replace(/^\$/, '')
  const match = words.map(w => `"${w}"*`).join(' ')
  const tail = `${chain ? 'AND t.chain=?' : ''} ORDER BY (t.symbol=? COLLATE NOCASE) DESC, coalesce(t.liquidity,0)*min(1,coalesce(t.traders24h,0)+0.05) DESC, t.id DESC LIMIT ?`
  const args = chain ? [chain, exact, n] : [exact, n]
  const seen = new Map<number, Token>()
  try { for (const t of db.all<Token>(`SELECT t.* FROM token_words f JOIN tokens t ON t.id=f.rowid WHERE token_words MATCH ? ${tail}`, match, ...args)) seen.set(t.id, t) } catch { /* only signs, no letters */ }
  if (seen.size < n) for (const t of db.all<Token>(`SELECT t.* FROM tokens t WHERE t.symbol=? COLLATE NOCASE ${tail}`, exact, ...args)) seen.set(t.id, t)
  return [...seen.values()].slice(0, n)
}
export const byAddress = (address: string): Token[] => db.all<Token>('SELECT * FROM tokens WHERE address IN (?,?) ORDER BY coalesce(liquidity,0) DESC', address, address.toLowerCase())
export const sameTicker = (t: Token): number => (t.symbol ? db.get<{ n: number }>('SELECT count(*) n FROM tokens WHERE chain=? AND symbol=? COLLATE NOCASE AND id<>?', t.chain, t.symbol, t.id)!.n : 0)
export const counts = () => db.all<{ chain: number; n: number }>('SELECT chain, count(*) n FROM tokens GROUP BY chain')
