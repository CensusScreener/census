// The board of Solana: what trades, what it costs and who holds it, from Jupiter. Coins on Pump.fun's curve are read from Solana itself (chain/solana.ts).
import { chainById, config } from '../config.ts'
import { db } from '../db.ts'
import { list, TABS } from '../market/lists.ts'
import { addPool, addToken, getToken, score, setToken, tokenById, type Token } from '../market/store.ts'
import { now } from '../util/num.ts'
import { fetchCandles } from './gecko.ts'
import { JUP_LISTS, jupList, jupPools, jupTokens, jupTrades, type JupToken } from './jupiter.ts'

const SOL = config.relay.solana
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const secs = (s?: string) => { const t = s ? Math.floor(Date.parse(s) / 1000) : NaN; return Number.isFinite(t) ? t : null }

/** Books tokens as Jupiter describes them. */
export function takeJup(got: JupToken[]): Token[] {
  const c = chainById.get(SOL)!, t = now(), out: Token[] = []
  db.tx(() => {
    for (const j of got) {
      if (!j?.id || j.id === c.wrapped || c.stables.includes(j.id)) continue
      const price = num(j.usdPrice), made = secs(j.firstPool?.createdAt), pump = j.launchpad === 'pump.fun'
      // a coin that is still on Pump.fun's curve is entered by the reader of Solana, with its curve
      const k = getToken(SOL, j.id) ?? (price && (!pump || j.graduatedPool) ? addToken({ chain: SOL, address: j.id, name: j.name, symbol: j.symbol, decimals: j.decimals, source: 'api', created_at: made, pad: pump ? 'pump' : null, pad_state: pump ? 'dex' : null }) : undefined)
      if (!k || !price) continue
      const sum = (s?: { buyVolume?: number; sellVolume?: number }) => (num(s?.buyVolume) ?? 0) + (num(s?.sellVolume) ?? 0), did = (s?: { numBuys?: number; numSells?: number }) => (num(s?.numBuys) ?? 0) + (num(s?.numSells) ?? 0)
      const last = did(j.stats5m) ? t : did(j.stats1h) ? t - 1800 : did(j.stats6h) ? t - 3 * 3600 : did(j.stats24h) ? t - 12 * 3600 : null
      const patch: Partial<Token> = {
        ch5m: num(j.stats5m?.priceChange), ch1h: num(j.stats1h?.priceChange), ch6h: num(j.stats6h?.priceChange), ch24h: num(j.stats24h?.priceChange),
        vol5m: sum(j.stats5m), vol1h: sum(j.stats1h), vol6h: sum(j.stats6h), vol24h: sum(j.stats24h),
        buys24h: num(j.stats24h?.numBuys) ?? 0, sells24h: num(j.stats24h?.numSells) ?? 0, traders24h: num(j.stats24h?.numTraders) ?? 0, stats_at: t,
      }
      if (last && last > (k.last_trade ?? 0)) patch.last_trade = last
      if (num(j.holderCount)) patch.holders = j.holderCount!
      if (made && (!k.created_at || made < k.created_at)) patch.created_at = made
      if (k.pad_state === 'curve' && j.graduatedPool) { patch.pad_state = 'dex'; patch.pad_progress = 100 }
      // on the curve our own reading of the price is the fresher one
      if (k.pad_state !== 'curve' || j.graduatedPool || t - (k.price_at ?? 0) > 120) Object.assign(patch, { price, price_at: t, liquidity: num(j.liquidity) ?? k.liquidity, mcap: num(j.mcap) || num(j.fdv) || null })
      Object.assign(k, patch)
      patch.score = score(k, t)
      setToken(k, patch)
      if (patch.price) db.run('INSERT INTO candles(token,step,t,o,h,l,c) VALUES(?,300,?,?,?,?,?) ON CONFLICT DO UPDATE SET h=max(h,excluded.h),l=min(l,excluded.l),c=excluded.c', k.id, t - (t % 300), price, price, price, price)
      out.push(k)
    }
  })
  return out
}

/** The pool with the most money in it. */
export async function findPool(t: Token): Promise<void> {
  const p = (await jupPools(t.address))[0]
  if (!p || t.pad_state === 'curve') return
  const dex = p.type === 'pumpfun-amm' ? 'PumpSwap' : p.dex
  setToken(t, { pool: addPool({ chain: SOL, key: p.id, kind: 'api', dex, token: t.id, token0: t.address, token1: p.quoteAsset, base0: 1, quote: p.quoteAsset, created_at: secs(p.createdAt) }).id })
}

const small = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return h % 1_000_000_000 }
export async function solanaTrades(t: Token): Promise<number> {
  const got = await jupTrades(t.address)
  db.tx(() => {
    for (const x of got) {
      const at = secs(x.timestamp), price = num(x.usdPrice), amount = num(x.amount), slot = Number(String(x.actionId).slice(0, -9))
      if (!at || !price || !amount || !slot) continue
      db.run('INSERT OR IGNORE INTO trades(token,block,idx,ts,tx,buy,usd,amount,price,wallet,pool) VALUES(?,?,?,?,?,?,?,?,?,?,?)', t.id, slot, small(x.actionId), at, x.txHash, x.type === 'buy' ? 1 : 0, num(x.usdVolume) ?? 0,
        BigInt(Math.round(amount * 10 ** Math.min(t.decimals, 9))) * 10n ** BigInt(Math.max(0, t.decimals - 9)) + '', price, x.traderAddress, t.pool)
    }
  })
  return got.length
}

export class SolanaLists {
  onTrades: ((ids: number[]) => void) | null = null
  private stop = false
  private turn = 0
  end() { this.stop = true }

  /** One list, and a hundred of the rows people see first. */
  async round() {
    const n = this.turn++
    if (n % 2 === 0) this.tell(takeJup(await jupList(JUP_LISTS[(n / 2) % JUP_LISTS.length]!)))
    const seen = new Map<number, Token>()
    for (const tab of TABS) for (const t of list({ tab, chain: SOL, n: tab === 'trending' ? 100 : 50 })) seen.set(t.id, t)
    const all = [...seen.values()], parts = Math.max(1, Math.ceil(all.length / 100)), i = n % 2 === 0 ? 0 : ((n - 1) / 2) % parts, part = all.slice(i * 100, i * 100 + 100)
    if (part.length) {
      const got = await jupTokens(part.map(t => t.address)), ids = new Set(got.filter(t => num(t.usdPrice)).map(t => t.id))
      this.tell(takeJup(got))
      // what has no price there any more does not stand in the lists either
      if (got.length) for (const r of part) if (!ids.has(r.address) && r.score > 0) { const t = tokenById(r.id); if (t) setToken(t, { score: 0 }) }
    }
  }
  /** Pools and the small charts of the rows that have none yet. */
  async fill() {
    const first = list({ tab: 'trending', chain: SOL, n: 100 })
    for (const r of first.filter(t => !t.pool).slice(0, 6)) { const t = tokenById(r.id); if (t) await findPool(t).catch(() => {}) }
    const t = now()
    const old = first.filter(r => !r.spark || r.spark.startsWith('~') || t - (db.get<{ t: number | null }>('SELECT max(t) t FROM candles WHERE token=? AND step=3600', r.id)?.t ?? 0) > 7200)
    for (const r of old.slice(0, 12)) { const k = tokenById(r.id); if (k) await fetchCandles(k, 3600).catch(() => {}) }
  }
  private tell(l: Token[]) { if (l.length) this.onTrades?.(l.map(t => t.id)) }
  async run() {
    while (!this.stop) {
      const at = Date.now()
      try { await this.round(); await this.fill() } catch { /* the next round tries again */ }
      await new Promise(r => setTimeout(r, Math.max(2000, 10_000 - (Date.now() - at))).unref())
    }
  }
}
