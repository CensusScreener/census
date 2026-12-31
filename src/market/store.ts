// Tokens, pools, trades and candles. The chain readers hand in what they saw, in order; this file keeps the books.
import { db } from '../db.ts'
import { config, isSolana } from '../config.ts'
import { clean } from '../util/text.ts'
import { now } from '../util/num.ts'

export interface Token {
  id: number; chain: number; address: string; name: string; symbol: string; decimals: number; supply: string; gone: string
  created_at: number | null; created_block: number | null; seen_at: number
  pad: string | null; pad_state: string | null; pad_progress: number | null; pad_meta: string | null; creator: string | null
  source: string; ledger: number; pool: number | null; price: number | null; price_at: number | null; liquidity: number | null; mcap: number | null
  holders: number | null; top10: number | null; ch5m: number | null; ch1h: number | null; ch6h: number | null; ch24h: number | null
  vol5m: number; vol1h: number; vol6h: number; vol24h: number; buys24h: number; sells24h: number; traders24h: number
  last_trade: number | null; stats_at: number; score: number; spark: string | null; page: number
}
export interface Pool {
  id: number; chain: number; key: string; kind: 'v2' | 'v3' | 'v4' | 'flap' | 'api' | 'none'; dex: string; token: number | null; token0: string | null; token1: string | null
  base0: number | null; quote: string | null; fee: number | null; spacing: number | null; hooks: string | null; sqrt: number | null
  liquidity: number | null; liquidity_at: number; ticks: number; created_at: number | null; created_block: number | null; ok: number
}
export interface Trade { block: number; idx: number; ts: number; tx: string; buy: boolean; usd: number; amount: bigint; price: number; wallet: string | null; pool: number }

const byAddress = new Map<string, Token>()
const byId = new Map<number, Token>()
const pools = new Map<string, Pool>()
const LIMIT = 60_000

const keep = (t: Token) => {
  if (byId.size > LIMIT) { byId.clear(); byAddress.clear() }
  byId.set(t.id, t)
  byAddress.set(t.chain + ':' + t.address, t)
  return t
}

export function getToken(chain: number, address: string): Token | undefined {
  const hit = byAddress.get(chain + ':' + address)
  if (hit) return hit
  const row = db.get<Token>('SELECT * FROM tokens WHERE chain=? AND address=?', chain, address)
  return row && keep({ ...row })
}
export function tokenById(id: number): Token | undefined {
  const hit = byId.get(id)
  if (hit) return hit
  const row = db.get<Token>('SELECT * FROM tokens WHERE id=?', id)
  return row && keep({ ...row })
}

export interface NewToken {
  chain: number; address: string; name?: string; symbol?: string; decimals?: number; supply?: string; created_at?: number | null; created_block?: number | null
  pad?: string | null; pad_state?: string | null; pad_progress?: number | null; pad_meta?: string | null; creator?: string | null; source?: string; ledger?: number
}
export function addToken(n: NewToken): Token {
  const old = getToken(n.chain, n.address)
  if (old) return old
  const id = db.id(
    `INSERT INTO tokens(chain,address,name,symbol,decimals,supply,created_at,created_block,seen_at,pad,pad_state,pad_progress,pad_meta,creator,source,ledger,page)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT count(*) FROM pages WHERE chain=? AND token=? AND on_at IS NOT NULL))`,
    n.chain, n.address, clean(n.name, 40), clean(n.symbol, 16), n.decimals ?? 18, n.supply ?? '0', n.created_at ?? null, n.created_block ?? null, now(),
    n.pad ?? null, n.pad_state ?? null, n.pad_progress ?? null, n.pad_meta ?? null, n.creator ?? null, n.source ?? 'chain', n.ledger ?? 0, n.chain, n.address)
  return keep({ ...db.get<Token>('SELECT * FROM tokens WHERE id=?', id)! })
}

/** Changes the row and the copy in memory together. */
export function setToken(t: Token, patch: Partial<Token>) {
  const k = Object.keys(patch) as (keyof Token)[]
  if (!k.length) return
  Object.assign(t, patch)
  db.run(`UPDATE tokens SET ${k.map(x => x + '=?').join(',')} WHERE id=?`, ...k.map(x => patch[x] as any), t.id)
}

export function getPool(chain: number, key: string): Pool | undefined {
  const k = chain + ':' + key
  const hit = pools.get(k)
  if (hit) return hit
  const row = db.get<Pool>('SELECT * FROM pools WHERE chain=? AND key=?', chain, key)
  if (!row) return undefined
  if (pools.size > LIMIT) pools.clear()
  const p = { ...row }
  pools.set(k, p)
  return p
}
export function poolById(id: number): Pool | undefined {
  const r = db.get<{ chain: number; key: string }>('SELECT chain,key FROM pools WHERE id=?', id)
  return r && getPool(r.chain, r.key)
}
export function addPool(p: Partial<Pool> & { chain: number; key: string; kind: Pool['kind'] }): Pool {
  const old = getPool(p.chain, p.key)
  // What a list said about a pool is replaced by what the pool says itself: lists do not tell which coin comes first in it.
  if (old && old.kind === 'api' && p.kind !== 'api') {
    const { chain: _c, key: _k, ...rest } = p
    setPool(old, { ...rest, dex: p.dex || old.dex, created_at: p.created_at ?? old.created_at, liquidity: null, liquidity_at: 0 } as Partial<Pool>)
    return old
  }
  if (old) return old
  db.run('INSERT INTO pools(chain,key,kind,dex,token,token0,token1,base0,quote,fee,spacing,hooks,sqrt,ticks,created_at,created_block,ok) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    p.chain, p.key, p.kind, p.dex ?? '', p.token ?? null, p.token0 ?? null, p.token1 ?? null, p.base0 ?? null, p.quote ?? null, p.fee ?? null, p.spacing ?? null, p.hooks ?? null, p.sqrt ?? null, p.ticks ?? 0, p.created_at ?? null, p.created_block ?? null, p.ok ?? 1)
  return getPool(p.chain, p.key)!
}
export function setPool(p: Pool, patch: Partial<Pool>) {
  const k = Object.keys(patch) as (keyof Pool)[]
  Object.assign(p, patch)
  db.run(`UPDATE pools SET ${k.map(x => x + '=?').join(',')} WHERE id=?`, ...k.map(x => patch[x] as any), p.id)
}
/** Forget what is in memory, after a rolled back transaction or in tests. */
export function forget() { byAddress.clear(); byId.clear(); pools.clear(); open.clear() }

// ---------------------------------------------------------------- trades and candles

interface Bar { token: number; step: number; t: number; o: number; h: number; l: number; c: number; v: number; b: number; s: number }
const open = new Map<string, Bar>()
export const STEPS = [60, 300, 3600] as const
export const touched = new Set<number>()

function bar(token: number, step: number, ts: number, before: number | null, price: number, usd: number, buy: boolean) {
  const t = ts - (ts % step)
  const k = token + ':' + step + ':' + t
  let x = open.get(k)
  if (!x) open.set(k, (x = { token, step, t, o: before ?? price, h: Math.max(before ?? price, price), l: Math.min(before ?? price, price), c: price, v: 0, b: 0, s: 0 }))
  if (price > x.h) x.h = price
  if (price < x.l) x.l = price
  x.c = price
  x.v += usd
  if (buy) x.b++
  else x.s++
}

/** `sets` is true when the trade happened in the pool the token's price comes from. */
export function addTrade(t: Token, x: Trade, sets: boolean, counted = x.usd) {
  const price = sets || t.price === null ? x.price : t.price
  if (!(price > 0) || !Number.isFinite(price) || !Number.isFinite(x.usd)) return
  const before = t.price
  for (const s of STEPS) if (s !== 60 || x.ts > now() - config.keep.minuteCandleHours * 3600) bar(t.id, s, x.ts, before, price, counted, x.buy)
  t.price = price
  t.price_at = x.ts
  t.last_trade = x.ts
  db.run('INSERT OR IGNORE INTO trades(token,block,idx,ts,tx,buy,usd,amount,price,wallet,pool) VALUES(?,?,?,?,?,?,?,?,?,?,?)', t.id, x.block, x.idx, x.ts, x.tx, x.buy ? 1 : 0, x.usd, x.amount.toString(), x.price, x.wallet, x.pool)
  if (x.wallet) db.run('INSERT INTO traders(token,wallet,last) VALUES(?,?,?) ON CONFLICT DO UPDATE SET last=excluded.last', t.id, x.wallet, x.ts)
  touched.add(t.id)
}

/** Writes the candles that were built up. Call inside the same transaction as the trades. */
export function flushCandles() {
  for (const x of open.values()) {
    db.run(`INSERT INTO candles(token,step,t,o,h,l,c,v,buys,sells) VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(token,step,t) DO UPDATE SET h=max(h,excluded.h), l=min(l,excluded.l), c=excluded.c, v=v+excluded.v, buys=buys+excluded.buys, sells=sells+excluded.sells`,
      x.token, x.step, x.t, x.o, x.h, x.l, x.c, x.v, x.b, x.s)
  }
  open.clear()
}

/** Average price between two moments, by time, from the finest candles that are kept. Null when nothing is known. */
export function averagePrice(token: number, from: number, to: number): number | null {
  for (const step of STEPS) {
    const rows = db.all<{ t: number; h: number; l: number; c: number }>('SELECT t,h,l,c FROM candles WHERE token=? AND step=? AND t>? AND t<=? ORDER BY t', token, step, from - step, to)
    const before = db.get<{ c: number }>('SELECT c FROM candles WHERE token=? AND step=? AND t<=? ORDER BY t DESC LIMIT 1', token, step, from - step)
    if (!rows.length && !before) continue
    let sum = 0, time = 0, last = before?.c ?? rows[0]!.c, at = from
    for (const r of rows) {
      const start = Math.max(r.t, from)
      if (start > at) { sum += last * (start - at); time += start - at }
      const end = Math.min(r.t + step, to)
      if (end > start) { sum += ((r.h + r.l + r.c) / 3) * (end - start); time += end - start }
      last = r.c
      at = Math.max(at, end)
    }
    if (to > at) { sum += last * (to - at); time += to - at }
    if (time > 0) return sum / time
  }
  return null
}

/** The last price at or before a moment. */
export function priceAt(token: number, ts: number): number | null {
  const tr = db.get<{ price: number }>('SELECT price FROM trades WHERE token=? AND ts<=? AND pool=(SELECT pool FROM tokens WHERE id=?) ORDER BY block DESC, idx DESC LIMIT 1', token, ts, token)
  if (tr) return tr.price
  for (const step of STEPS) {
    const c = db.get<{ c: number }>('SELECT c FROM candles WHERE token=? AND step=? AND t<=? ORDER BY t DESC LIMIT 1', token, step, ts - step)
    if (c) return c.c
  }
  return null
}

// ---------------------------------------------------------------- numbers per token

/** Volume, change and trades for the last 24 hours, from candles of five minutes. */
export function refreshStats(id: number, t = now()) {
  const k = tokenById(id)
  if (!k || k.source === 'api') return
  const rows = db.all<{ t: number; o: number; c: number; v: number; buys: number; sells: number }>('SELECT t,o,c,v,buys,sells FROM candles WHERE token=? AND step=300 AND t>? ORDER BY t', id, t - 86400 - 300)
  const sums = [300, 3600, 21600, 86400].map(w => {
    let v = 0, first: number | null = null
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!
      if (r.t + 300 <= t - w) break
      v += r.v
      first = r.o
    }
    return { v, ch: k.price === null ? null : first === null ? 0 : (k.price / first - 1) * 100 }
  })
  let buys = 0, sells = 0
  for (const r of rows) if (r.t + 300 > t - 86400) { buys += r.buys; sells += r.sells }
  const traders = db.get<{ n: number }>('SELECT count(*) n FROM traders WHERE token=? AND last>?', id, t - 86400)!.n
  const supply = BigInt(k.supply) - BigInt(k.gone)
  const mcap = k.price !== null && supply > 0n ? k.price * (Number(supply) / 10 ** k.decimals) : null
  const spark = sparkline(id, t)
  const patch: Partial<Token> = {
    vol5m: sums[0]!.v, vol1h: sums[1]!.v, vol6h: sums[2]!.v, vol24h: sums[3]!.v, ch5m: sums[0]!.ch, ch1h: sums[1]!.ch, ch6h: sums[2]!.ch, ch24h: sums[3]!.ch,
    buys24h: buys, sells24h: sells, traders24h: traders, mcap, stats_at: t, price: k.price, price_at: k.price_at, last_trade: k.last_trade, liquidity: k.liquidity, spark,
  }
  Object.assign(k, patch)
  patch.score = score(k, t)
  setToken(k, patch)
}

/** 24 points of one hour, scaled 0 to 99. */
function sparkline(id: number, t: number): string | null {
  const rows = db.all<{ t: number; o: number; c: number }>('SELECT t,o,c FROM candles WHERE token=? AND step=300 AND t>? ORDER BY t', id, t - 86400)
  if (rows.length < 2) return null
  const first = Math.max(rows[0]!.t, t - 86400), wide = Math.max(t - first, 600)
  const pts: number[] = []
  let j = 0, last = rows[0]!.o
  for (let i = 0; i < 24; i++) {
    const at = first + (wide * (i + 1)) / 24
    while (j < rows.length && rows[j]!.t <= at) last = rows[j++]!.c
    pts.push(last)
  }
  const lo = Math.min(...pts), hi = Math.max(...pts)
  return pts.map(p => (hi > lo ? Math.round(((p - lo) / (hi - lo)) * 99) : 50)).join(',')
}

/**
 * Trending. Counts how many different wallets traded, how much, and how fresh it is.
 * Trading back and forth with oneself moves none of the three far: wallets count by their square root times volume's logarithm,
 * volume counts at most `maxVolumeToLiquidity` times the liquidity, and a pool without real liquidity does not rank at all.
 */
export function score(k: Token, t = now()): number {
  const b = config.board
  if (!k.liquidity || k.liquidity < b.minLiquidityTrendingUsd || !k.last_trade) return 0
  // Without the wallets of a chain at hand, trades stand in for them, at a discount.
  const people = k.traders24h > 0 ? k.traders24h : (k.buys24h + k.sells24h) / 8
  if (people < b.minTradersTrending) return 0
  const cap = k.liquidity * b.maxVolumeToLiquidity
  const vol = Math.min(k.vol24h, cap), fresh = Math.min(k.vol1h, cap / 8)
  const speed = 1 + Math.min(4, (fresh * 24) / Math.max(vol, 1))
  const idle = Math.max(0, t - k.last_trade) / 3600
  return Math.sqrt(people) * Math.log10(1 + vol) * Math.log10(1 + k.liquidity) * speed * Math.exp(-idle / 3)
}

export const isEvm = (chain: number) => !isSolana(chain)
