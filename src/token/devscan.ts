// Finds a developer and what they did for tokens that are older than our own count, and looks up the ends of moves that were left open.
import { db } from '../db.ts'
import { chainById, config, isSolana, SOLANA, type ChainConfig } from '../config.ts'
import { rpcFor, hex, num, RpcError, type Rpc } from '../chain/rpc.ts'
import { topic, erc20, xenoAbi } from '../chain/abis.ts'
import { addr, addrAt, isGone, word, type Log } from '../chain/logs.ts'
import { getToken, setToken, tokenById, type Token } from '../market/store.ts'
import { addDevWallet, addMove, devOf, devWallets, dropDevWallet, ledgerHeld, pending, recount, setCreator, type Move, type MoveKind } from './dev.ts'
import { plumbing } from './ledger.ts'
import { encode58 } from '../util/base58.ts'
import { bps, now } from '../util/num.ts'

const SWAPS = new Set([topic.v2swap, topic.aeroSwap, topic.v3swap, topic.pancakeSwap, topic.v4swap, topic.flapSold, topic.xenoTrade])
const isPerson = (code: unknown) => typeof code === 'string' && (code === '0x' || code.startsWith('0xef0100'))
const wide = (a: string) => '0x' + a.slice(2).padStart(64, '0')

/** Looks at the other end of open moves: a contract is not followed, an ordinary wallet is. */
export async function settleMoves(limit = 20): Promise<void> {
  for (const id of [...pending].slice(0, limit)) {
    const t = tokenById(id)
    pending.delete(id)
    if (!t || isSolana(t.chain)) continue
    const rpc = rpcFor(chainById.get(t.chain)!)
    const list = db.all<Move>("SELECT * FROM dev_moves WHERE token=? AND kind IN ('moved','open')", id)
    try {
      const others = [...new Set(list.map(m => m.other!))]
      const codes = new Map(await rpc.batch(others.map(a => ({ method: 'eth_getCode', params: [a, 'latest'] }))).then(r => r.map((c, i) => [others[i]!, c] as const)))
      const open = list.filter(m => m.kind === 'open')
      const receipts = await rpc.batch(open.map(m => ({ method: 'eth_getTransactionReceipt', params: [m.tx] })))
      if ([...codes.values(), ...receipts].some(x => x instanceof Error)) { pending.add(id); continue }
      const start = db.get<{ tx: string | null }>('SELECT tx FROM dev_wallets WHERE token=? AND depth=0 LIMIT 1', id)?.tx
      db.tx(() => {
        let dropped = false
        for (const m of list) {
          const person = isPerson(codes.get(m.other!)), r = receipts[open.indexOf(m)] as any
          let kind: MoveKind = m.kind
          if (m.kind === 'open' && r?.logs?.some((l: Log) => SWAPS.has(l.topics[0]!))) kind = 'sold'
          else if (!person) kind = 'contract'
          else if (m.kind === 'open') kind = bps(BigInt(m.amount), BigInt(devOf(id)!.peak)) < config.takeover.followMinShareBps ? 'given' : 'moved'
          if (!person && devWallets(id).includes(m.other!)) {
            // It was followed for a moment, but it is a contract. What it sent on is not the developer's doing.
            dropDevWallet(id, m.other!)
            db.run('DELETE FROM dev_moves WHERE token=? AND wallet=?', id, m.other!)
            dropped = true
          }
          if (kind === 'contract' && m.tx === start) { db.run('DELETE FROM dev_moves WHERE id=?', m.id); dropped = true }
          else if (kind !== m.kind) db.run('UPDATE dev_moves SET kind=? WHERE id=?', kind, m.id)
          if (kind === 'moved' && person && !devWallets(id).includes(m.other!)) {
            const depth = db.get<{ depth: number }>('SELECT depth FROM dev_wallets WHERE token=? AND wallet=?', id, m.wallet)?.depth ?? 0
            if (depth < config.takeover.followDepth) addDevWallet(id, m.other!, 'received from ' + m.wallet, m.tx, depth + 1, m.ts)
          }
        }
        if (!t.ledger) return
        const held = ledgerHeld(id)
        if (dropped) {
          const outs = db.all<{ amount: string; other: string; kind: string }>('SELECT amount,other,kind FROM dev_moves WHERE token=?', id).filter(m => !(m.kind === 'moved' && devWallets(id).includes(m.other))).reduce((a, m) => a + BigInt(m.amount), held)
          if (outs < BigInt(devOf(id)!.peak)) db.run('UPDATE devs SET peak=? WHERE token=?', outs.toString(), id)
        }
        recount(t, held)
      })
    } catch { pending.add(id) }
  }
}

// ---------------------------------------------------------------- EVM tokens from before our own count

export async function findCreator(t: Token): Promise<void> {
  if (devOf(t.id)) return
  const c = chainById.get(t.chain)!
  if (!c.archive) return
  const rpc = rpcFor(c), head = (await rpc.blockNumber()) - c.lag - 2
  const made = t.created_block ?? (await rpc.madeAt(t.address, head))
  if (made === null) return
  const logs = await rpc.call<Log[]>('eth_getLogs', [{ address: t.address, fromBlock: hex(made), toBlock: hex(made) }])
  const first = logs[0]
  const b = await rpc.call<any>('eth_getBlockByNumber', [hex(made), !first])
  const ts = num(b.timestamp)
  if (!t.created_block || !t.created_at) setToken(t, { created_block: made, created_at: ts })
  let maker: string | null = null, found = 'the wallet that sent the creating transaction', tx: string | null = first?.transactionHash ?? null
  if (first) {
    const r = await rpc.call<any>('eth_getTransactionReceipt', [first.transactionHash])
    maker = String(r.from).toLowerCase()
    const flap = r.logs.find((l: Log) => l.topics[0] === topic.flapCreated && l.address.toLowerCase() === c.launchpads.flap?.portal && addrAt(l.data, 3) === t.address)
    if (flap) { maker = addrAt(flap.data, 1); found = 'the launch record on Flap' }
  } else {
    // a contract without any record in its first block: the one transaction there that made it
    const plain = b.transactions.filter((x: any) => !x.to)
    if (plain.length === 1) { maker = String(plain[0].from).toLowerCase(); tx = plain[0].hash }
  }
  if (c.launchpads.xeno && t.pad === 'xeno') {
    const [w] = await rpc.read([{ address: c.launchpads.xeno.factory, abi: xenoAbi, functionName: 'creatorOf', args: [t.address] }])
    if (w && !isGone(String(w).toLowerCase())) { maker = String(w).toLowerCase(); found = 'the launch record on Xeno' }
  }
  if (maker) setCreator(t, maker, found, tx, ts)
}

/** What a transfer out of a developer wallet was. */
async function classify(c: ChainConfig, rpc: Rpc, t: Token, l: Log, peak: bigint): Promise<MoveKind> {
  const to = addr(l.topics[2]!)
  if (isGone(to)) return 'burned'
  const [r, code] = await rpc.batch([{ method: 'eth_getTransactionReceipt', params: [l.transactionHash] }, { method: 'eth_getCode', params: [to, 'latest'] }])
  if (r instanceof Error || code instanceof Error) throw new Error('not answered')
  if ((r as any).logs.some((x: Log) => SWAPS.has(x.topics[0]!))) return 'sold'
  if (plumbing(t).has(to) || !isPerson(code)) return 'contract'
  return bps(word(l.data, 0), peak) < config.takeover.followMinShareBps ? 'given' : 'moved'
}

async function outgoing(rpc: Rpc, t: Token, wallet: string, from: number, to: number): Promise<Log[]> {
  return (await rpc.call<Log[]>('eth_getLogs', [{ address: t.address, fromBlock: hex(from), toBlock: hex(to), topics: [topic.transfer, wide(wallet)] }])).filter(l => l.topics.length === 3)
}

/** Follows one wallet between two blocks. Short stretches are read whole, long ones by looking at the balance and halving where it fell. */
async function walk(c: ChainConfig, rpc: Rpc, t: Token, wallet: string, from: number, to: number): Promise<{ peak: bigint; out: Log[]; whole: boolean }> {
  const at = async (blocks: number[]) => (await rpc.batch(blocks.map(b => ({ method: 'eth_call', params: [{ to: t.address, data: '0x70a08231' + wide(wallet).slice(2) }, hex(b)] })))).map(r => {
    if (r instanceof Error && !(r instanceof RpcError)) throw r
    return typeof r === 'string' && r.length >= 66 ? BigInt(r.slice(0, 66)) : 0n
  })
  const out: Log[] = []
  let peak = 0n
  if (to - from <= c.span * 30) {
    const spans: [number, number][] = []
    for (let a = from; a <= to; a += c.span) spans.push([a, Math.min(a + c.span - 1, to)])
    for (const got of await Promise.all(spans.map(([a, b]) => outgoing(rpc, t, wallet, a, b)))) out.push(...got)
    const marks = [...new Set([from, ...out.map(l => num(l.blockNumber) - 1), ...out.map(l => num(l.blockNumber)), to])].slice(0, 80)
    for (const b of await at(marks)) if (b > peak) peak = b
    return { peak, out, whole: true }
  }
  const n = 72, points = [...new Set(Array.from({ length: n + 1 }, (_, i) => Math.round(from + ((to - from) * i) / n)))]
  const bal = await at(points)
  peak = bal.reduce((a, b) => (b > a ? b : a), 0n)
  const drops = points.slice(1).map((_, i) => ({ i, d: bal[i]! - bal[i + 1]! })).filter(x => peak > 0n && bps(x.d, peak) >= 100).sort((a, b) => (b.d > a.d ? 1 : -1)).slice(0, 14)
  await Promise.all(drops.map(async ({ i }) => {
    let lo = points[i]!, hi = points[i + 1]!, high = bal[i]!
    while (hi - lo > c.span) {
      const mid = Math.floor((lo + hi) / 2), [b] = await at([mid])
      if (b! > peak) peak = b!
      if (b! < high) hi = mid
      else { lo = mid; high = b! }
    }
    out.push(...await outgoing(rpc, t, wallet, lo, hi))
  }))
  return { peak, out, whole: false }
}

const busy = new Map<number, Promise<void>>()
/** Brings a developer's record up to date for a token whose holders we do not count ourselves. */
export function scanDev(t: Token): Promise<void> {
  let p = busy.get(t.id)
  if (!p) { p = (isSolana(t.chain) ? scanSolana(t) : scanEvm(t)).finally(() => busy.delete(t.id)); busy.set(t.id, p) }
  return p
}

async function scanEvm(t: Token): Promise<void> {
  const c = chainById.get(t.chain)!, rpc = rpcFor(c)
  if (!c.archive) return
  await findCreator(t)
  const d = devOf(t.id)
  if (!d || t.ledger) return
  if (BigInt(t.supply) === 0n) {
    const [s] = await rpc.read([{ address: t.address, abi: erc20, functionName: 'totalSupply' }])
    if (s) setToken(t, { supply: String(s) })
  }
  const head = (await rpc.blockNumber()) - c.lag - 2
  let from = d.scanned || t.created_block || 0
  if (!from || from > head) return
  let peak = BigInt(d.peak)
  let whole = d.whole === 1
  const done = new Set<string>(), first = !d.scanned
  for (let wallet: string | undefined; (wallet = devWallets(t.id).find(w => !done.has(w))) && done.size < 8;) {
    done.add(wallet)
    const row = db.get<{ depth: number; tx: string | null }>('SELECT depth,tx FROM dev_wallets WHERE token=? AND wallet=?', t.id, wallet)!
    const r = await walk(c, rpc, t, wallet, first ? Math.max(from, t.created_block ?? 0) : from + 1 > head ? head : from + 1, head)
    if (!r.whole) whole = false
    if (row.depth === 0 && r.peak > peak) peak = r.peak
    for (const l of r.out.sort((a, b) => num(a.blockNumber) - num(b.blockNumber))) {
      if (devWallets(t.id).includes(addr(l.topics[2]!)) || word(l.data, 0) === 0n) continue
      const kind = await classify(c, rpc, t, l, peak || word(l.data, 0))
      if (kind === 'contract' && l.transactionHash === row.tx) continue
      const ts = l.blockTimestamp ? num(l.blockTimestamp) : num((await rpc.call<any>('eth_getBlockByNumber', [l.blockNumber, false])).timestamp)
      addMove(t.id, wallet, kind, { amount: word(l.data, 0), to: addr(l.topics[2]!), tx: l.transactionHash, block: num(l.blockNumber), idx: num(l.logIndex), ts })
      if (kind === 'moved' && row.depth < config.takeover.followDepth) addDevWallet(t.id, addr(l.topics[2]!), 'received from ' + wallet, l.transactionHash, row.depth + 1, ts)
    }
  }
  const list = devWallets(t.id)
  const bal = await rpc.read(list.map(w => ({ address: t.address, abi: erc20, functionName: 'balanceOf', args: [w] })), head)
  if (bal.some(b => b === null)) return
  db.run('UPDATE devs SET peak=?, scanned=?, checked_at=?, whole=? WHERE token=?', peak.toString(), head, now(), whole ? 1 : 0, t.id)
  recount(t, bal.reduce((a: bigint, b) => a + BigInt(b), 0n))
}

// ---------------------------------------------------------------- Solana

async function solanaCreator(t: Token, rpc: Rpc): Promise<void> {
  if (devOf(t.id) || !t.pool) return
  const p = db.get<{ key: string; dex: string }>("SELECT key,dex FROM pools WHERE token=? AND dex LIKE '%ump%' ORDER BY dex LIKE '%wap%' DESC LIMIT 1", t.id)
  if (!p) return
  const r = await rpc.call<any>('getAccountInfo', [p.key, { encoding: 'base64' }])
  const b = Buffer.from(r?.value?.data?.[0] ?? '', 'base64')
  const at = /swap/i.test(p.dex) ? 211 : 49
  if (b.length < at + 32) return
  const w = encode58(b.subarray(at, at + 32))
  if (!/^1+$/.test(w)) setCreator(t, w, 'the launch record on Pump.fun', null, t.created_at)
}

const TRADES = /Instruction: (Sell|Swap|SwapV2|SwapBaseIn|SwapBaseInput|Route|SharedAccountsRoute|SellV2|RouteV2)/
async function scanSolana(t: Token): Promise<void> {
  const rpc = rpcFor(chainById.get(SOLANA)!)
  await solanaCreator(t, rpc)
  const d = devOf(t.id)
  if (!d) return
  if (BigInt(t.supply) === 0n) {
    const s = await rpc.call<any>('getTokenSupply', [t.address])
    setToken(t, { supply: String(s.value.amount), decimals: s.value.decimals })
  }
  let peak = BigInt(d.peak), held = 0n, whole = d.whole === 1
  const done = new Set<string>()
  for (let w: string | undefined; (w = devWallets(t.id).find(x => !done.has(x))) && done.size < 5;) {
    done.add(w)
    const depth = db.get<{ depth: number }>('SELECT depth FROM dev_wallets WHERE token=? AND wallet=?', t.id, w)!.depth
    const r = await rpc.call<any>('getTokenAccountsByOwner', [w, { mint: t.address }, { encoding: 'jsonParsed' }])
    const accounts: { key: string; amount: bigint }[] = r.value.map((a: any) => ({ key: a.pubkey, amount: BigInt(a.account.data.parsed.info.tokenAmount.amount) }))
    for (const a of accounts) held += a.amount
    if (held > peak) peak = held
    // the account may be closed after the last sale, so the wallet's own list is read then
    const known = new Set(db.all<{ tx: string }>('SELECT tx FROM dev_moves WHERE token=? AND wallet=?', t.id, w).map(m => m.tx))
    const all = await rpc.call<any[]>('getSignaturesForAddress', [accounts[0]?.key ?? w, { limit: 60 }])
    const last = all[all.length - 1]
    // more than one look can hold: say so instead of claiming to know it all
    if (all.length >= 40 && (d.scanned ? last.slot > d.scanned : !t.created_at || last.blockTime > t.created_at)) whole = false
    const sigs = all.filter(s => !s.err && !known.has(s.signature) && (!d.scanned || s.slot > d.scanned) && (!t.created_at || s.blockTime >= t.created_at - 5)).slice(-40)
    const txs = await rpc.batch(sigs.map(s => ({ method: 'getTransaction', params: [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }] })))
    for (let i = txs.length - 1; i >= 0; i--) {
      const x = txs[i] as any
      if (!x || x instanceof Error) continue
      const side = (list: any[]) => { const m = new Map<string, bigint>(); for (const b of list ?? []) if (b.mint === t.address) m.set(b.owner, (m.get(b.owner) ?? 0n) + BigInt(b.uiTokenAmount.amount)); return m }
      const pre = side(x.meta.preTokenBalances), post = side(x.meta.postTokenBalances)
      const before = pre.get(w) ?? 0n, after = post.get(w) ?? 0n
      if (before > peak) peak = before
      if (after > peak) peak = after
      if (after >= before) continue
      const gain = [...post].map(([o, v]) => ({ o, d: v - (pre.get(o) ?? 0n) })).filter(g => g.d > 0n && g.o !== w).sort((a, b) => (b.d > a.d ? 1 : -1))[0]
      const traded = x.meta.logMessages?.some((l: string) => TRADES.test(l))
      const kind: MoveKind = !gain ? 'burned' : traded ? 'sold' : bps(before - after, peak) < config.takeover.followMinShareBps ? 'given' : 'moved'
      const sig = sigs[i]!
      addMove(t.id, w, kind, { amount: before - after, to: gain?.o ?? '', tx: sig.signature, block: sig.slot, idx: 0, ts: sig.blockTime })
      if (kind === 'moved') {
        const info = await rpc.call<any>('getAccountInfo', [gain!.o, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }])
        const person = !info?.value || info.value.owner === '11111111111111111111111111111111'
        if (!person) db.run("UPDATE dev_moves SET kind='contract' WHERE token=? AND tx=? AND idx=0", t.id, sig.signature)
        else if (depth < config.takeover.followDepth) addDevWallet(t.id, gain!.o, 'received from ' + w, sig.signature, depth + 1, sig.blockTime)
      }
    }
  }
  const slot = await rpc.call<number>('getSlot', [])
  db.run('UPDATE devs SET peak=?, scanned=?, checked_at=?, whole=? WHERE token=?', peak.toString(), slot, now(), whole ? 1 : 0, t.id)
  recount(t, held)
}

/** Fresh enough for a page view. */
export async function devFresh(t: Token, maxAge = 300): Promise<void> {
  if (t.ledger) return
  const d = devOf(t.id)
  if (d && now() - d.checked_at < maxAge) return
  await scanDev(t)
}
export { getToken }
