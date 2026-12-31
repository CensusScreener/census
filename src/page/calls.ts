// Calls: a price saved from the chain at the block of the burn, and what became of it. Nothing here can be edited or removed.
import { db } from '../db.ts'
import { chainById, config } from '../config.ts'
import { averagePrice, priceAt, getToken, type Token } from '../market/store.ts'
import { devWallets } from '../token/dev.ts'
import { fetchCandles, fetchToken } from '../source/gecko.ts'
import { money, now, span } from '../util/num.ts'

export interface Call { id: number; chain: number; token: string; ref: string; caller: string; tx: string; block: number; at: number; spot: number | null; entry: number | null; liquidity: number | null; own: number; r1: number | null; r2: number | null; result: number | null; void: string | null }

/** Why a call on this token would not count now, or null. Asked before the burn, and again at its block. */
export function whyNot(t: Token, caller: string | null, at = now(), self = 0): string | null {
  const c = config.calls
  if (!t.price || !t.price_at) return 'There is no price for this token yet.'
  if (at - t.price_at > 6 * 3600 && at >= now() - 60) return 'This token has not traded for hours.'
  if ((t.liquidity ?? 0) < c.minLiquidityUsd) return `Calls count from ${money(c.minLiquidityUsd)} of liquidity. This token has ${money(t.liquidity ?? 0)}.`
  if (!t.created_at || at - t.created_at < c.minAgeMinutes * 60) return t.created_at ? `Calls count when a token is at least ${span(c.minAgeMinutes * 60)} old.` : null
  if (t.holders !== null && t.holders < c.minHolders) return `Calls count from ${c.minHolders} holders. This token has ${t.holders}.`
  if (caller) {
    const last = db.get<Call>('SELECT * FROM calls WHERE chain=? AND token=? AND caller=? AND void IS NULL AND at>? AND id<>? ORDER BY id DESC LIMIT 1', t.chain, t.address, caller, at - c.sameTokenHours * 3600, self)
    if (last) return `This wallet called this token in the last ${c.sameTokenHours} hours.`
  }
  return null
}

/** Books a call from its burn. The entry is the higher of the price at that moment and the half hour before it, so calling into a dip one made oneself, or right after a jump, wins nothing. */
export function bookCall(t: Token, x: { ref: string; caller: string; tx: string; block: number; at: number }): void {
  const spot = priceAt(t.id, x.at) ?? t.price
  const avg = averagePrice(t.id, x.at - 1800, x.at)
  const entry = spot === null ? null : Math.max(spot, avg ?? 0)
  const no = whyNot(t, x.caller, x.at)
  db.run('INSERT OR IGNORE INTO calls(chain,token,ref,caller,tx,block,at,spot,entry,liquidity,own,void) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', t.chain, t.address, x.ref, x.caller, x.tx, x.block, x.at, spot, entry, t.liquidity, devWallets(t.id).includes(x.caller) ? 1 : 0, no)
}

/** What a call made, in percent, measured on the average price of half an hour. */
export function returnAt(c: Call, price: number | null, liquidityNow: number | null): number | null {
  if (c.entry === null || price === null) return null
  let r = (price / c.entry - 1) * 100
  const left = c.liquidity ? ((liquidityNow ?? 0) / c.liquidity) * 10_000 : 0
  if (left < 500) return -100
  // a gain nobody could have taken out does not count as one
  if (left < config.calls.minLiquidityLeftBps) r = Math.min(r, 0)
  return Math.max(-100, Math.min(config.calls.capResultPct, r))
}

export async function settleCalls(at = now()): Promise<number> {
  const [h1, h2] = config.calls.measureHours as [number, number]
  const due = db.all<Call>('SELECT * FROM calls WHERE void IS NULL AND ((r1 IS NULL AND at<=?) OR (r1 IS NOT NULL AND r2 IS NULL AND at<=?)) ORDER BY at LIMIT 40', at - h1 * 3600, at - h2 * 3600)
  let n = 0
  for (const c of due) {
    const t = getToken(c.chain, c.token), first = c.r1 === null, end = c.at + (first ? h1 : h2) * 3600
    if (!t) continue
    if (t.source === 'api') { try { await fetchToken(chainById.get(t.chain)!, t.address, false); await fetchCandles(t, first ? 300 : 3600) } catch { continue } }
    const r = returnAt(c, averagePrice(t.id, end - 1800, end) ?? priceAt(t.id, end), t.liquidity)
    if (r === null) continue
    if (first) db.run('UPDATE calls SET r1=? WHERE id=?', r, c.id)
    else db.run('UPDATE calls SET r2=?, result=? WHERE id=?', r, (c.r1! + r) / 2, c.id)
    n++
  }
  return n
}

export interface Caller { caller: string; calls: number; settled: number; tokens: number; average: number | null; good: number; best: number | null; worst: number | null; score: number; ranked: boolean }
function record(rows: Call[]): Omit<Caller, 'caller'> {
  const mine = rows.filter(c => !c.void && !c.own), done = mine.filter(c => c.result !== null)
  const sum = done.reduce((a, c) => a + c.result!, 0), tokens = new Set(done.map(c => c.chain + c.token)).size, k = config.calls
  return {
    calls: rows.length, settled: done.length, tokens, average: done.length ? sum / done.length : null, good: done.filter(c => c.result! > 0).length,
    best: done.length ? Math.max(...done.map(c => c.result!)) : null, worst: done.length ? Math.min(...done.map(c => c.result!)) : null,
    // the average, pulled towards zero as long as there are few calls behind it
    score: sum / (done.length + k.rankShrink), ranked: done.length >= k.rankMinCalls && tokens >= k.rankMinTokens,
  }
}
export const callsBy = (caller: string, n = 200) => db.all<Call>('SELECT * FROM calls WHERE caller=? ORDER BY id DESC LIMIT ?', caller, n)
export const callsOn = (chain: number, token: string, n = 50) => db.all<Call>('SELECT * FROM calls WHERE chain=? AND token=? ORDER BY id DESC LIMIT ?', chain, token, n)
export const latestCalls = (n = 40) => db.all<Call>('SELECT * FROM calls ORDER BY id DESC LIMIT ?', n)
export const recordOf = (caller: string): Caller => ({ caller, ...record(callsBy(caller, 5000)) })
export function ranking(n = 50): Caller[] {
  const by = new Map<string, Call[]>()
  for (const c of db.all<Call>('SELECT * FROM calls')) { const l = by.get(c.caller); if (l) l.push(c); else by.set(c.caller, [c]) }
  return [...by].map(([caller, rows]) => ({ caller, ...record(rows) })).sort((a, b) => Number(b.ranked) - Number(a.ranked) || b.score - a.score || b.calls - a.calls).slice(0, n)
}
/** Where a call stands right now, before it is settled. */
export const standNow = (c: Call, t: Token | undefined) => (t && t.price && c.entry ? (t.price / c.entry - 1) * 100 : null)
