// Reads one EVM chain block by block: new pools, trades on every known DEX, coins still on a launch curve, and who holds what.
// Everything of one step is written in one database transaction together with the block it reached, so a crash never counts twice.
import { type ChainConfig } from '../config.ts'
import { db } from '../db.ts'
import { Rpc, rpcFor, hex, num, type Read } from './rpc.ts'
import { topic, erc20, v3pool, v2factory, v3factory, slipFactory, v4abi, stateView, flapPortal, xenoAbi, v2pool } from './abis.ts'
import { word, int, addr, addrAt, textAt, ZERO, isGone, type Log } from './logs.ts'
import { addToken, addPool, addTrade, flushCandles, forget, getPool, getToken, poolById, refreshStats, setPool, setToken, tokenById, touched, type Pool, type Token } from '../market/store.ts'
import { addTicks, quoteInside, ticksOf } from '../market/liquidity.ts'
import { applyTransfer, startLedger } from '../token/ledger.ts'
import { devTransfer, setCreator, isDevWallet } from '../token/dev.ts'
import { now } from '../util/num.ts'

const Q96 = 2 ** 96
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const big = (v: unknown) => BigInt(v as any)

interface Born { block: number; ts: number; minted: bigint; tx: string; to: string }

export class EvmReader {
  readonly chain: ChainConfig
  readonly rpc: Rpc
  cursor = 0
  head = 0
  native: number | null = null
  private nativeAt = 0
  private stop = false
  private decimals = new Map<string, number>()
  private skipped = new Map<string, number>()
  private wantLiquidity = new Set<number>()
  private wantStats = new Map<number, number>()
  private adopt: string[] = []
  private adopted = new Set<string>()
  private adopting: Promise<void> | null = null
  private dirty = false
  private retry = new Map<number, number>()
  private xenoPools = new Map<number, string>()
  private round = new Map<string, number>()
  lastError = ''
  lastOkAt = 0
  /** called after each step with the tokens that traded */
  onTrades: ((ids: number[]) => void) | null = null

  constructor(chain: ChainConfig, rpc = rpcFor(chain)) {
    this.chain = chain
    this.rpc = rpc
    this.cursor = Number(db.meta(`cursor:${chain.id}`) ?? 0)
  }

  // ------------------------------------------------------------ loop

  async run() {
    while (!this.stop) {
      const t = Date.now()
      try {
        const behind = await this.step()
        this.lastOkAt = now()
        this.lastError = ''
        if (behind > this.chain.span) continue
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        if (why !== this.lastError) console.log(`${new Date().toISOString()} ${this.chain.slug}: ${why.slice(0, 200)}`)
        this.lastError = why
        forget()
        await sleep(3000)
      }
      await sleep(Math.max(300, 2000 - (Date.now() - t)))
    }
  }
  end() { this.stop = true }
  get behind() { return Math.max(0, this.head - this.cursor) }

  /** Reads up to `parallel` spans ahead, books them in order. Gives back how many blocks are still ahead. */
  async step(limit = Infinity): Promise<number> {
    const c = this.chain
    this.head = Math.max(this.head, (await this.rpc.blockNumber()) - c.lag)
    if (!this.cursor) {
      const back = Math.floor((c.backfillHours * 3600_000) / c.blockMs)
      this.cursor = Math.max(0, this.head - back)
      db.setMeta(`since:${c.id}`, now() - Math.floor((back * c.blockMs) / 1000))
    }
    const end = Math.min(this.head, limit)
    if (this.cursor >= end) { await this.after(false); return 0 }
    const spans: [number, number][] = []
    for (let a = this.cursor + 1; a <= end && spans.length < c.parallel; a += c.span) spans.push([a, Math.min(a + c.span - 1, end)])
    await this.refreshNative(spans[0]![0])
    // reading and looking up run side by side, booking is strictly in order
    const ready = spans.map(async ([a, b]) => {
      const logs = await this.fetch(a, b)
      logs.sort((x, y) => num(x.blockNumber) - num(y.blockNumber) || num(x.logIndex) - num(y.logIndex))
      return { logs, meet: await this.prepare(logs) }
    })
    ready.forEach(p => p.catch(() => {}))
    for (let i = 0; i < spans.length; i++) {
      const { logs, meet } = await ready[i]!
      this.book(spans[i]![1], logs, meet)
      if (i % 2) await new Promise(r => setImmediate(r))
    }
    const behind = this.head - this.cursor
    await this.after(behind > c.span * 2)
    return behind
  }

  private topics(): string[] {
    const t = [topic.v2swap, topic.aeroSwap, topic.v3swap, topic.pancakeSwap, topic.v4swap, topic.v4init, topic.v4liquidity, topic.pairCreated, topic.poolCreated]
    if (this.chain.transfers) t.push(topic.transfer)
    if (this.chain.launchpads.flap) t.push(topic.flapCreated, topic.flapBought, topic.flapSold, topic.flapDex, topic.flapQuote)
    if (this.chain.launchpads.xeno) t.push(topic.xenoLaunched, topic.xenoTrade, topic.xenoMigrated)
    return t
  }

  async fetch(from: number, to: number): Promise<Log[]> {
    try {
      return await this.rpc.call<Log[]>('eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(to), topics: [this.topics()] }], 45_000)
    } catch (e) {
      // too many results or a slow node: halves are easier
      if (to > from) {
        const mid = Math.floor((from + to) / 2)
        return [...(await this.fetch(from, mid)), ...(await this.fetch(mid + 1, to))]
      }
      throw e
    }
  }

  // ------------------------------------------------------------ what a quote coin is worth

  private isNative = (a: string) => a === ZERO || a === this.chain.wrapped
  private isBase = (a: string) => this.isNative(a) || this.chain.stables.includes(a)
  quoteUsd(a: string): number | null {
    if (this.isNative(a)) return this.native
    if (this.chain.stables.includes(a)) return 1
    const t = getToken(this.chain.id, a)
    return t && t.price && (t.liquidity ?? 0) >= 20_000 ? t.price : null
  }
  private quoteDecimals(a: string): number {
    if (this.isNative(a)) return 18
    return this.decimals.get(a) ?? getToken(this.chain.id, a)?.decimals ?? 18
  }

  async refreshNative(block: number) {
    // During the first catch-up the price belongs to the block that is read, not to today.
    const behind = this.head - block > this.chain.span * 3
    const t = behind ? block * this.chain.blockMs / 1000 : Date.now() / 1000
    if (this.native && Math.abs(t - this.nativeAt) < (behind ? 1800 : 20)) return
    const p = this.chain.nativePrice
    if (!p) return
    if (!this.decimals.size) {
      const r = await this.rpc.read(this.chain.stables.map(address => ({ address, abi: erc20, functionName: 'decimals' })))
      this.chain.stables.forEach((s, i) => this.decimals.set(s, Number(r[i] ?? 18)))
    }
    const at = behind ? hex(block) : 'latest'
    let usd = 0
    if (p.kind === 'feed') {
      const r = await this.rpc.call<string>('eth_call', [{ to: p.address, data: '0x50d25bcd' }, at])
      usd = Number(BigInt(r)) / 1e8
    } else {
      const [t0, t1, s0] = await this.rpc.batch([
        { method: 'eth_call', params: [{ to: p.address, data: '0x0dfe1681' }, 'latest'] },
        { method: 'eth_call', params: [{ to: p.address, data: '0xd21220a7' }, 'latest'] },
        { method: 'eth_call', params: [{ to: p.address, data: '0x3850c7bd' }, at] },
      ])
      if (typeof t0 !== 'string' || typeof t1 !== 'string' || typeof s0 !== 'string') throw new Error('price pool did not answer')
      const token0 = addr(t0), r = (Number(word(s0, 0)) / Q96) ** 2
      const stable = this.isNative(token0) ? addr(t1) : token0
      if (!this.chain.stables.includes(stable)) throw new Error('the price pool has no dollar coin in it')
      usd = (stable === token0 ? 1 / r : r) * 10 ** (18 - this.quoteDecimals(stable))
    }
    if (!(usd > 0) || !Number.isFinite(usd)) throw new Error('no price for the chain coin')
    this.native = usd
    this.nativeAt = t
    db.setMeta(`native:${this.chain.id}`, usd)
  }

  // ------------------------------------------------------------ booking one span

  book(to: number, logs: Log[], meet: () => void) {
    const c = this.chain
    // transfers of one transaction together: they say who really bought or sold
    const moves = new Map<string, Log[]>()
    if (c.transfers) for (const l of logs) if (l.topics[0] === topic.transfer && l.topics.length === 3) {
      const m = moves.get(l.transactionHash)
      if (m) m.push(l)
      else moves.set(l.transactionHash, [l])
    }
    this.round.clear()
    // a count that broke off half way left numbers in memory that were never written
    if (this.dirty) { forget(); this.dirty = false }
    const swapped = new Set<string>()
    for (const l of logs) {
      const t = l.topics[0]
      if (t !== topic.transfer && t !== topic.v4liquidity && t !== topic.pairCreated && t !== topic.poolCreated && t !== topic.v4init) swapped.add(l.transactionHash)
    }
    try {
      db.tx(() => {
        meet()
        for (const l of logs) this.one(l, moves, swapped)
        flushCandles()
        db.setMeta(`cursor:${c.id}`, to)
      })
    } catch (e) {
      forget()
      throw e
    }
    this.cursor = to
  }

  private ts(l: Log): number {
    return l.blockTimestamp ? num(l.blockTimestamp) : now() - Math.floor(((this.head - num(l.blockNumber)) * this.chain.blockMs) / 1000)
  }

  private one(l: Log, moves: Map<string, Log[]>, swapped: Set<string>) {
    const c = this.chain, address = l.address.toLowerCase()
    switch (l.topics[0]) {
      case topic.transfer: {
        if (l.topics.length !== 3) return
        const t = getToken(c.id, address)
        if (!t || !t.ledger) return
        const from = addr(l.topics[1]!), dest = addr(l.topics[2]!), amount = word(l.data, 0)
        applyTransfer(t, from, dest, amount)
        if (isDevWallet(t.id, from) || isDevWallet(t.id, dest))
          devTransfer(t, { from, to: dest, amount, tx: l.transactionHash, block: num(l.blockNumber), idx: num(l.logIndex), ts: this.ts(l), sale: swapped.has(l.transactionHash) })
        return
      }
      case topic.v2swap: {
        const p = this.known(address)
        if (p) this.swap(l, p, word(l.data, 0) - word(l.data, 2), word(l.data, 1) - word(l.data, 3), null, l.topics[2]!, moves)
        return
      }
      case topic.aeroSwap: {
        const p = this.known(address)
        if (p) this.swap(l, p, word(l.data, 0) - word(l.data, 2), word(l.data, 1) - word(l.data, 3), null, l.topics[2]!, moves)
        return
      }
      case topic.v3swap: case topic.pancakeSwap: {
        const p = this.known(address)
        if (p) this.swap(l, p, int(l.data, 0), int(l.data, 1), Number(word(l.data, 2)), l.topics[2]!, moves)
        return
      }
      case topic.v4swap: {
        if (address !== c.v4?.manager) return
        const p = this.known(l.topics[1]!)
        // Xeno's own event names the trader and the full amounts, so its pools are booked from that one
        if (!p || (c.launchpads.xeno && p.hooks === c.launchpads.xeno.hook)) return
        this.swap(l, p, -int(l.data, 0), -int(l.data, 1), Number(word(l.data, 2)), null, moves)
        return
      }
      case topic.v4liquidity: {
        if (address !== c.v4?.manager) return
        const p = this.ours(l.topics[1]!)
        if (!p || !p.ticks) return
        const lower = Number(int(l.data, 0)), upper = Number(int(l.data, 1)), delta = int(l.data, 2), salt = '0x' + l.data.slice(2 + 192, 2 + 256)
        addTicks(p.id, lower, upper, delta)
        const owner = addr(l.topics[2]!)
        const old = db.get<{ amount: string }>('SELECT amount FROM positions WHERE pool=? AND owner=? AND salt=? AND lower=? AND upper=?', p.id, owner, salt, lower, upper)
        const left = big(old?.amount ?? '0') + delta
        if (left <= 0n) db.run('DELETE FROM positions WHERE pool=? AND owner=? AND salt=? AND lower=? AND upper=?', p.id, owner, salt, lower, upper)
        else db.run('INSERT INTO positions VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET amount=excluded.amount', p.id, owner, salt, lower, upper, left.toString())
        this.wantLiquidity.add(p.id)
        return
      }
      case topic.flapBought: case topic.flapSold: {
        if (address !== c.launchpads.flap?.portal) return
        const t = getToken(c.id, addrAt(l.data, 1))
        const p = t && getPool(c.id, 'flap:' + t.address)
        if (!t || !p) return
        const q = this.quoteUsd(p.quote!)
        if (!q) return
        const price = (Number(word(l.data, 6)) / 1e18) * q
        const usd = (Number(word(l.data, 4)) / 10 ** this.quoteDecimals(p.quote!)) * q
        addTrade(t, { block: num(l.blockNumber), idx: num(l.logIndex), ts: this.ts(l), tx: l.transactionHash, buy: l.topics[0] === topic.flapBought, usd, amount: word(l.data, 3), price, wallet: addrAt(l.data, 2), pool: p.id }, t.pad_state === 'curve')
        this.wantLiquidity.add(p.id)
        return
      }
      case topic.flapDex: {
        if (address !== c.launchpads.flap?.portal) return
        const t = getToken(c.id, addrAt(l.data, 0))
        if (t) {
          const next = this.ours(addrAt(l.data, 1))
          setToken(t, { pad_state: 'dex', pad_progress: 100, pool: next?.id ?? t.pool })
        }
        return
      }
      case topic.xenoTrade: {
        if (address !== c.launchpads.xeno?.hook) return
        const t = getToken(c.id, addr(l.topics[1]!))
        const p = t && this.xenoPool(t)
        if (!t || !p) return
        const q = this.quoteUsd(p.quote!)
        if (!q) return
        const buy = word(l.data, 1) === 1n, quoteAmount = word(l.data, 2), sqrt = Number(word(l.data, 6))
        const price = this.priceFromSqrt(p, t, sqrt, q)
        p.sqrt = sqrt
        addTrade(t, { block: num(l.blockNumber), idx: num(l.logIndex), ts: this.ts(l), tx: l.transactionHash, buy, usd: (Number(quoteAmount) / 10 ** this.quoteDecimals(p.quote!)) * q, amount: word(l.data, 3), price, wallet: addr(l.topics[2]!), pool: p.id }, t.pool === p.id)
        this.wantLiquidity.add(p.id)
        return
      }
      case topic.xenoMigrated: {
        if (address !== c.launchpads.xeno?.hook) return
        const t = getToken(c.id, addr(l.topics[1]!))
        if (t) setToken(t, { pad_state: 'dex', pad_progress: 100 })
        return
      }
    }
  }

  /** A pool this reader has looked at itself. One that only stands in a list counts as not known yet. */
  private ours(key: string): Pool | undefined { const p = getPool(this.chain.id, key); return p && p.kind !== 'api' ? p : undefined }

  private known(key: string): Pool | null {
    const p = this.ours(key)
    if (!p || !p.ok) return null
    if (p.token) return p
    // two coins without a dollar price of their own: one of them may have got one since
    const again = this.retry.get(p.id) ?? 0
    if (this.isBase(p.token0!) || this.isBase(p.token1!) || Date.now() - again < 600_000) return null
    this.retry.set(p.id, Date.now())
    const side = this.sides(p.token0!, p.token1!), own = side && getToken(this.chain.id, side.own)
    if (!side || !own) return null
    setPool(p, { token: own.id, base0: side.own === p.token0 ? 1 : 0, quote: side.quote })
    return p
  }

  private xenoPool(t: Token): Pool | undefined {
    const known = this.xenoPools.get(t.id)
    const r = known ?? db.get<{ key: string }>("SELECT key FROM pools WHERE token=? AND dex='Xeno'", t.id)?.key
    if (!r) return undefined
    if (!known) this.xenoPools.set(t.id, r)
    return getPool(this.chain.id, r)
  }

  private priceFromSqrt(p: Pool, t: Token, sqrt: number, quoteUsd: number): number {
    const r = (sqrt / Q96) ** 2
    const inQuote = p.base0 ? r : 1 / r
    return inQuote * 10 ** (t.decimals - this.quoteDecimals(p.quote!)) * quoteUsd
  }

  /** d0 and d1: what the pool took in (plus) or gave out (minus). */
  private swap(l: Log, p: Pool, d0: bigint, d1: bigint, sqrt: number | null, toTopic: string | null, moves: Map<string, Log[]>) {
    const t = tokenById(p.token!)
    if (!t) return
    const q = this.quoteUsd(p.quote!)
    if (q === null) return
    const own = p.base0 ? d0 : d1, other = p.base0 ? d1 : d0
    if (own === 0n) return
    const buy = own < 0n
    const amount = own < 0n ? -own : own, paid = other < 0n ? -other : other
    let price: number
    if (sqrt) {
      price = this.priceFromSqrt(p, t, sqrt, q)
      p.sqrt = sqrt
    } else {
      if (amount < 1000n || paid < 1000n) return
      price = (Number(paid) / 10 ** this.quoteDecimals(p.quote!) / (Number(amount) / 10 ** t.decimals)) * q
    }
    const usd = (Number(paid) / 10 ** this.quoteDecimals(p.quote!)) * q
    if (!(price > 0) || !Number.isFinite(price)) return
    if (t.pool === null) setToken(t, { pool: p.id })
    let wallet: string | null = null
    if (this.chain.transfers) {
      const m = moves.get(l.transactionHash)?.filter(x => x.address.toLowerCase() === t.address)
      if (m?.length) wallet = buy ? addr(m[m.length - 1]!.topics[2]!) : addr(m[0]!.topics[1]!)
      if (wallet && (isGone(wallet) || wallet === p.key || wallet === this.chain.v4?.manager)) wallet = null
    } else if (buy && toTopic) wallet = addr(toTopic)
    // More than the pool holds cannot be sold into it: such a trade brought its own liquidity along and took it out again.
    const size = p.liquidity !== null && usd > p.liquidity ? p.liquidity : usd
    addTrade(t, { block: num(l.blockNumber), idx: num(l.logIndex), ts: this.ts(l), tx: l.transactionHash, buy, usd, amount, price, wallet, pool: p.id }, t.pool === p.id, this.net(l.transactionHash, t.id, buy ? size : -size))
    this.wantLiquidity.add(p.id)
  }

  /** What a trade adds to the volume. Buying and selling back in one transaction adds nothing. */
  private net(tx: string, token: number, signed: number): number {
    const k = tx + token, was = this.round.get(k) ?? 0, is = was + signed
    this.round.set(k, is)
    return Math.abs(is) - Math.abs(was)
  }

  // ------------------------------------------------------------ getting to know pools and tokens before they are booked

  private async prepare(logs: Log[]): Promise<() => void> {
    const c = this.chain
    const unknown = new Map<string, Log>()
    const born = new Map<string, Born>()
    const flap: Log[] = [], xeno: Log[] = [], quotes = new Map<string, string>()
    const inits: Log[] = []
    const madePools = new Map<string, number>()
    for (const l of logs) {
      const a = l.address.toLowerCase(), t0 = l.topics[0]
      switch (t0) {
        case topic.v2swap: case topic.aeroSwap: case topic.v3swap: case topic.pancakeSwap:
          if (!this.ours(a) && !this.isSkipped(a)) unknown.set(a, l)
          break
        case topic.v4swap:
          if (a === c.v4?.manager && !this.ours(l.topics[1]!) && !this.isSkipped(l.topics[1]!)) unknown.set(l.topics[1]!, l)
          break
        case topic.v4init:
          if (a === c.v4?.manager) inits.push(l)
          break
        case topic.pairCreated:
          if (c.factories.some(f => f.address === a)) { const p = addrAt(l.data, 0); unknown.set(p, l); madePools.set(p, num(l.blockNumber)) }
          break
        case topic.poolCreated:
          if (c.factories.some(f => f.address === a)) { const p = addrAt(l.data, 1); unknown.set(p, l); madePools.set(p, num(l.blockNumber)) }
          break
        case topic.flapCreated: if (a === c.launchpads.flap?.portal) flap.push(l); break
        case topic.flapQuote: if (a === c.launchpads.flap?.portal) quotes.set(addrAt(l.data, 0), addrAt(l.data, 1)); break
        case topic.flapBought: case topic.flapSold: {
          if (a !== c.launchpads.flap?.portal) break
          const k = 'flap:' + addrAt(l.data, 1)
          if (!getPool(c.id, k) && !this.isSkipped(k)) unknown.set(k, l)
          break
        }
        case topic.xenoLaunched: if (a === c.launchpads.xeno?.factory) xeno.push(l); break
        case topic.xenoTrade: {
          if (a !== c.launchpads.xeno?.hook) break
          const k = addr(l.topics[1]!)
          const t = getToken(c.id, k)
          if (!t || !this.xenoPool(t)) unknown.set('xeno:' + k, l)
          break
        }
        case topic.transfer:
          if (l.topics.length === 3 && addr(l.topics[1]!) === ZERO) {
            const b = born.get(a)
            if (b) b.minted += word(l.data, 0)
            else born.set(a, { block: num(l.blockNumber), ts: this.ts(l), minted: word(l.data, 0), tx: l.transactionHash, to: addr(l.topics[2]!) })
          }
          break
      }
    }

    // coins launched in this span
    const add: (() => void)[] = []
    for (const l of flap) {
      const token = addrAt(l.data, 3)
      unknown.delete('flap:' + token)
      const quote = quotes.get(token) ?? ZERO
      add.push(() => {
        if (getToken(c.id, token)?.ledger) return
        const t = addToken({ chain: c.id, address: token, name: textAt(l.data, 4), symbol: textAt(l.data, 5), decimals: 18, supply: '0', created_at: this.ts(l), created_block: num(l.blockNumber), pad: 'flap', pad_state: 'curve', pad_progress: 0, pad_meta: textAt(l.data, 6).slice(0, 300), ledger: c.transfers ? 1 : 0 })
        const p = addPool({ chain: c.id, key: 'flap:' + token, kind: 'flap', dex: 'Flap curve', token: t.id, token0: token, token1: quote, base0: 1, quote, created_at: this.ts(l), created_block: num(l.blockNumber) })
        if (!t.pool) setToken(t, { pool: p.id })
        if (c.transfers) startLedger(t)
        setCreator(t, addrAt(l.data, 1), 'the launch record on Flap', l.transactionHash, this.ts(l))
      })
    }
    for (const l of xeno) {
      const token = addr(l.topics[1]!), quote = addr(l.topics[3]!), id = '0x' + l.data.slice(2, 66)
      unknown.delete('xeno:' + token)
      unknown.delete(id)
      const init = inits.find(i => i.topics[1] === id)
      add.push(() => {
        if (getToken(c.id, token)?.ledger) return
        const t = addToken({ chain: c.id, address: token, name: textAt(l.data, 6), symbol: textAt(l.data, 7), decimals: 18, supply: '0', created_at: this.ts(l), created_block: num(l.blockNumber), pad: 'xeno', pad_state: 'curve', pad_progress: 0, pad_meta: textAt(l.data, 8).slice(0, 300), ledger: c.transfers ? 1 : 0 })
        const p = addPool({ chain: c.id, key: id, kind: 'v4', dex: 'Xeno', token: t.id, token0: quote, token1: token, base0: 0, quote, fee: 0, spacing: 10, hooks: c.launchpads.xeno!.hook, ticks: 1, sqrt: init ? Number(word(init.data, 3)) : null, created_at: this.ts(l), created_block: num(l.blockNumber) })
        setToken(t, { pool: p.id })
        if (c.transfers) startLedger(t)
        setCreator(t, addr(l.topics[2]!), 'the launch record on Xeno', l.transactionHash, this.ts(l))
      })
    }

    // pools: who are the two coins, and does a known factory stand behind them
    interface Found { key: string; kind: Pool['kind']; dex: string; t0: string; t1: string; fee: number; spacing: number; hooks: string | null; sqrt: number | null; ticks: number; made: number | null; madeTs: number | null; pad?: 'flap' | 'xeno'; own?: string }
    const found: Found[] = []
    const xenoIds = new Set(xeno.map(l => '0x' + l.data.slice(2, 66)))
    for (const l of inits) {
      if (xenoIds.has(l.topics[1]!) || this.ours(l.topics[1]!)) continue
      unknown.delete(l.topics[1]!)
      found.push({ key: l.topics[1]!, kind: 'v4', dex: 'Uniswap V4', t0: addr(l.topics[2]!), t1: addr(l.topics[3]!), fee: Number(word(l.data, 0)), spacing: Number(int(l.data, 1)), hooks: addrAt(l.data, 2), sqrt: Number(word(l.data, 3)), ticks: 1, made: num(l.blockNumber), madeTs: this.ts(l) })
    }
    const old = [...unknown.keys()]
    const plain = old.filter(k => k.length === 42), four = old.filter(k => k.length === 66)
    const onFlap = old.filter(k => k.startsWith('flap:')).map(k => k.slice(5)), onXeno = old.filter(k => k.startsWith('xeno:')).map(k => k.slice(5))
    if (plain.length) {
      const r = await this.rpc.read(plain.flatMap(address => ['token0', 'token1', 'factory', 'fee', 'tickSpacing'].map(functionName => ({ address, abi: v3pool, functionName }))))
      const ask: Read[] = [], who: { key: string; kind: 'v2' | 'v3'; name: string; t0: string; t1: string; fee: number; spacing: number }[] = []
      plain.forEach((key, i) => {
        const [t0, t1, f, fee, spacing] = r.slice(i * 5, i * 5 + 5)
        const fac = f && c.factories.find(x => x.address === String(f).toLowerCase())
        if (!t0 || !t1 || !fac) { this.skip(key); return }
        who.push({ key, kind: fac.kind, name: fac.name, t0: String(t0).toLowerCase(), t1: String(t1).toLowerCase(), fee: Number(fee ?? 0), spacing: Number(spacing ?? 0) })
        const address = fac.address
        if (fac.kind === 'v2') ask.push({ address, abi: v2factory, functionName: 'getPair', args: [t0, t1] }, { address, abi: v2factory, functionName: 'getPool', args: [t0, t1, false] }, { address, abi: v2factory, functionName: 'getPool', args: [t0, t1, true] })
        else ask.push({ address, abi: v3factory, functionName: 'getPool', args: [t0, t1, Number(fee ?? 0)] }, { address, abi: slipFactory, functionName: 'getPool', args: [t0, t1, Number(spacing ?? 0)] }, { address, abi: v3factory, functionName: 'getPool', args: [t0, t1, Number(fee ?? 0)] })
      })
      const ok = await this.rpc.read(ask)
      who.forEach((w, i) => {
        // a contract can claim any factory: only the factory's own answer counts
        if (!ok.slice(i * 3, i * 3 + 3).some(x => String(x).toLowerCase() === w.key)) { this.skip(w.key); return }
        const l = unknown.get(w.key)!
        found.push({ key: w.key, kind: w.kind, dex: w.name, t0: w.t0, t1: w.t1, fee: w.fee, spacing: w.spacing, hooks: null, sqrt: null, ticks: 0, made: madePools.get(w.key) ?? null, madeTs: madePools.has(w.key) ? this.ts(l) : null })
      })
    }
    if (four.length && c.v4) {
      const r = await this.rpc.read(four.map(k => ({ address: c.v4!.positions, abi: v4abi, functionName: 'poolKeys', args: [k.slice(0, 52)] })))
      four.forEach((key, i) => {
        const k = r[i]
        if (!k || (k[0] === ZERO && k[1] === ZERO)) { this.skip(key); return }
        found.push({ key, kind: 'v4', dex: 'Uniswap V4', t0: String(k[0]).toLowerCase(), t1: String(k[1]).toLowerCase(), fee: Number(k[2]), spacing: Number(k[3]), hooks: String(k[4]).toLowerCase(), sqrt: null, ticks: 0, made: null, madeTs: null })
      })
    }
    if (onFlap.length) {
      const r = await this.rpc.read(onFlap.map(t => ({ address: c.launchpads.flap!.portal, abi: flapPortal, functionName: 'getTokenV7', args: [t] })))
      onFlap.forEach((t, i) => r[i] ? found.push({ key: 'flap:' + t, kind: 'flap', dex: 'Flap curve', t0: t, t1: String(r[i].quoteTokenAddress).toLowerCase(), fee: 0, spacing: 0, hooks: null, sqrt: null, ticks: 0, made: null, madeTs: null, pad: 'flap', own: t }) : this.skip('flap:' + t))
    }
    if (onXeno.length) {
      const hook = c.launchpads.xeno!.hook
      const r = await this.rpc.read(onXeno.flatMap(t => [{ address: hook, abi: xenoAbi, functionName: 'poolKeyOf', args: [t] }, { address: hook, abi: xenoAbi, functionName: 'poolIdOf', args: [t] }]))
      onXeno.forEach((t, i) => { const k = r[i * 2], id = r[i * 2 + 1]; if (k && id) found.push({ key: id, kind: 'v4', dex: 'Xeno', t0: String(k.currency0).toLowerCase(), t1: String(k.currency1).toLowerCase(), fee: 0, spacing: 10, hooks: hook, sqrt: null, ticks: 0, made: null, madeTs: null, pad: 'xeno', own: t }) })
    }

    // tokens nobody has seen yet
    const fresh = new Set<string>()
    for (const f of found) for (const a of [f.t0, f.t1]) if (!this.isBase(a) && !getToken(c.id, a)) fresh.add(a)
    const list = [...fresh, ...flap.map(l => addrAt(l.data, 3)), ...xeno.map(l => addr(l.topics[1]!))]
    const meta = new Map<string, { name: string; symbol: string; decimals: number; supply: bigint } | null>()
    if (list.length) {
      const r = await this.rpc.read(list.flatMap(address => ['name', 'symbol', 'decimals', 'totalSupply'].map(functionName => ({ address, abi: erc20, functionName }))))
      list.forEach((a, i) => {
        const [name, symbol, decimals, supply] = r.slice(i * 4, i * 4 + 4)
        meta.set(a, decimals === null || supply === null || Number(decimals) > 36 ? null : { name: name ?? '', symbol: symbol ?? '', decimals: Number(decimals), supply: big(supply) })
      })
    }
    // who sent the transaction that made a new token
    const makers = new Map<string, string>()
    const wholly = (a: string) => { const b = born.get(a), m = meta.get(a); return !!b && !!m && m.supply > 0n && b.minted >= m.supply }
    const ask = [...fresh].filter(wholly)
    if (ask.length) {
      const r = await this.rpc.batch(ask.map(a => ({ method: 'eth_getTransactionByHash', params: [born.get(a)!.tx] })))
      ask.forEach((a, i) => { const x = r[i] as any; if (x && !(x instanceof Error) && x.from) makers.set(a, String(x.from).toLowerCase()) })
    }

    return () => {
      const before = new Set([...fresh].filter(a => getToken(c.id, a)))
      add.forEach(f => f())
      for (const l of [...flap.map(l => addrAt(l.data, 3)), ...xeno.map(l => addr(l.topics[1]!))]) {
        const t = getToken(c.id, l), m = meta.get(l)
        if (t && m) setToken(t, { ...(t.ledger ? {} : { supply: m.supply.toString() }), decimals: m.decimals, ...(t.name ? {} : { name: m.name.slice(0, 40), symbol: m.symbol.slice(0, 16) }) })
      }
      for (const a of fresh) {
        const m = meta.get(a)
        if (!m || before.has(a)) continue
        const b = born.get(a), whole = wholly(a)
        const t = addToken({ chain: c.id, address: a, name: m.name, symbol: m.symbol, decimals: m.decimals, supply: m.supply.toString(), created_at: whole ? b!.ts : null, created_block: whole ? b!.block : null, ledger: whole && c.transfers ? 1 : 0 })
        if (t.ledger) startLedger(t)
        const maker = makers.get(a)
        if (maker) setCreator(t, maker, 'the wallet that sent the creating transaction', b!.tx, b!.ts)
      }
      for (const f of found) {
        const side = f.own ? { own: f.own, quote: f.own === f.t0 ? f.t1 : f.t0 } : this.sides(f.t0, f.t1)
        const own = side && getToken(c.id, side.own)
        const p = addPool({ chain: c.id, key: f.key, kind: f.kind, dex: f.dex, token: own ? own.id : null, token0: f.t0, token1: f.t1, base0: side ? (side.own === f.t0 ? 1 : 0) : null, quote: side?.quote ?? null, fee: f.fee, spacing: f.spacing, hooks: f.hooks && f.hooks !== ZERO ? f.hooks : null, sqrt: f.sqrt, ticks: f.ticks, created_at: f.madeTs, created_block: f.made })
        if (!own) continue
        // from here on this token is counted by ourselves
        if (own.source === 'api') { setToken(own, { source: 'chain', pool: p.id }); if (c.transfers && !own.ledger && !this.adopted.has(own.address)) { this.adopted.add(own.address); this.adopt.push(own.address) } }
        if (own.pool === null) setToken(own, { pool: p.id })
        if (f.pad) setToken(own, { pad: f.pad, pad_state: own.pad_state ?? 'curve', pool: p.id })
        this.wantLiquidity.add(p.id)
        // a token older than its pool: its holders are counted from its first block, if that is not long ago
        if (f.made && c.transfers && !own.ledger && !this.adopted.has(own.address)) { this.adopted.add(own.address); if (this.adopt.length < 5000) this.adopt.push(own.address) }
      }
    }
  }

  private sides(t0: string, t1: string): { own: string; quote: string } | null {
    const b0 = this.isBase(t0), b1 = this.isBase(t1)
    if (b0 && b1) return null
    if (b0) return { own: t1, quote: t0 }
    if (b1) return { own: t0, quote: t1 }
    const a = getToken(this.chain.id, t0), b = getToken(this.chain.id, t1)
    const la = a?.price ? a.liquidity ?? 0 : 0, lb = b?.price ? b.liquidity ?? 0 : 0
    if (Math.max(la, lb) < 20_000) return null
    return la >= lb ? { own: t1, quote: t0 } : { own: t0, quote: t1 }
  }
  private isSkipped(key: string) { const t = this.skipped.get(key); return t !== undefined && Date.now() - t < 6 * 3600_000 }
  private skip(key: string) { if (this.skipped.size > 100_000) this.skipped.clear(); this.skipped.set(key, Date.now()) }

  // ------------------------------------------------------------ after a step: liquidity, stats, older tokens

  private async after(catchingUp: boolean) {
    const ids = [...touched].filter(id => tokenById(id)?.chain === this.chain.id)
    for (const id of ids) touched.delete(id)
    for (const id of ids) if (!this.wantStats.has(id)) this.wantStats.set(id, 0)
    if (ids.length) this.onTrades?.(ids)
    if (catchingUp && this.wantStats.size < 3000) return
    await this.refreshLiquidity(catchingUp ? 400 : 600)
    const t = now()
    let n = 0
    const due = [...this.wantStats.keys()]
    db.tx(() => {
      for (const id of due) {
        const k = tokenById(id)
        if (!k) { this.wantStats.delete(id); continue }
        if (!catchingUp && t - k.stats_at < 8) continue
        refreshStats(id, t)
        this.wantStats.delete(id)
        if (++n > 1500) break
      }
    })
    if (!catchingUp && !this.adopting) this.adopting = this.adoptOne().finally(() => { this.adopting = null })
  }

  /** A pool paid in another token is worth at most what that token itself can be sold for. Else two coins could make each other rich. */
  private sound(p: Pool, usd: number): number { return this.isBase(p.quote!) ? usd : Math.min(usd, getToken(this.chain.id, p.quote!)?.liquidity ?? 0) }

  /** Reads what is inside the pools that changed. */
  async refreshLiquidity(max: number) {
    const t = now(), c = this.chain
    const due: Pool[] = []
    for (const id of this.wantLiquidity) {
      const p = poolById(id)
      if (!p || !p.token) { this.wantLiquidity.delete(id); continue }
      if (t - p.liquidity_at < 45) continue
      due.push(p)
      this.wantLiquidity.delete(id)
      if (due.length >= max) break
    }
    if (!due.length) return
    // Concentrated pools older than our own view: their steps are read once, at the block we stand at.
    let loads = 0
    for (const p of due) if (p.kind === 'v4' && !p.ticks && loads < 12 && (tokenById(p.token!)?.last_trade ?? 0) > t - 86400) { loads++; await this.loadTicks(p).catch(() => {}) }
    const reads: Read[] = [], who: Pool[] = []
    for (const p of due) {
      if (p.kind === 'v2') { reads.push({ address: p.key, abi: v2pool, functionName: 'getReserves' }); who.push(p) }
      else if (p.kind === 'v3') { reads.push({ address: p.quote!, abi: erc20, functionName: 'balanceOf', args: [p.key] }); who.push(p) }
      else if (p.kind === 'flap') { reads.push({ address: c.launchpads.flap!.portal, abi: flapPortal, functionName: 'getTokenV7', args: [p.token0!] }); who.push(p) }
      else if (p.dex === 'Xeno') { reads.push({ address: c.launchpads.xeno!.hook, abi: xenoAbi, functionName: 'progress', args: [p.token1!] }); who.push(p) }
    }
    const r = await this.rpc.read(reads)
    db.tx(() => {
      who.forEach((p, i) => {
        const x = r[i], q = this.quoteUsd(p.quote!), token = tokenById(p.token!)
        if (x === null || q === null || !token) return
        const one = 10 ** this.quoteDecimals(p.quote!)
        if (p.kind === 'v2') setPool(p, { liquidity: this.sound(p, 2 * (Number(p.base0 ? x[1] : x[0]) / one) * q), liquidity_at: t })
        else if (p.kind === 'v3') setPool(p, { liquidity: this.sound(p, 2 * (Number(x) / one) * q), liquidity_at: t })
        else if (p.kind === 'flap') {
          setPool(p, { liquidity: this.sound(p, 2 * (Number(x.reserve) / one) * q), liquidity_at: t })
          const listed = Number(x.status) === 4, pool = String(x.pool).toLowerCase()
          setToken(token, { pad_progress: Number(x.progress) / 1e16, pad_state: listed ? 'dex' : 'curve' })
          if (listed) { const next = getPool(c.id, pool); if (next && token.pool !== next.id) setToken(token, { pool: next.id }) }
        } else {
          setToken(token, { pad_progress: x[4] ? 100 : Math.min(100, (Number(x[1]) / Math.max(1, Number(x[2]))) * 100), pad_state: x[4] ? 'dex' : 'curve' })
          if (!p.ticks) setPool(p, { liquidity: this.sound(p, 2 * (Number(x[1]) / one) * q), liquidity_at: t })
        }
      })
      for (const p of due) if (p.kind === 'v4' && p.ticks && p.sqrt) {
        const q = this.quoteUsd(p.quote!)
        if (q !== null) setPool(p, { liquidity: this.sound(p, 2 * (quoteInside(p, p.sqrt, ticksOf(p.id)) / 10 ** this.quoteDecimals(p.quote!)) * q), liquidity_at: t, sqrt: p.sqrt })
      }
      for (const id of new Set(due.map(p => p.token!))) this.choosePool(id)
    })
  }

  /** The price comes from the pool with the most in it. A token's liquidity is all its pools together. */
  private choosePool(id: number) {
    const t = tokenById(id)
    if (!t) return
    const rows = db.all<{ id: number; liquidity: number | null; kind: string }>('SELECT id,liquidity,kind FROM pools WHERE token=? AND ok=1', id)
    let sum = 0, best: { id: number; liquidity: number | null } | null = null, mine = 0, measured = false
    for (const p of rows) {
      if (p.kind === 'flap' && t.pad_state === 'dex') continue
      if (p.liquidity === null) continue
      measured = true
      sum += p.liquidity
      if (p.id === t.pool) mine = p.liquidity
      if (!best || p.liquidity > (best.liquidity ?? 0)) best = p
    }
    if (measured) t.liquidity = sum
    // moves only when another pool is clearly bigger, so the chart does not jump between two
    if (best && best.id !== t.pool && (best.liquidity ?? 0) > mine * 1.5) t.pool = best.id
    setToken(t, { liquidity: t.liquidity, pool: t.pool })
    this.wantStats.set(id, 0)
  }

  /** The steps of a pool that was made before we looked, read at the block that is booked last. */
  async loadTicks(p: Pool) {
    const sv = this.chain.v4?.stateView
    if (!sv || !p.spacing) return
    const at = this.cursor, spacing = p.spacing
    const lo = Math.floor(Math.ceil(-887272 / spacing) / 256), hi = Math.floor(Math.floor(887272 / spacing) / 256)
    if (hi - lo > 7000) return
    const words = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
    const maps = await this.rpc.read(words.map(w => ({ address: sv, abi: stateView, functionName: 'getTickBitmap', args: [p.key, w] })), at, 700)
    const ticks: number[] = []
    maps.forEach((m, i) => {
      let v = big(m ?? 0n)
      for (let bit = 0; v > 0n; bit++, v >>= 1n) if (v & 1n) ticks.push((words[i]! * 256 + bit) * spacing)
    })
    if (ticks.length > 4000) return
    const nets = await this.rpc.read([...ticks.map(k => ({ address: sv, abi: stateView, functionName: 'getTickLiquidity', args: [p.key, k] })), { address: sv, abi: stateView, functionName: 'getSlot0', args: [p.key] }], at, 400)
    if (nets.some(n => n === null) || at !== this.cursor) return
    db.tx(() => {
      db.run('DELETE FROM ticks WHERE pool=?', p.id)
      ticks.forEach((k, i) => db.run('INSERT INTO ticks VALUES(?,?,?)', p.id, k, String(nets[i][1])))
      setPool(p, { ticks: 2, sqrt: Number(nets[nets.length - 1][0]) })
    })
  }

  /** Counts the holders of a token that was made up to three days before its pool. Runs beside the reading of the chain, one token at a time. */
  async adoptOne() {
    const a = this.adopt.shift()
    if (!a) return
    const c = this.chain, t = getToken(c.id, a)
    if (!t || t.ledger) return
    try {
      const [decimals, supply] = await this.rpc.read(['decimals', 'totalSupply'].map(functionName => ({ address: a, abi: erc20, functionName })))
      if (decimals !== null && supply !== null) { setToken(t, { decimals: Number(decimals), supply: String(supply) }); this.wantStats.set(t.id, 0) }
      const back = Math.floor((3 * 86400_000) / c.blockMs)
      const made = await this.rpc.madeAt(a, this.cursor || this.head, Math.max(0, this.cursor - back))
      if (made === null) return
      const logs: Log[] = []
      let have = made - 1
      const upTo = async (end: number) => {
        const spans: [number, number][] = []
        for (let x = have + 1; x <= end; x += c.span) spans.push([x, Math.min(x + c.span - 1, end)])
        const got: Log[][] = new Array(spans.length)
        let next = 0
        await Promise.all(Array.from({ length: 4 }, async () => {
          while (next < spans.length && !this.stop) {
            const i = next++
            got[i] = await this.rpc.call<Log[]>('eth_getLogs', [{ address: a, fromBlock: hex(spans[i]![0]), toBlock: hex(spans[i]![1]), topics: [topic.transfer] }], 20_000)
          }
        }))
        if (this.stop) throw new Error('stopped')
        for (const l of got.flat()) if (l.topics.length === 3) logs.push(l)
        have = end
      }
      await upTo(this.cursor)
      const first = logs.length ? logs.reduce((x, y) => (num(y.blockNumber) - num(x.blockNumber) || num(y.logIndex) - num(x.logIndex)) < 0 ? y : x) : undefined
      const maker = first ? (await this.rpc.call<any>('eth_getTransactionByHash', [first.transactionHash]))?.from : null
      // the reader went on meanwhile: the last blocks are added until both stand at the same one
      for (let i = 0; have !== this.cursor; i++) { if (i > 20) { this.adopt.push(a); return } await upTo(this.cursor) }
      logs.sort((x, y) => num(x.blockNumber) - num(y.blockNumber) || num(x.logIndex) - num(y.logIndex))
      this.dirty = true
      db.tx(() => {
        setToken(t, { created_block: made, created_at: first ? this.ts(first) : null, ledger: 1 })
        startLedger(t)
        if (maker) setCreator(t, String(maker).toLowerCase(), 'the wallet that sent the creating transaction', first!.transactionHash, this.ts(first!))
        for (const l of logs) {
          const from = addr(l.topics[1]!), dest = addr(l.topics[2]!), amount = word(l.data, 0)
          applyTransfer(t, from, dest, amount)
          if (isDevWallet(t.id, from) || isDevWallet(t.id, dest))
            devTransfer(t, { from, to: dest, amount, tx: l.transactionHash, block: num(l.blockNumber), idx: num(l.logIndex), ts: this.ts(l), sale: null })
        }
      })
      this.dirty = false
    } catch { /* it stays as it was, without a count of its holders */ }
  }

  status() {
    return { chain: this.chain.slug, block: this.cursor, head: this.head, behind: this.behind, seconds: Math.round((this.behind * this.chain.blockMs) / 1000), native: this.native, error: this.lastError, nodes: this.rpc.health() }
  }
}
