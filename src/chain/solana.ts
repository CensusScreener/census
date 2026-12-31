// Solana: coins on Pump.fun's curve the moment they are made, and how full their curve is.
// Everything traded on a DEX there comes from the lists in source/gecko.ts.
import { db } from '../db.ts'
import type { ChainConfig } from '../config.ts'
import { rpcFor, type Rpc } from './rpc.ts'
import { encode58 } from '../util/base58.ts'
import { addPool, addToken, getToken, setToken, tokenById, type Token } from '../market/store.ts'
import { setCreator } from '../token/dev.ts'
import { gecko, refreshMany } from '../source/gecko.ts'
import { now } from '../util/num.ts'

const CREATE = '1b72a94ddeeb6376'
const CURVE_TOKENS = 793_100_000_000_000n // what a full curve has sold, raw

export interface Created { name: string; symbol: string; uri: string; mint: string; curve: string; user: string; creator: string; quote: string | null }
export function readCreate(line: string): Created | null {
  const b = Buffer.from(line, 'base64')
  if (b.length < 150 || b.subarray(0, 8).toString('hex') !== CREATE) return null
  let o = 8
  const text = () => { const n = b.readUInt32LE(o); if (n > 2000 || o + 4 + n > b.length) throw new Error('bad text'); const s = b.subarray(o + 4, o + 4 + n).toString('utf8'); o += 4 + n; return s }
  const pub = () => { const s = encode58(b.subarray(o, o + 32)); o += 32; return s }
  try {
    const r = { name: text(), symbol: text(), uri: text(), mint: pub(), curve: pub(), user: pub(), creator: pub(), quote: null as string | null }
    // since late 2026 a curve can also be paid in another coin than SOL, its address stands further back
    if (b.length >= o + 106) { const q = encode58(b.subarray(o + 74, o + 106)); if (!/^1+$/.test(q)) r.quote = q }
    return o <= b.length ? r : null
  } catch { return null }
}

export interface Curve { virtualToken: bigint; virtualSol: bigint; realToken: bigint; realSol: bigint; supply: bigint; complete: boolean; creator: string }
export function readCurve(data: string): Curve | null {
  const b = Buffer.from(data, 'base64')
  if (b.length < 81) return null
  return { virtualToken: b.readBigUInt64LE(8), virtualSol: b.readBigUInt64LE(16), realToken: b.readBigUInt64LE(24), realSol: b.readBigUInt64LE(32), supply: b.readBigUInt64LE(40), complete: b[48] === 1, creator: encode58(b.subarray(49, 81)) }
}

export class SolanaReader {
  readonly chain: ChainConfig
  readonly rpc: Rpc
  private ws: WebSocket | null = null
  private turn = 0
  private stop = false
  native: number | null = null
  nativeAt = 0
  lastCreate = 0
  lastPoll = 0
  onTrades: ((ids: number[]) => void) | null = null
  constructor(chain: ChainConfig) { this.chain = chain; this.rpc = rpcFor(chain) }

  run() {
    this.connect()
    void this.poll()
  }
  end() { this.stop = true; this.ws?.close() }

  private connect() {
    if (this.stop || !this.chain.launchpads.pump || !this.chain.ws.length) return
    const url = this.chain.ws[this.turn++ % this.chain.ws.length]!
    const ws = (this.ws = new WebSocket(url))
    let heard = Date.now()
    const watch = setInterval(() => { if (Date.now() - heard > 60_000) ws.close() }, 10_000)
    ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [this.chain.launchpads.pump!.mintAuthority] }, { commitment: 'confirmed' }] }))
    ws.onmessage = e => {
      heard = Date.now()
      try { this.message(JSON.parse(String(e.data))) } catch { /* not for us */ }
    }
    ws.onerror = () => ws.close()
    ws.onclose = () => { clearInterval(watch); if (!this.stop) setTimeout(() => this.connect(), 2000) }
  }

  message(j: any) {
    const v = j?.params?.result?.value
    // the stream also carries simulated transactions, their signature is all ones
    if (!v || v.err || /^1+$/.test(v.signature)) return
    const pump = this.chain.launchpads.pump!.program
    if (!v.logs.some((l: string) => l.startsWith(`Program ${pump} invoke`))) return
    for (const l of v.logs as string[]) {
      if (!l.startsWith('Program data: ')) continue
      const c = readCreate(l.slice(14))
      if (!c || getToken(this.chain.id, c.mint)) continue
      const t = now()
      db.tx(() => {
        const k = addToken({ chain: this.chain.id, address: c.mint, name: c.name, symbol: c.symbol, decimals: 6, supply: '1000000000000000', created_at: t, pad: 'pump', pad_state: 'curve', pad_progress: 0, pad_meta: c.uri.slice(0, 300), source: 'api' })
        const p = addPool({ chain: this.chain.id, key: c.curve, kind: 'api', dex: 'Pump.fun curve', token: k.id, token0: c.mint, token1: c.quote ?? this.chain.wrapped, base0: 1, quote: c.quote ?? this.chain.wrapped, created_at: t })
        setToken(k, { pool: p.id })
        setCreator(k, c.creator || c.user, 'the launch record on Pump.fun', v.signature, t)
      })
      this.lastCreate = t
    }
  }

  private async price() {
    if (this.native && Date.now() - this.nativeAt < 60_000) return
    const j = await gecko(`/simple/networks/solana/token_price/${this.chain.wrapped}`, false, 50)
    const p = Number(j?.data?.attributes?.token_prices?.[this.chain.wrapped])
    if (p > 0) { this.native = p; this.nativeAt = Date.now() }
  }

  private async poll() {
    while (!this.stop) {
      const t = Date.now()
      try {
        await this.price()
        await this.curves()
        this.lastPoll = now()
      } catch { /* next round */ }
      await new Promise(r => setTimeout(r, Math.max(2000, 12_000 - (Date.now() - t))))
    }
  }

  /** Young coins and the ones that fill up are looked at every round, the rest falls away. */
  async curves() {
    const t = now()
    const rows = db.all<{ id: number; key: string; quote: string }>(
      `SELECT t.id,p.key,p.quote FROM tokens t JOIN pools p ON p.id=t.pool WHERE t.chain=? AND t.pad='pump' AND t.pad_state='curve' AND p.dex LIKE 'Pump.fun%'
       AND (t.created_at>? OR (t.pad_progress>3 AND t.last_trade>?)) ORDER BY t.pad_progress DESC, t.created_at DESC LIMIT 500`, this.chain.id, t - 420, t - 7200)
    const changed: number[] = [], strong: string[] = []
    for (let i = 0; i < rows.length; i += 100) {
      const part = rows.slice(i, i + 100)
      const r = await this.rpc.call<any>('getMultipleAccounts', [part.map(x => x.key), { encoding: 'base64' }])
      db.tx(() => part.forEach((x, k) => {
        const a = r.value[k], c = a && readCurve(a.data[0]), token = tokenById(x.id)
        if (!c || !token || !this.native) return
        if (c.complete || c.virtualToken === 0n) { setToken(token, { pad_state: 'dex', pad_progress: 100 }); strong.push(token.address); return }
        if (this.curve(token, c, t, x.quote)) changed.push(token.id)
        if ((token.pad_progress ?? 0) > 5) strong.push(token.address)
      }))
    }
    if (changed.length) this.onTrades?.(changed)
    // volume and trades of the ones that matter, thirty in one call
    if (strong.length) await refreshMany(this.chain, strong.slice((this.turn++ % Math.ceil(strong.length / 30)) * 30)).catch(() => {})
  }

  /** Dollars and decimals of what a curve is paid in. */
  private paidIn(quote: string): { usd: number; one: number } | null {
    if (quote === this.chain.wrapped) return this.native ? { usd: this.native, one: 1e9 } : null
    if (this.chain.stables.includes(quote)) return { usd: 1, one: 1e6 }
    const t = getToken(this.chain.id, quote)
    return t?.price && (t.liquidity ?? 0) >= 20_000 ? { usd: t.price, one: 10 ** t.decimals } : null
  }

  curve(t: Token, c: Curve, at: number, quote = this.chain.wrapped): boolean {
    const q = this.paidIn(quote)
    if (!q) return false
    const price = (Number(c.virtualSol) / q.one / (Number(c.virtualToken) / 1e6)) * q.usd
    const moved = t.price === null || Math.abs(price / t.price - 1) > 0.001
    const progress = Math.max(0, Math.min(100, 100 - Number((c.realToken * 10000n) / CURVE_TOKENS) / 100))
    if (!moved) return false
    db.run('INSERT INTO candles(token,step,t,o,h,l,c) VALUES(?,60,?,?,?,?,?) ON CONFLICT DO UPDATE SET h=max(h,excluded.h),l=min(l,excluded.l),c=excluded.c', t.id, at - (at % 60), t.price ?? price, Math.max(price, t.price ?? 0), Math.min(price, t.price ?? price), price)
    db.run('INSERT INTO candles(token,step,t,o,h,l,c) VALUES(?,300,?,?,?,?,?) ON CONFLICT DO UPDATE SET h=max(h,excluded.h),l=min(l,excluded.l),c=excluded.c', t.id, at - (at % 300), t.price ?? price, Math.max(price, t.price ?? 0), Math.min(price, t.price ?? price), price)
    setToken(t, { price, price_at: at, last_trade: at, liquidity: 2 * (Number(c.realSol) / q.one) * q.usd, mcap: price * 1e9, pad_progress: progress })
    return true
  }

  status() { return { chain: this.chain.slug, native: this.native, lastCreate: this.lastCreate, lastPoll: this.lastPoll, nodes: this.rpc.health() } }
}
