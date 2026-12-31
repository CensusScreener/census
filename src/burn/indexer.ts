// Reads every burn from the contract and does what it was for. Only the contracts named in the config are listened to.
import { decodeEventLog, type Abi } from 'viem'
import { chainById, config, isSolana } from '../config.ts'
import { db } from '../db.ts'
import { rpcFor, hex, num, type Rpc } from '../chain/rpc.ts'
import type { Log } from '../chain/logs.ts'
import { addToken, getToken, type Token } from '../market/store.ts'
import { erc20 } from '../chain/abis.ts'
import { fetchToken } from '../source/gecko.ts'
import { holds } from '../chain/balance.ts'
import { ensurePage, labelFor, ownWallets, pageOf, turnOn } from '../page/pages.ts'
import { bookCall } from '../page/calls.ts'
import { readQuestion } from '../page/ask.ts'
import { note, changed } from '../page/history.ts'
import { maybeRelease } from '../page/takeover.ts'
import { exact, now } from '../util/num.ts'
import { tokenFromWord, walletFromWord } from './ids.ts'
import burner from './burner.json' with { type: 'json' }

export interface Burn {
  contract: string; n: number; block: number; idx: number; ts: number; tx: string; kind: number; chain: number; token: string; page: string; ref: string
  sender: string; payer: string; payer_chain: number; proven: number; held: number | null; okb: string; burned: string; usd: number | null; was: string | null
}
export interface Intent { id: string; kind: number; chain: number; token: string; payer: string; payer_chain: number; body: string; sig: string | null; at: number; burn: string | null }

/** Finds or makes the token a burn is about. A page can be paid for any token on any of the chains. */
export async function meetToken(chain: number, address: string): Promise<Token | null> {
  const have = getToken(chain, address), c = chainById.get(chain)
  if (have) return have
  if (!c) return null
  const got = await fetchToken(c, address).catch(() => undefined)
  if (got) return got
  if (isSolana(chain)) {
    const r = await rpcFor(c).call<any>('getAccountInfo', [address, { encoding: 'jsonParsed' }])
    const i = r?.value?.data?.parsed
    if (i?.type !== 'mint') return null
    const m = i.info.extensions?.find((e: any) => e.extension === 'tokenMetadata')?.state
    return addToken({ chain, address, name: m?.name ?? '', symbol: m?.symbol ?? '', decimals: i.info.decimals, supply: String(i.info.supply), source: 'api' })
  }
  const [name, symbol, decimals, supply] = await rpcFor(c).read(['name', 'symbol', 'decimals', 'totalSupply'].map(functionName => ({ address, abi: erc20, functionName })))
  if (decimals === null || supply === null) return null
  return addToken({ chain, address, name: name ?? '', symbol: symbol ?? '', decimals: Number(decimals), supply: String(supply), source: c.mode === 'api' ? 'api' : 'chain' })
}

export class BurnReader {
  readonly rpc: Rpc
  lastOkAt = 0
  lastError = ''
  private stop = false
  private native: () => number | null
  onBurn: ((b: Burn) => void) | null = null
  constructor(native: () => number | null, rpc = rpcFor(chainById.get(config.coin.chain)!)) { this.native = native; this.rpc = rpc }

  end() { this.stop = true }
  async run() {
    while (!this.stop) {
      try { await this.step(); this.lastOkAt = now(); this.lastError = '' } catch (e) { this.lastError = e instanceof Error ? e.message : String(e) }
      await new Promise(r => setTimeout(r, 2000))
    }
  }

  private busy: Promise<number> | null = null
  /** One look at a time: the loop and a visitor who waits for a receipt share it. */
  step(): Promise<number> { return (this.busy ??= this.look().finally(() => { this.busy = null })) }

  /** What could not be finished because a chain was silent at that moment: pages paid in full that are not on, calls without a price. */
  async mend(): Promise<void> {
    for (const b of db.all<Burn>("SELECT b.* FROM burns b LEFT JOIN pages p ON p.chain=b.chain AND p.token=b.token WHERE b.kind=1 AND p.on_at IS NULL AND b.ts>unixepoch()-2592000 GROUP BY b.contract,b.chain,b.token")) {
      if (!this.full(b)) continue
      const t = await meetToken(b.chain, b.token).catch(() => null), last = db.get<Burn>('SELECT * FROM burns WHERE contract=? AND chain=? AND token=? AND kind=1 ORDER BY n DESC LIMIT 1', b.contract, b.chain, b.token)!
      if (t && !pageOf(b.chain, b.token).on_at) { await turnOn(t, last.ts, last.tx); await maybeRelease(t).catch(() => {}); changed(b.chain, b.token) }
    }
    for (const b of db.all<Burn>("SELECT * FROM burns WHERE kind=3 AND ts>unixepoch()-86400 AND NOT EXISTS(SELECT 1 FROM calls WHERE ref=contract||':'||n)")) {
      const t = await meetToken(b.chain, b.token).catch(() => null)
      if (t) { bookCall(t, { ref: b.contract + ':' + b.n, caller: b.payer, tx: b.tx, block: b.block, at: b.ts }); changed(b.chain, b.token) }
    }
  }

  private async look(): Promise<number> {
    const c = chainById.get(config.coin.chain)!
    let n = 0
    if (!config.coin.burners.length) return 0
    const head = (await this.rpc.blockNumber()) - c.lag
    for (const b of config.coin.burners) {
      const k = `burns:${b.address}`
      let at = Number(db.meta(k) ?? b.fromBlock - 1)
      while (at < head) {
        const spans: [number, number][] = []
        for (let a = at + 1; a <= head && spans.length < 8; a += c.span) spans.push([a, Math.min(a + c.span - 1, head)])
        const got = (await Promise.all(spans.map(([x, y]) => this.rpc.call<Log[]>('eth_getLogs', [{ address: b.address, fromBlock: hex(x), toBlock: hex(y) }])))).flat()
        got.sort((x, y) => num(x.blockNumber) - num(y.blockNumber) || num(x.logIndex) - num(y.logIndex))
        for (const l of got) if (l.address.toLowerCase() === b.address && (await this.take(l))) n++
        at = spans[spans.length - 1]![1]
        db.setMeta(k, at)
      }
    }
    return n
  }

  async take(l: Log): Promise<boolean> {
    let e: any
    try { e = decodeEventLog({ abi: burner.abi as Abi, data: l.data as `0x${string}`, topics: l.topics as any }) } catch { return false }
    if (e.eventName !== 'Burned') return false
    const x = e.args, contract = l.address.toLowerCase(), chain = Number(x.chain), n = Number(x.id)
    if (db.get('SELECT 1 FROM burns WHERE contract=? AND n=?', contract, n)) return false
    const token = tokenFromWord(chain, x.token), sender = String(x.sender).toLowerCase(), payer = walletFromWord(x.payer)
    const ts = l.blockTimestamp ? num(l.blockTimestamp) : num((await this.rpc.call<any>('eth_getBlockByNumber', [l.blockNumber, false])).timestamp)
    const intent = db.get<Intent>('SELECT * FROM intents WHERE id=?', x.ref)
    // Who paid is proved by sending it, or by a signature given before the payment. A name somebody else wrote into the order is not proof.
    const proven = sender === payer || (!!intent?.sig && intent.payer === payer && intent.token === token && intent.chain === chain)
    const native = this.native(), t = await meetToken(chain, token).catch(() => null)
    // For "Holders paid": did this wallet hold the token when it paid.
    let held: number | null = null
    if (t && x.kind === 1) held = await holds(t, payer, chain === config.coin.chain ? num(l.blockNumber) : undefined).then(h => (h > 0n ? 1 : 0), () => null)
    const row: Burn = {
      contract, n, block: num(l.blockNumber), idx: num(l.logIndex), ts, tx: l.transactionHash, kind: x.kind, chain, token, page: x.page, ref: x.ref, sender, payer,
      payer_chain: payer.startsWith('0x') ? (proven && intent?.payer_chain ? intent.payer_chain : config.coin.chain) : config.relay.solana, proven: proven ? 1 : 0, held,
      okb: x.okb.toString(), burned: x.burned.toString(), usd: native ? (Number(x.okb) / 1e18) * native : null, was: null,
    }
    db.tx(() => {
      db.run('INSERT INTO burns(contract,n,block,idx,ts,tx,kind,chain,token,page,ref,sender,payer,payer_chain,proven,held,okb,burned,usd,was) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        contract, n, row.block, row.idx, ts, row.tx, row.kind, chain, token, row.page, row.ref, sender, payer, row.payer_chain, row.proven, held, row.okb, row.burned, row.usd, null)
      if (intent) db.run('UPDATE intents SET burn=? WHERE id=?', row.tx, intent.id)
      if (row.kind === 1) this.part(t, row)
      if (row.kind === 2) this.question(row, intent)
      if (row.kind === 3 && t) bookCall(t, { ref: contract + ':' + n, caller: payer, tx: row.tx, block: row.block, at: ts })
    })
    if (row.kind === 1 && t) {
      const p = pageOf(chain, token)
      if (!p.on_at && this.full(row)) {
        try {
          await turnOn(t, ts, row.tx)
          // a page can be paid for a token whose developer is long gone
          await maybeRelease(t).catch(() => {})
        } catch { /* mend() does it again */ }
      } else if (p.on_at) db.run('UPDATE pages SET label=? WHERE chain=? AND token=?', labelFor(t), chain, token)
    }
    changed(chain, token)
    this.onBurn?.(row)
    return true
  }

  /** Each contract has its own price and its own count, so parts of two contracts are never added up to one page. */
  private full(b: Burn): boolean {
    const price = priceOf(b.contract)
    return price > 0n && paidAt(b.contract, b.chain, b.token) >= price
  }

  private part(t: Token | null, b: Burn) {
    ensurePage(b.chain, b.token)
    db.run('UPDATE pages SET okb=?, contract=?, price=? WHERE chain=? AND token=?', paidAt(b.contract, b.chain, b.token).toString(), b.contract, priceOf(b.contract).toString(), b.chain, b.token)
    const who = t && b.proven && ownWallets(t).includes(b.payer) ? 'The developer' : 'A wallet'
    note(b.chain, b.token, 'part', `${who} burned ${exact(BigInt(b.okb), 18, 6)} OKB of $${config.coin.symbol} for this page.`, { who: b.payer, tx: b.tx, ts: b.ts })
  }

  private question(b: Burn, i: Intent | undefined) {
    // The text itself is not on the chain, only its fingerprint. Without the draft that belongs to it there is nothing to show but the receipt.
    if (!i || i.kind !== 2 || i.chain !== b.chain || i.token !== b.token || i.payer !== b.payer || !b.proven) return
    let body: string
    try { body = readQuestion(i.body) } catch { return }
    db.run('INSERT OR IGNORE INTO questions(chain,token,ref,asker,body,tx,at) VALUES(?,?,?,?,?,?,?)', b.chain, b.token, b.ref, b.payer, body, b.tx, b.ts)
  }
}

export function paidAt(contract: string, chain: number, token: string): bigint {
  return db.all<{ okb: string }>('SELECT okb FROM burns WHERE contract=? AND chain=? AND token=? AND kind=1', contract, chain, token).reduce((a, r) => a + BigInt(r.okb), 0n)
}

const prices = new Map<string, bigint>()
export const priceOf = (contract: string) => prices.get(contract) ?? BigInt(db.meta(`price:${contract}`) ?? '0')
/** The price of a page is what its contract says, not what a file says. */
export async function readPrices(rpc = rpcFor(chainById.get(config.coin.chain)!)): Promise<void> {
  for (const b of config.coin.burners) {
    if (prices.has(b.address)) continue
    const [p, coin] = await rpc.read(['pagePrice', 'census'].map(functionName => ({ address: b.address, abi: burner.abi as Abi, functionName })))
    if (p === null || coin === null) throw new Error('The burn contract does not answer')
    if (String(coin).toLowerCase() !== config.coin.address) throw new Error('The burn contract belongs to another coin than the one in the config')
    prices.set(b.address, BigInt(p))
    db.setMeta(`price:${b.address}`, String(p))
  }
}

export const burns = (n = 50, before?: { ts: number; n: number }) => before
  ? db.all<Burn>('SELECT * FROM burns WHERE (ts<? OR (ts=? AND n<?)) ORDER BY ts DESC, n DESC LIMIT ?', before.ts, before.ts, before.n, n)
  : db.all<Burn>('SELECT * FROM burns ORDER BY ts DESC, n DESC LIMIT ?', n)
export const burnByTx = (tx: string) => db.all<Burn>('SELECT * FROM burns WHERE tx=? ORDER BY idx', tx)
export function totals(): { n: number; burned: bigint; okb: bigint; wallets: number } {
  let burned = 0n, okb = 0n, n = 0
  for (const b of db.all<{ burned: string; okb: string }>('SELECT burned,okb FROM burns')) { burned += BigInt(b.burned); okb += BigInt(b.okb); n++ }
  return { n, burned, okb, wallets: db.get<{ n: number }>('SELECT count(DISTINCT payer) n FROM burns')!.n }
}
