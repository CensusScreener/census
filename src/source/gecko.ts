// GeckoTerminal's public API. Lists and charts for Solana and BNB Chain, and a second leg when our own reading of a chain stands still.
// Without an account it takes about 10 calls a minute from one address, so there is one queue: what a visitor is waiting for goes first.
// With GECKO_KEY (a paid CoinGecko plan) the same questions go to their paid address, with far more room.
import { config, chainById, type ChainConfig } from '../config.ts'
import { db } from '../db.ts'
import { addPool, addToken, getToken, poolById, setPool, setToken, tokenById, type Token } from '../market/store.ts'
import { score } from '../market/store.ts'
import { liveLiquidity, moveBy, readLive } from '../chain/pools.ts'
import { now } from '../util/num.ts'
import { jupCandles, jupTokens } from './jupiter.ts'
import { findPool, solanaTrades, takeJup } from './solana.ts'

const KEY = process.env.GECKO_KEY ?? ''
const BASE = KEY ? 'https://pro-api.coingecko.com/api/v3/onchain' : 'https://api.geckoterminal.com/api/v2'
const HEAD: Record<string, string> = KEY ? { accept: 'application/json', 'x-cg-pro-api-key': KEY } : { accept: 'application/json;version=20230203' }
const TOP = KEY ? 240 : 10
interface Job { path: string; done: (v: any) => void; fail: (e: Error) => void; urgent: boolean; at: number }
const queue: Job[] = []
const stats = { ok: 0, bad: 0, lastOk: 0, error: '' }
let timer: NodeJS.Timeout | null = null
let restUntil = 0
/** When the calls of the last minute went out. Visitors may use almost all of the minute, the lists only half of it. */
const sent: number[] = []
let most = KEY ? TOP : 7

function next() {
  timer = null
  const t = Date.now()
  while (sent.length && t - sent[0]! > 60_000) sent.shift()
  if (t < restUntil) return plan()
  const i = queue.findIndex(j => j.urgent)
  if (i < 0 ? sent.length >= most / 2 : sent.length >= most) return plan()
  const j = queue.splice(i < 0 ? 0 : i, 1)[0]
  if (!j) return
  sent.push(t)
  fetch(BASE + j.path, { headers: HEAD, signal: AbortSignal.timeout(12_000) })
    .then(async r => {
      if (r.status === 429) { restUntil = Date.now() + 12_000; most = Math.max(5, most - 1); throw new Error('busy') }
      if (r.status === 404) return null
      if (!r.ok) throw new Error('HTTP ' + r.status)
      most = Math.min(TOP, most + 0.1)
      return r.json()
    })
    .then(v => { stats.ok++; stats.lastOk = now(); stats.error = ''; j.done(v) }, e => { stats.bad++; stats.error = e.message; j.fail(e) })
  plan()
}
/** Two calls never go out closer than 250 ms, and the lists keep more room between theirs. */
function plan() {
  if (timer || !queue.length) return
  const t = Date.now(), urgent = queue.some(j => j.urgent)
  const room = urgent ? most : most / 2
  const wait = sent.length >= room ? Math.max(250, sent[sent.length - Math.ceil(room)]! + 60_050 - t) : urgent ? 250 : 1500
  timer = setTimeout(next, Math.max(wait, restUntil - t))
}

const cache = new Map<string, { at: number; v: Promise<any> }>()
export function gecko(path: string, urgent = false, keepSeconds = 60): Promise<any> {
  const hit = cache.get(path)
  if (hit && Date.now() - hit.at < keepSeconds * 1000) return hit.v
  if (queue.length > 120) return Promise.reject(new Error('busy'))
  const v = new Promise<any>((done, fail) => { queue.push({ path, done, fail, urgent, at: Date.now() }) })
  v.catch(() => { if (cache.get(path)?.v === v) cache.delete(path) })
  if (cache.size > 2000) cache.clear()
  cache.set(path, { at: Date.now(), v })
  if (urgent && timer) { clearTimeout(timer); timer = null }
  if (!timer) timer = setTimeout(next, Math.max(0, restUntil - Date.now()))
  return v
}
export const geckoHealth = () => ({ answered: stats.ok, failed: stats.bad, waiting: queue.length, lastOk: stats.lastOk, error: stats.error })
export const geckoReset = () => { if (timer) clearTimeout(timer); timer = null; queue.length = 0; sent.length = 0; cache.clear() }

const f = (v: unknown): number | null => { const n = Number(v); return v === null || v === undefined || !Number.isFinite(n) ? null : n }
const norm = (c: ChainConfig, id: string) => { const a = id.slice(id.indexOf('_') + 1); return c.id === config.relay.solana ? a : a.toLowerCase() }
const isQuote = (c: ChainConfig, a: string) => a === c.wrapped || a === '0x0000000000000000000000000000000000000000' || c.stables.includes(a)

/** Books pools as they come from the API. Tokens we read from the chain ourselves are only touched when our own number is old. */
export function takePools(c: ChainConfig, body: any): Token[] {
  const names = new Map<string, any>()
  for (const i of body?.included ?? []) names.set(i.type + ':' + i.id, i.attributes)
  const out: Token[] = []
  const t = now()
  db.tx(() => {
    for (const p of body?.data ?? []) {
      const a = p.attributes, r = p.relationships
      if (!r?.base_token?.data || !r?.quote_token?.data) continue
      let own = norm(c, r.base_token.data.id), other = norm(c, r.quote_token.data.id), flip = false
      if (isQuote(c, own)) {
        if (isQuote(c, other)) continue
        ;[own, other, flip] = [other, own, true]
      }
      const n = names.get('token:' + (flip ? r.quote_token.data.id : r.base_token.data.id))
      let price = f(flip ? a.quote_token_price_usd : a.base_token_price_usd)
      const dexId = r.dex?.data?.id ?? '', dex = names.get('dex:' + dexId)?.name ?? dexId
      const made = a.pool_created_at ? Math.floor(Date.parse(a.pool_created_at) / 1000) : null
      const onCurve = dexId === 'pump-fun'
      const old = getToken(c.id, own)
      const k = old ?? addToken({ chain: c.id, address: own, name: n?.name, symbol: n?.symbol, decimals: n?.decimals ?? (c.id === config.relay.solana ? 9 : 18), source: 'api', created_at: made, pad: /pump-?fun|pumpswap/.test(dexId) && own.endsWith('pump') ? 'pump' : null, pad_state: onCurve ? 'curve' : /pumpswap/.test(dexId) && own.endsWith('pump') ? 'dex' : null })
      if (old && old.source !== 'api' && t - (old.price_at ?? 0) < 600) continue
      const key = c.id === config.relay.solana ? a.address : String(a.address).toLowerCase()
      const pool = addPool({ chain: c.id, key, kind: 'api', dex, token: k.id, token0: own, token1: other, base0: 1, quote: other, created_at: made })
      const liquidity = liveLiquidity(k.id, pool.id, t) ?? f(a.reserve_in_usd)
      setPool(pool, { liquidity, liquidity_at: t })
      const main = k.pool === pool.id || k.pool === null ? null : poolById(k.pool)
      if (main && (main.liquidity ?? 0) > (liquidity ?? 0) && t - main.liquidity_at < 3600) { out.push(k); continue }
      const sign = flip ? null : 1
      const ch = (w: string) => (sign === null ? null : f(a.price_change_percentage?.[w]))
      const tx = a.transactions?.h24 ?? {}
      const patch: Partial<Token> = {
        pool: pool.id, price, price_at: t, liquidity, mcap: flip ? k.mcap : f(a.market_cap_usd) || f(a.fdv_usd) || null,
        ch5m: ch('m5'), ch1h: ch('h1'), ch6h: ch('h6'), ch24h: ch('h24'),
        vol5m: f(a.volume_usd?.m5) ?? 0, vol1h: f(a.volume_usd?.h1) ?? 0, vol6h: f(a.volume_usd?.h6) ?? 0, vol24h: f(a.volume_usd?.h24) ?? 0,
        buys24h: f(tx.buys) ?? 0, sells24h: f(tx.sells) ?? 0, traders24h: f(tx.unique_traders) ?? Math.max(f(tx.buyers) ?? 0, f(tx.sellers) ?? 0), stats_at: t,
        last_trade: (f(a.transactions?.m5?.buys) ?? 0) + (f(a.transactions?.m5?.sells) ?? 0) > 0 ? t : (f(a.transactions?.h1?.buys) ?? 0) + (f(a.transactions?.h1?.sells) ?? 0) > 0 ? t - 1800 : k.last_trade ?? made,
      }
      // The price we read from the pool a moment ago is the newer one. What the list says around it is carried over to that price.
      if (price && k.price && readLive(k.id, t)) {
        Object.assign(patch, moveBy({ ch5m: patch.ch5m!, ch1h: patch.ch1h!, ch6h: patch.ch6h!, ch24h: patch.ch24h!, mcap: patch.mcap! }, k.price / price), { price: k.price, price_at: k.price_at, last_trade: Math.max(k.last_trade ?? 0, patch.last_trade ?? 0) || null })
        if (flip) patch.mcap = k.mcap
        price = k.price
      }
      if (made && (!k.created_at || made < k.created_at)) patch.created_at = made
      if (k.pad === 'pump' && !onCurve && k.pad_state !== 'dex') { patch.pad_state = 'dex'; patch.pad_progress = 100 }
      if (price && (!k.spark || k.spark.startsWith('~'))) patch.spark = rough(price, patch)
      Object.assign(k, patch)
      patch.score = score(k, t)
      setToken(k, patch)
      if (price) db.run('INSERT INTO candles(token,step,t,o,h,l,c) VALUES(?,300,?,?,?,?,?) ON CONFLICT DO UPDATE SET h=max(h,excluded.h),l=min(l,excluded.l),c=excluded.c', k.id, t - (t % 300), price, price, price, price)
      out.push(k)
    }
  })
  return [...new Set(out)]
}

/** The line of a day from the four changes the list gives, until real candles are there. The ~ marks it as such. */
function rough(price: number, x: Partial<Token>): string | null {
  const back = ([[24, x.ch24h], [6, x.ch6h], [1, x.ch1h], [0, 0]] as [number, number | null | undefined][]).filter((v): v is [number, number] => typeof v[1] === 'number' && v[1] > -100).map(([h, ch]) => [h, price / (1 + ch / 100)] as const)
  if (back.length < 3) return null
  const pts: number[] = []
  for (let h = 23; h >= 0; h--) {
    const i = back.findIndex(b => b[0] <= h), b = back[i]!, a = back[i - 1] ?? b
    pts.push(a === b ? b[1] : b[1] + ((a[1] - b[1]) * (h - b[0])) / (a[0] - b[0]))
  }
  const lo = Math.min(...pts), hi = Math.max(...pts)
  return '~' + pts.map(p => (hi > lo ? Math.round(((p - lo) / (hi - lo)) * 99) : 50)).join(',')
}

const INC = 'include=base_token,quote_token,dex'

/** The pools of one token, best first. Used when somebody opens or looks for a token we do not have. */
export async function fetchToken(c: ChainConfig, address: string, urgent = true): Promise<Token | undefined> {
  if (c.id === config.relay.solana) {
    const t = takeJup(await jupTokens([address]).catch(() => []))[0]
    if (t) { if (!t.pool) await findPool(t).catch(() => {}); return t }
  }
  const j = await gecko(`/networks/${c.gecko}/tokens/${address}/pools?${INC}&page=1`, urgent, 45)
  if (j) takePools(c, j)
  return getToken(c.id, address)
}

export async function searchPools(q: string, c?: ChainConfig): Promise<Token[]> {
  const j = await gecko(`/search/pools?query=${encodeURIComponent(q)}${c ? '&network=' + c.gecko : ''}&${INC}`, true, 120)
  const by = new Map(config.chains.map(x => [x.gecko, x]))
  const out: Token[] = []
  for (const [g, chain] of by) {
    const data = (j?.data ?? []).filter((p: any) => String(p.id).startsWith(g + '_'))
    if (data.length && (!c || c === chain)) out.push(...takePools(chain, { data, included: j.included }))
  }
  return out
}

/** Candles for a token we do not count ourselves. Solana comes from Jupiter, which answers at once. */
export async function fetchCandles(t: Token, step: 300 | 3600): Promise<void> {
  const c = chainById.get(t.chain)!, p = t.pool ? poolById(t.pool) : undefined
  if (c.id === config.relay.solana) { const rows = await jupCandles(t.address, step).catch(() => []); if (rows.length) return keepCandles(t, step, rows) }
  if (!p || p.key.startsWith('flap:')) return
  const unit = step === 300 ? 'minute?aggregate=5' : 'hour?aggregate=1'
  const j = await gecko(`/networks/${c.gecko}/pools/${p.key}/ohlcv/${unit}&limit=${step === 300 ? 576 : 720}&currency=usd&token=${t.address}`, true, step === 300 ? 60 : 600)
  keepCandles(t, step, j?.data?.attributes?.ohlcv_list ?? [])
}
function keepCandles(t: Token, step: number, rows: number[][]) {
  // For a token we count ourselves only the time before our own first candle is filled in.
  if (t.source !== 'api') { const first = db.get<{ t: number | null }>('SELECT min(t) t FROM candles WHERE token=? AND step=?', t.id, step)?.t; if (first) rows = rows.filter(r => r[0]! < first) }
  db.tx(() => {
    for (const [at, o, h, l, cl, v] of rows) if (at && o) db.run('INSERT INTO candles(token,step,t,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET o=excluded.o,h=excluded.h,l=excluded.l,c=excluded.c,v=excluded.v', t.id, step, at, o, h!, l!, cl!, v ?? 0)
  })
  if (rows.length > 1 && t.source === 'api') setToken(t, { spark: spark(rows.map(r => [r[0]!, r[4]!]), now()) })
}
function spark(rows: number[][], t: number): string | null {
  const day = rows.filter(r => r[0]! > t - 86400).sort((a, b) => a[0]! - b[0]!)
  if (day.length < 2) return null
  const first = day[0]![0]!, pts: number[] = []
  let j = 0, last = day[0]![1]!
  for (let i = 1; i <= 24; i++) {
    while (j < day.length && day[j]![0]! <= first + ((t - first) * i) / 24) last = day[j++]![1]!
    pts.push(last)
  }
  const lo = Math.min(...pts), hi = Math.max(...pts)
  return pts.map(p => (hi > lo ? Math.round(((p - lo) / (hi - lo)) * 99) : 50)).join(',')
}

const small = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return h % 1_000_000_000 }
export async function fetchTrades(t: Token): Promise<void> {
  const c = chainById.get(t.chain)!, p = t.pool ? poolById(t.pool) : undefined
  if (c.id === config.relay.solana && (await solanaTrades(t).catch(() => 0))) return
  if (!p) return
  const j = await gecko(`/networks/${c.gecko}/pools/${p.key}/trades?token=${t.address}`, true, 25)
  db.tx(() => {
    for (const x of j?.data ?? []) {
      const a = x.attributes, buy = a.kind === 'buy'
      const amount = f(buy ? a.to_token_amount : a.from_token_amount) ?? 0, price = f(buy ? a.price_to_in_usd : a.price_from_in_usd)
      if (!price) continue
      db.run('INSERT OR IGNORE INTO trades(token,block,idx,ts,tx,buy,usd,amount,price,wallet,pool) VALUES(?,?,?,?,?,?,?,?,?,?,?)', t.id, a.block_number, small(x.id), Math.floor(Date.parse(a.block_timestamp) / 1000), a.tx_hash, buy ? 1 : 0, f(a.volume_in_usd) ?? 0,
        BigInt(Math.round(amount * 10 ** Math.min(t.decimals, 9))) * 10n ** BigInt(Math.max(0, t.decimals - 9)) + '', price, c.id === config.relay.solana ? a.tx_from_address : String(a.tx_from_address).toLowerCase(), p.id)
    }
  })
}

/** A share in percent. When tokens were burned the list sometimes says more than 100, which is no number to show. */
export const shareOf = (v: unknown): number | null => { const x = f(v); return x === null || x < 0 || x > 100 ? null : x }
export interface Info { holders: number | null; top10: number | null; honeypot: boolean | null; mint: boolean | null; freeze: boolean | null; at: number }
export async function fetchInfo(t: Token, urgent = true): Promise<Info | null> {
  const c = chainById.get(t.chain)!
  const j = await gecko(`/networks/${c.gecko}/tokens/${t.address}/info`, urgent, 900)
  const a = j?.data?.attributes
  if (!a) return null
  const flag = (v: unknown) => (v === 'yes' || v === true ? true : v === 'no' || v === false ? false : null)
  const top = shareOf(a.holders?.distribution_percentage?.top_10)
  const info: Info = { holders: f(a.holders?.count), top10: top, honeypot: flag(a.is_honeypot), mint: flag(a.mint_authority), freeze: flag(a.freeze_authority), at: now() }
  if (!t.ledger) setToken(t, { holders: info.holders ?? t.holders, top10: info.top10 })
  return info
}

/** Prices for up to 30 tokens in one call. */
export async function refreshMany(c: ChainConfig, addresses: string[]): Promise<void> {
  if (c.id === config.relay.solana) { const l = await jupTokens(addresses.slice(0, 30)).catch(() => []); if (l.length) { takeJup(l); return } }
  const j = await gecko(`/networks/${c.gecko}/tokens/multi/${addresses.slice(0, 30).join(',')}?include=top_pools`, false, 30)
  const pools = (j?.included ?? []).filter((i: any) => i.type === 'pool')
  if (pools.length) takePools(c, { data: pools, included: (j.data ?? []).map((d: any) => ({ type: 'token', id: d.id, attributes: d.attributes })) })
}

export class GeckoLists {
  private stop = false
  private round = 0
  private chains: () => ChainConfig[]
  onTrades: ((ids: number[]) => void) | null = null
  constructor(chains: () => ChainConfig[]) { this.chains = chains }
  end() { this.stop = true }
  async run() {
    while (!this.stop) {
      const started = Date.now()
      // first of all something to see on the chains that have nothing but lists
      for (const c of this.chains().sort((a, b) => Number(b.mode === 'api') - Number(a.mode === 'api'))) {
        if (!this.chains().includes(c)) continue
        // the first page of what is trending in every round, the others take turns
        const turns = [`new_pools?${INC}&page=1`, `pools?${INC}&page=${1 + (Math.floor(this.round / 3) % 5)}`, `trending_pools?${INC}&page=${2 + (Math.floor(this.round / 3) % 4)}`]
        const paths = [`trending_pools?${INC}&page=1`, ...(!this.round ? [] : KEY ? turns : [turns[this.round % 3]!])]
        for (const p of paths) {
          if (this.stop) return
          try {
            const got = takePools(c, await gecko(`/networks/${c.gecko}/${p}`, false, 30))
            if (got.length) this.onTrades?.(got.map(t => t.id))
          } catch { /* the next round tries again */ }
        }
        if (!this.round) continue
        // charts for the first rows that have none yet, one a round
        const many = KEY || this.round % 2 ? 1 : 0
        const bare = db.all<{ id: number }>("SELECT id FROM tokens WHERE chain=? AND source='api' AND score>0 AND (spark IS NULL OR spark LIKE '~%' OR stats_at-3600>coalesce((SELECT max(t) FROM candles WHERE token=tokens.id AND step=3600),0)) ORDER BY score DESC LIMIT ?", c.id, many)
        for (const b of bare) { const t = tokenById(b.id); if (t) await fetchCandles(t, 3600).catch(() => {}) }
      }
      this.round++
      await new Promise(r => setTimeout(r, this.round === 1 ? 1000 : Math.max(1000, 45_000 - (Date.now() - started))))
    }
  }
}
