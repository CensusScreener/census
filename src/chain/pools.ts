// Live prices for a chain whose lists come from elsewhere. The lists say which tokens there are and which pool is theirs;
// what a token costs is asked from that pool itself, every few seconds, for everything that stands on the board or is open somewhere.
import { parseAbi } from 'viem'
import type { ChainConfig } from '../config.ts'
import { db } from '../db.ts'
import { list, TABS } from '../market/lists.ts'
import { poolById, score, setToken, tokenById, type Token } from '../market/store.ts'
import { now } from '../util/num.ts'
import { erc20, stateView, v2pool, v3pool } from './abis.ts'
import { ZERO } from './logs.ts'
import { rpcFor, type Read, type Rpc } from './rpc.ts'

const Q192 = 2 ** 192
const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11'
const head = parseAbi(['function getBlockNumber() view returns (uint256)'])
const PACK = 200
/** A pool that could not be read, or said something that cannot be true, is left to the lists for this long. */
const REST = 600

/** What a unit of the first coin costs in the second, both as raw amounts. */
export const ratioOf = (kind: 'v2' | 'sqrt', v: any): number => {
  if (!v) return 0
  const r = kind === 'v2' ? Number(v[1]) / Number(v[0]) : Number(v[0]) ** 2 / Q192
  return Number.isFinite(r) && r > 0 ? r : 0
}
/** From that ratio to dollars for one whole token. Coins stand in a pool in the order of their addresses. */
export function dollars(ratio: number, token: string, quote: string, decimals: number, quoteDecimals: number, quoteUsd: number): number {
  const p = (token < quote ? ratio : 1 / ratio) * 10 ** (decimals - quoteDecimals) * quoteUsd
  return Number.isFinite(p) && p > 0 ? p : 0
}
const middle = (l: number[]) => { const s = l.filter(x => x > 0).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0 }

interface Shape { read: Read; kind: 'v2' | 'sqrt'; token: string; quote: string; decimals: number; agreed: boolean; last: number; /** when the time of the price was last written down */ saved: number }

/** Tokens whose price was read from their pool a moment ago. The lists keep their hands off those. */
const fresh = new Map<number, { at: number; pool: number; liquidity: number | null }>()
export const readLive = (token: number, t = now()) => t - (fresh.get(token)?.at ?? 0) < 60
/** What is in the pool, where the pool says it itself. */
export const liveLiquidity = (token: number, pool: number, t = now()): number | null => { const f = fresh.get(token); return f && f.pool === pool && t - f.at < 60 ? f.liquidity : null }

export class PoolPrices {
  onTrades: ((ids: number[]) => void) | null = null
  lastOk = 0
  /** How many tokens the last round had a price for. */
  count = 0
  readonly chain: ChainConfig
  private rpc: Rpc
  private watched: () => Iterable<number>
  private shapes = new Map<string, Shape>()
  private rest = new Map<string, number>()
  private quoteDecimals = new Map<string, number>()
  private block = 0
  private stop = false
  constructor(chain: ChainConfig, watched: () => Iterable<number>, rpc = rpcFor(chain)) { this.chain = chain; this.watched = watched; this.rpc = rpc }
  end() { this.stop = true }

  private stable = (a: string) => this.chain.stables.includes(a)
  private coin = (a: string) => a === this.chain.wrapped || a === ZERO

  /** The rows people see first on every list, and whatever is open right now. */
  private wanted(): Token[] {
    const ids = new Set<number>()
    for (const tab of TABS) for (const t of list({ tab, chain: this.chain.id, n: 100 })) ids.add(t.id)
    for (const id of this.watched()) ids.add(id)
    return [...ids].map(tokenById).filter((t): t is Token => !!t && t.chain === this.chain.id && t.source === 'api' && !!t.pool)
  }

  /** Finds out how a pool is asked for its price: by its reserves, by its price, or through the contract that holds many pools. */
  private async learn(l: { key: string; token: Token; quote: string }[]) {
    const live = this.chain.live!, reads: Read[] = []
    for (const q of [this.chain.wrapped, ...this.chain.stables]) if (!this.quoteDecimals.has(q)) {
      const [d] = await this.rpc.read([{ address: q, abi: erc20, functionName: 'decimals' }])
      if (d !== null) this.quoteDecimals.set(q, Number(d))
    }
    const ways = (key: string): [Shape['kind'], Read][] => key.length === 42
      ? [['v2', { address: key, abi: v2pool, functionName: 'getReserves' }], ['sqrt', { address: key, abi: v3pool, functionName: 'slot0' }]]
      : live.vaults.map(v => ['sqrt', { address: v, abi: stateView, functionName: 'getSlot0', args: [key] }])
    const plan = l.map(x => { const w = ways(x.key), at = reads.length; reads.push({ address: x.token.address, abi: erc20, functionName: 'decimals' }, ...w.map(y => y[1])); return { x, w, at } })
    const got = await this.rpc.read(reads, 'latest', PACK)
    // a pool with an address of its own names its two coins, so there is no doubt whose price it has
    const named = plan.filter(p => p.x.key.length === 42), pair = await this.rpc.read(named.flatMap(p => (['token0', 'token1'] as const).map(functionName => ({ address: p.x.key, abi: v2pool, functionName }))), 'latest', PACK)
    const coins = new Map(named.map((p, k) => [p.x.key, [pair[k * 2], pair[k * 2 + 1]].map(a => String(a ?? '').toLowerCase())]))
    for (const { x, w, at } of plan) {
      const i = w.findIndex(([kind], k) => ratioOf(kind, got[at + 1 + k]) > 0)
      if (i < 0 || got[at] === null) { this.rest.set(x.key, now() + REST); continue }
      this.shapes.set(x.key, { kind: w[i]![0], read: w[i]![1], token: x.token.address, quote: x.quote, decimals: Number(got[at]), agreed: [x.token.address, x.quote].sort().join() === (coins.get(x.key) ?? []).join(), last: 0, saved: 0 })
    }
  }

  /** One look at every pool. Returns the tokens whose price moved. */
  async round(): Promise<number[]> {
    const t = now(), live = this.chain.live!
    if (this.shapes.size > 5000) this.shapes.clear()
    if (this.rest.size > 5000) this.rest.clear()
    if (fresh.size > 20_000) for (const [id, f] of fresh) if (t - f.at > 60) fresh.delete(id)
    const all = this.wanted().map(k => { const p = poolById(k.pool!)!; return { token: k, key: p.key, quote: p.quote ?? '' } })
      .filter(x => (this.coin(x.quote) || this.stable(x.quote)) && (this.rest.get(x.key) ?? 0) < t)
    const unknown = all.filter(x => this.shapes.get(x.key)?.token !== x.token.address)
    if (unknown.length) await this.learn(unknown)
    const rows = all.flatMap(x => { const s = this.shapes.get(x.key); return s ? [{ ...x, s }] : [] })
    const moved: number[] = []
    for (let i = 0; i < Math.max(rows.length, 1); i += PACK) {
      const part = rows.slice(i, i + PACK)
      // the block and the price of the chain's own coin come with every pack, so all of it is from one moment
      const got = await this.rpc.read([{ address: MULTICALL, abi: head, functionName: 'getBlockNumber' }, ...live.coin.map(p => ({ address: p.pool, abi: v3pool, functionName: 'slot0' })), ...part.map(x => x.s.read)], 'latest', PACK + 10)
      const block = Number(got[0] ?? 0)
      // one node can be some blocks behind the other: what is older than what we have is not taken
      if (!block || block < this.block) continue
      this.block = block
      const coin = middle(live.coin.map((p, k) => dollars(ratioOf('sqrt', got[1 + k]), this.chain.wrapped, p.stable, this.quoteDecimals.get(this.chain.wrapped) ?? 18, this.quoteDecimals.get(p.stable) ?? 18, 1)))
      if (!coin) continue
      this.lastOk = now()
      const from = 1 + live.coin.length
      db.tx(() => part.forEach((x, k) => {
        const ratio = ratioOf(x.s.kind, got[from + k])
        const q = this.coin(x.quote) ? { usd: coin, dec: this.quoteDecimals.get(this.chain.wrapped) ?? 18 } : { usd: 1, dec: this.quoteDecimals.get(x.quote) ?? 18 }
        const price = ratio ? dollars(ratio, x.s.token, x.quote, x.s.decimals, q.dec, q.usd) : 0
        if (!price) { this.shapes.delete(x.key); this.rest.set(x.key, t + REST); fresh.delete(x.token.id); return }
        // a pool that does not name its coins has to agree with the list the first time. For all others the pool is right, also when a coin has just lost everything.
        if (!x.s.agreed && x.token.price && t - (x.token.price_at ?? 0) < 900 && (price > x.token.price * 3 || price < x.token.price / 3)) { this.shapes.delete(x.key); this.rest.set(x.key, t + REST); return }
        x.s.agreed = true
        // a pool of reserves holds as much money on one side as on the other
        const side = x.s.kind === 'v2' ? Number(got[from + k][x.s.token < x.quote ? 1 : 0]) : null, liquidity = side === null ? null : (2 * side * q.usd) / 10 ** q.dec
        fresh.set(x.token.id, { at: t, pool: x.token.pool!, liquidity })
        // The chain's coin moving moves the dollars too. Only a pool that changed by itself was traded in.
        const traded = x.s.last > 0 && Math.abs(ratio / x.s.last - 1) > 1e-9
        x.s.last = ratio
        if (this.book(x.token, x.s, price, t, traded, liquidity ?? x.token.liquidity)) moved.push(x.token.id)
      }))
    }
    this.count = rows.length
    if (moved.length) this.onTrades?.(moved)
    return moved
  }

  private book(k: Token, s: Shape, price: number, t: number, traded: boolean, liquidity: number | null): boolean {
    const by = k.price ? price / k.price : 1, same = !!k.price && Math.abs(by - 1) < 1e-9 && Math.abs((liquidity ?? 0) - (k.liquidity ?? 0)) <= (k.liquidity ?? 0) / 100
    // the same price is as good as a new one, which is written down every ten seconds
    if (same) { if (t - s.saved >= 10) { setToken(k, { price_at: t }); s.saved = t } else k.price_at = t; return false }
    s.saved = t
    const patch: Partial<Token> = { price, price_at: t, liquidity, last_trade: traded ? t : k.last_trade, ...moveBy(k, by) }
    Object.assign(k, patch)
    patch.score = score(k, t)
    setToken(k, patch)
    db.run('INSERT INTO candles(token,step,t,o,h,l,c) VALUES(?,300,?,?,?,?,?) ON CONFLICT DO UPDATE SET h=max(h,excluded.h),l=min(l,excluded.l),c=excluded.c', k.id, t - (t % 300), price, price, price, price)
    return true
  }

  async run() {
    while (!this.stop) {
      const at = Date.now()
      try { await this.round() } catch { /* the next round tries again, and the lists stand in meanwhile */ }
      await new Promise(r => setTimeout(r, Math.max(1000, this.chain.live!.everyMs - (Date.now() - at))).unref())
    }
  }
}

type Moving = Pick<Token, 'ch5m' | 'ch1h' | 'ch6h' | 'ch24h' | 'mcap'>
/** Changes and market value that belonged to another price, carried over to this one. */
export function moveBy(k: Moving, by: number): Moving {
  const ch = (v: number | null) => (v === null ? null : ((1 + v / 100) * by - 1) * 100)
  return { ch5m: ch(k.ch5m), ch1h: ch(k.ch1h), ch6h: ch(k.ch6h), ch24h: ch(k.ch24h), mcap: k.mcap === null ? null : k.mcap * by }
}
