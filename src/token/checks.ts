// The checks on every page. Each one says what was read, not what to think about it.
import { encodeFunctionData, decodeFunctionResult, type Abi } from 'viem'
import { db } from '../db.ts'
import { chainById, isSolana, SOLANA, type ChainConfig } from '../config.ts'
import { rpcFor, hex, num } from '../chain/rpc.ts'
import { erc20, v2pool, v3pool, v4abi, flapPortal } from '../chain/abis.ts'
import { addr, isGone, word, ZERO, DEAD, type Log } from '../chain/logs.ts'
import { poolById, setToken, type Pool, type Token } from '../market/store.ts'
import { quoteInside } from '../market/liquidity.ts'
import { biggest, plumbing } from './ledger.ts'
import { devOf, devWallets } from './dev.ts'
import { decode58, encode58 } from '../util/base58.ts'
import { fetchInfo } from '../source/gecko.ts'
import { jupBiggest } from '../source/jupiter.ts'
import { amount, now, percent, short, units } from '../util/num.ts'
import probe from './probe.json' with { type: 'json' }

export type Mark = 'good' | 'mid' | 'bad' | 'none'
export interface Check { id: string; title: string; mark: Mark; text: string; more?: string }
/** `soon`: something slow is still on its way, so asking again in a moment gives more. */
export interface Checks { /** curve or pool, and which pool: when that changes, everything is looked at again */ seen?: string; at: number; list: Check[]; top: { wallet: string; share: number }[]; soon?: boolean }

const PROXY = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'

interface Leg { ok: boolean; sent: bigint; arrived: bigint; got: bigint; why: string }
export interface Trial { holder: string; sale: Leg; buy: Leg }

function plan(c: ChainConfig, t: Token, p: Pool, amount: bigint) {
  const none = { currency0: ZERO, currency1: ZERO, fee: 0, tickSpacing: 0, hooks: ZERO }
  const base = { token: t.address, quote: p.quote!, amount, key: none }
  if (p.kind === 'v2') return { ...base, kind: 2, pool: p.key }
  if (p.kind === 'v3') return { ...base, kind: 3, pool: p.key }
  if (p.kind === 'v4' && c.v4) return { ...base, kind: 4, pool: c.v4.manager, key: { currency0: p.token0!, currency1: p.token1!, fee: p.dex === 'Xeno' ? 0 : p.fee ?? 0, tickSpacing: p.spacing ?? 0, hooks: p.hooks ?? ZERO } }
  if (p.kind === 'flap' && c.launchpads.flap) return { ...base, kind: 5, pool: c.launchpads.flap.portal }
  return null
}

/** Sells a little from a wallet that really holds the token, then buys it back. A read-only call, nothing is sent. */
export async function trySale(t: Token, p: Pool, holder: string, balance: bigint): Promise<Trial | null> {
  const c = chainById.get(t.chain)!
  const worth = t.price ? BigInt(Math.floor((20 / t.price) * 10 ** Math.min(t.decimals, 12))) * 10n ** BigInt(Math.max(0, t.decimals - 12)) : balance / 1000n
  let size = balance / 10n < worth ? balance / 10n : worth
  if (size === 0n) size = balance
  const x = plan(c, t, p, size)
  if (!x) return null
  const data = encodeFunctionData({ abi: probe.abi as Abi, functionName: 'run', args: [x] })
  const raw = await rpcFor(c).call<`0x${string}`>('eth_call', [{ from: holder, to: holder, data, gas: hex(6_000_000) }, 'latest', { [holder]: { code: probe.code } }])
  const [sale, buy] = decodeFunctionResult({ abi: probe.abi as Abi, functionName: 'run', data: raw }) as any
  return { holder, sale, buy }
}

const taxOf = (x: Leg, buy: boolean) => {
  // buying: the pool gave out `arrived`, the wallet got `got`. Selling: the wallet sent `sent`, the pool received `arrived`.
  const whole = buy ? x.arrived : x.sent, part = buy ? x.got : x.arrived
  if (whole <= 0n || part > whole) return 0
  return Math.max(0, Number(((whole - part) * 100000n) / whole) / 1000)
}

function wallets(t: Token): string[] {
  const devs = new Set(devWallets(t.id)), skip = plumbing(t)
  const got = db.all<{ wallet: string }>('SELECT DISTINCT wallet FROM (SELECT wallet FROM trades WHERE token=? AND buy=1 AND wallet IS NOT NULL ORDER BY block DESC LIMIT 120)', t.id).map(r => r.wallet)
  const big = t.ledger ? biggest(t, 15).map(h => h.wallet) : []
  const others = [...new Set([...got, ...big])].filter(w => !devs.has(w) && !skip.has(w)).slice(0, 40)
  // the developer's own wallet is the last choice: its sales can be let through where others are not
  return [...others, ...devs]
}

async function sellCheck(t: Token, p: Pool): Promise<Check[]> {
  const c = chainById.get(t.chain)!, rpc = rpcFor(c)
  const people = db.get<{ n: number }>('SELECT count(DISTINCT wallet) n FROM trades WHERE token=? AND buy=0 AND ts>?', t.id, now() - 86400)!.n
  const seen = people > 1 ? `${people} different wallets sold in the last trades.` : people === 1 ? 'One wallet has sold in the last trades.' : 'No sale by a wallet has been seen yet.'
  const list = wallets(t)
  const bal = await rpc.read(list.map(w => ({ address: t.address, abi: erc20, functionName: 'balanceOf', args: [w] })))
  const code = await rpc.batch(list.map(w => ({ method: 'eth_getCode', params: [w, 'latest'] })))
  const can = list.map((w, i) => ({ w, b: BigInt(bal[i] ?? 0n), plain: code[i] === '0x' })).filter(x => x.b > 0n && x.plain).slice(0, 3)
  const got: Trial[] = []
  for (const x of can) {
    const r = await trySale(t, p, x.w, x.b).catch(() => null)
    if (r) got.push(r)
    if (got.filter(g => g.sale.ok).length >= 2) break
  }
  const ok = got.filter(g => g.sale.ok)
  let sell: Check, tax: Check
  if (ok.length) sell = { id: 'sell', title: 'Can it be sold', mark: 'good', text: ok.length === got.length ? 'Yes. A test sale went through.' : `Partly. ${ok.length} of ${got.length} test sales went through.`, more: `Tried in a read-only call from ${ok.length === 1 ? 'a wallet that holds it' : 'two wallets that hold it'}. ${seen}` }
  else if (got.length) sell = { id: 'sell', title: 'Can it be sold', mark: people > 2 ? 'mid' : 'bad', text: people > 2 ? 'Our test sale failed, but wallets are selling.' : 'No. The test sale failed.', more: seen }
  else sell = { id: 'sell', title: 'Can it be sold', mark: people > 2 ? 'good' : 'none', text: people > 2 ? `Yes. ${seen}` : 'Not known yet.', more: people > 2 ? undefined : seen }
  if (ok.length && ok.length < got.length) sell.mark = 'mid'
  if (ok.length) {
    let s = Math.min(...ok.map(g => taxOf(g.sale, false))), b = Math.min(...ok.filter(g => g.buy.ok).map(g => taxOf(g.buy, true)))
    if (p.kind === 'flap') { const r = await flapTax(c, t); if (r) { s = r.sell; b = r.buy } }
    const worst = Math.max(s, Number.isFinite(b) ? b : 0)
    tax = { id: 'tax', title: 'Tax', mark: worst > 15 ? 'bad' : worst > 5 ? 'mid' : 'good', text: Number.isFinite(b) ? `${percent(b)} when you buy, ${percent(s)} when you sell.` : `${percent(s)} when you sell. The test purchase did not go through.`, more: poolFee(p) }
  } else tax = { id: 'tax', title: 'Tax', mark: 'none', text: 'Not known yet.', more: 'It is measured with the test sale.' }
  return [sell, tax]
}

async function flapTax(c: ChainConfig, t: Token): Promise<{ buy: number; sell: number } | null> {
  const [s] = await rpcFor(c).read([{ address: c.launchpads.flap!.portal, abi: flapPortal, functionName: 'getTokenV7', args: [t.address] }])
  return s ? { buy: Number(s.taxRate) / 100, sell: Number(s.taxRate) / 100 } : null
}
function poolFee(p: Pool): string | undefined {
  if (p.kind === 'flap') return 'Flap takes its own fee on the curve on top.'
  if (p.dex === 'Xeno') return "Xeno's pool fee comes on top."
  if (p.kind === 'v4' && p.hooks) return 'A hook contract runs with every trade in this pool and can take a fee of its own.'
  if ((p.kind === 'v3' || p.kind === 'v4') && p.fee && p.fee < 1_000_000) return `The pool's own fee is ${percent(p.fee / 10_000)}.`
  return undefined
}

// ---------------------------------------------------------------- liquidity

const LP = 'Liquidity locked'
async function liquidityCheck(t: Token, p: Pool): Promise<Check> {
  const c = chainById.get(t.chain)!, rpc = rpcFor(c)
  const out = (mark: Mark, text: string, more?: string): Check => ({ id: 'liquidity', title: LP, mark, text, more })
  if (p.kind === 'flap') return out('mid', "The money is in Flap's launch contract.", 'There is no pool yet that one person could empty. When the curve is full it moves to a DEX.')
  if (p.dex === 'Xeno') return out('good', "Yes, in Xeno's launch contract.", 'That contract has no function that takes the liquidity out.')
  if (p.kind === 'v2' || p.kind === 'api') {
    const [total, dead, zero, own] = await rpc.read([
      { address: p.key, abi: v2pool, functionName: 'totalSupply' }, { address: p.key, abi: erc20, functionName: 'balanceOf', args: [DEAD] },
      { address: p.key, abi: erc20, functionName: 'balanceOf', args: [ZERO] }, { address: p.key, abi: v2pool, functionName: 'token0' }])
    if (!total || own === null || dead === null) return out('none', 'Not known for this kind of pool.')
    const gone = BigInt(dead) + BigInt(zero ?? 0n), share = Number((gone * 10000n) / BigInt(total)) / 100
    if (share >= 95) return out('good', `${percent(share)} is locked for good.`, 'The shares of the pool were sent to a wallet nobody uses.')
    const rest = await firstShares(c, p)
    const best = rest.length ? await rpc.read(rest.map(w => ({ address: p.key, abi: erc20, functionName: 'balanceOf', args: [w] }))) : []
    const code = rest.length ? await rpc.batch(rest.map(w => ({ method: 'eth_getCode', params: [w, 'latest'] }))) : []
    const own2 = rest.map((w, i) => ({ w, s: Number((BigInt(best[i] ?? 0n) * 10000n) / BigInt(total)) / 100, contract: String(code[i] ?? '0x').length > 2 })).filter(x => x.s >= 1).sort((a, b) => b.s - a.s)
    const top = own2[0]
    const first = share >= 1 ? `${percent(share)} is locked for good. ` : ''
    if (top && !top.contract) return out('bad', `${first || 'No. '}One wallet can take out ${percent(top.s)}.`, `That is ${short(top.w)}.`)
    if (top) return out('mid', `${first}${percent(top.s)} is held by a contract.`, `That is ${short(top.w)}. Whether and when it can be taken out is written there.`)
    return out(share >= 50 ? 'mid' : 'none', first ? first + 'Who holds the rest is not known.' : 'Not known who can take it out.')
  }
  if (p.kind === 'v4' && p.ticks === 1 && p.sqrt) {
    const rows = db.all<{ owner: string; salt: string; lower: number; upper: number; amount: string }>('SELECT owner,salt,lower,upper,amount FROM positions WHERE pool=?', p.id)
    const parts = new Map<string, number>()
    const nft = rows.filter(r => r.owner === c.v4!.positions)
    const owners = nft.length ? await rpc.read(nft.slice(0, 200).map(r => ({ address: c.v4!.positions, abi: v4abi, functionName: 'ownerOf', args: [BigInt(r.salt)] }))) : []
    let sum = 0
    for (const r of rows) {
      const v = quoteInside(p, p.sqrt, [{ tick: r.lower, net: r.amount }, { tick: r.upper, net: '-' + r.amount }])
      const i = nft.indexOf(r), who = i >= 0 ? (owners[i] ? String(owners[i]).toLowerCase() : 'unknown') : r.owner
      parts.set(who, (parts.get(who) ?? 0) + v)
      sum += v
    }
    if (sum > 0) return byOwner(c, parts, sum, out)
  }
  if (p.kind === 'v3') {
    const own = await firstV3(c, p).catch(() => null)
    if (own) return byOwner(c, new Map([[own, 1]]), 1, out, 'The first position in the pool')
  }
  return out('none', 'Not known who can take it out.', p.ticks === 2 ? 'The pool is older than our own count of its positions.' : undefined)
}

async function byOwner(c: ChainConfig, parts: Map<string, number>, sum: number, out: (m: Mark, t: string, more?: string) => Check, name?: string): Promise<Check> {
  const list = [...parts].map(([w, v]) => ({ w, s: (v / sum) * 100 })).sort((a, b) => b.s - a.s)
  const gone = list.filter(x => isGone(x.w)).reduce((a, x) => a + x.s, 0)
  if (gone >= 95) return out('good', name ? `${name} is locked for good.` : `${percent(gone)} is locked for good.`, 'It belongs to a wallet nobody uses.')
  const top = list.find(x => !isGone(x.w) && x.w !== 'unknown')
  if (!top) return out('none', 'Not known who can take it out.')
  const code = await rpcFor(c).call<string>('eth_getCode', [top.w, 'latest'])
  const what = name ?? percent(top.s)
  return code.length > 2 && !code.startsWith('0xef0100')
    ? out('mid', name ? `${name} is held by a contract.` : `${what} is held by a contract.`, `That is ${short(top.w)}. Whether and when it can be taken out is written there.`)
    : out('bad', name ? `No. One wallet holds ${name.toLowerCase()}.` : `No. One wallet can take out ${what}.`, `That is ${short(top.w)}.`)
}

/** Who got the first shares of a V2 pool. */
async function firstShares(c: ChainConfig, p: Pool): Promise<string[]> {
  const made = p.created_block
  if (!made) return []
  const logs = await rpcFor(c).call<Log[]>('eth_getLogs', [{ address: p.key, fromBlock: hex(made), toBlock: hex(made + Math.min(49, c.span - 1)), topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'] }]).catch(() => [])
  return [...new Set(logs.filter(l => l.topics.length === 3).map(l => addr(l.topics[2]!)))].filter(w => !isGone(w) && w !== p.key).slice(0, 10)
}
const V3_MINT = '0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde'
const NFT_UP = '0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f'
async function firstV3(c: ChainConfig, p: Pool): Promise<string | null> {
  if (!p.created_block) return null
  const rpc = rpcFor(c)
  const logs = await rpc.call<Log[]>('eth_getLogs', [{ address: p.key, fromBlock: hex(p.created_block), toBlock: hex(p.created_block + Math.min(49, c.span - 1)), topics: [V3_MINT] }])
  const first = logs[0]
  if (!first) return null
  const owner = addr(first.topics[1]!)
  const r = await rpc.call<any>('eth_getTransactionReceipt', [first.transactionHash])
  const up = r.logs.find((l: Log) => l.address.toLowerCase() === owner && l.topics[0] === NFT_UP)
  if (!up) return owner
  const [o] = await rpc.read([{ address: owner, abi: v4abi, functionName: 'ownerOf', args: [BigInt(up.topics[1])] }])
  return o ? String(o).toLowerCase() : DEAD
}

// ---------------------------------------------------------------- developer and holders

export function devCheck(t: Token): Check {
  const d = devOf(t.id), title = 'The developer'
  if (!d || !d.creator) return { id: 'dev', title, mark: 'none', text: 'The wallet that made it is not known yet.' }
  const supply = BigInt(t.supply), pct = (v: string) => (supply > 0n ? Number((BigInt(v) * 1000000n) / supply) / 10000 : 0)
  const held = pct(d.held), sold = pct(d.sold), peak = pct(d.peak)
  const n = devWallets(t.id).length, more = [`Wallet ${short(d.creator)}, from ${d.found}.`]
  if (n > 1) more.push(`${n - 1} more ${n === 2 ? 'wallet' : 'wallets'} got tokens from it and ${n === 2 ? 'is' : 'are'} counted with it.`)
  if (BigInt(d.burned) > 0n) more.push(`Burned ${percent(pct(d.burned))}.`)
  if (BigInt(d.locked) > 0n) more.push(`Put ${percent(pct(d.locked))} into contracts.`)
  if (d.state === 'never' || (d.state === 'unknown' && t.ledger)) return { id: 'dev', title, mark: 'mid', text: !d.whole ? (peak > 0 ? `Holds ${percent(held)}. More than ${percent(peak)} was not seen in its wallet.` : 'Holds none of it. None was seen in its wallet before.') : peak > 0 ? `Never held more than ${percent(peak)}.` : 'Never held any of it.', more: more.join(' ') }
  if (d.state === 'sold') return { id: 'dev', title, mark: 'bad', text: `Has sold everything. It held ${percent(peak)} at most.`, more: more.join(' ') }
  if (d.state === 'left') return { id: 'dev', title, mark: 'mid', text: BigInt(d.burned) * 10n > BigInt(d.peak) * 8n ? `Burned what it held, ${percent(peak)}.` : BigInt(d.locked) * 10n > BigInt(d.peak) * 8n ? `Put what it held, ${percent(peak)}, into a contract.` : `Holds nothing now, but did not sell most of it. It held ${percent(peak)} at most.`, more: more.join(' ') }
  if (d.state === 'unknown') return { id: 'dev', title, mark: 'none', text: 'What it holds is not counted yet.', more: more.join(' ') }
  return { id: 'dev', title, mark: held > 20 ? 'bad' : held > 5 ? 'mid' : 'good', text: `Holds ${percent(held)}. ${sold > 0 ? `Has sold ${percent(sold)} so far.` : 'Has not sold.'}`, more: more.join(' ') }
}

async function holderCheck(t: Token): Promise<{ check: Check; top: { wallet: string; share: number }[]; soon?: boolean }> {
  const title = 'Biggest holders'
  const supply = BigInt(t.supply) - BigInt(t.gone)
  if (t.ledger && supply > 0n) {
    let list = biggest(t, 10)
    const now_ = await rpcFor(chainById.get(t.chain)!).read(list.map(h => ({ address: t.address, abi: erc20, functionName: 'balanceOf', args: [h.wallet] })))
    // The count comes from transfer records. A token whose own balances say something else is not counted any more.
    const off = list.filter((h, i) => now_[i] !== null && (BigInt(now_[i]) > h.amount * 3n || BigInt(now_[i]) * 3n < h.amount)).length
    if (list.length >= 3 && off > list.length / 2) { setToken(t, { ledger: 0, holders: null, top10: null }); return { check: { id: 'holders', title, mark: 'bad', text: 'Its transfer records do not match its balances.', more: 'The token says one thing in its records and another in its balances, so its holders cannot be counted.' }, top: [] } }
    const top = list.map(h => ({ wallet: h.wallet, share: Number((h.amount * 1000000n) / supply) / 10000 }))
    const sum = top.reduce((a, h) => a + h.share, 0)
    setToken(t, { top10: sum })
    return { check: mark10(title, sum, top.length), top }
  }
  const i = await Promise.race([fetchInfo(t).catch(() => null), new Promise<'soon'>(r => setTimeout(r, 3500, 'soon'))])
  if (i === 'soon') return { check: { id: 'holders', title, mark: 'none', text: 'Being counted.' }, top: [], soon: true }
  if (i?.top10 !== null && i?.top10 !== undefined) return { check: { ...mark10(title, i.top10, 10), more: 'Counted by GeckoTerminal, pools can be among them.' }, top: [] }
  return { check: { id: 'holders', title, mark: 'none', text: 'Not counted for this token.' }, top: [] }
}
function mark10(title: string, sum: number, n: number): Check {
  if (!n) return { id: 'holders', title, mark: 'none', text: 'Nobody holds it outside the pool.' }
  return { id: 'holders', title, mark: sum > 60 ? 'bad' : sum > 30 ? 'mid' : 'good', text: n === 1 ? `One wallet holds ${percent(sum)}, the rest is in the pool.` : `${n < 10 ? `The ${n} wallets that hold it have` : 'The ten biggest hold'} ${percent(sum)}.` }
}

async function contractCheck(t: Token): Promise<Check> {
  const c = chainById.get(t.chain)!, rpc = rpcFor(c), title = 'The contract'
  const [code, slot] = await rpc.batch([{ method: 'eth_getCode', params: [t.address, 'latest'] }, { method: 'eth_getStorageAt', params: [t.address, PROXY, 'latest'] }])
  const [owner] = await rpc.read([{ address: t.address, abi: erc20, functionName: 'owner' }])
  const free = owner === null || isGone(String(owner).toLowerCase())
  if (typeof slot === 'string' && slot.length > 2 && BigInt(slot) !== 0n) return { id: 'contract', title, mark: 'bad', text: 'Its code can be replaced.', more: 'It is a proxy: somebody can put other code behind it.' }
  if (t.pad === 'flap' || t.pad === 'xeno') return { id: 'contract', title, mark: 'good', text: `The standard token of ${t.pad === 'flap' ? 'Flap' : 'Xeno'}.`, more: 'Made by the launch contract, not written by the developer.' }
  const mint = typeof code === 'string' && /63(40c10f19|a0712d68|4e6ec247)/.test(code)
  if (mint && !free) return { id: 'contract', title, mark: 'mid', text: 'More tokens can be made.', more: `It has a mint function and an owner, ${short(String(owner))}.` }
  return { id: 'contract', title, mark: free ? 'good' : 'mid', text: owner === null ? 'No owner is written in it.' : free ? 'Nobody owns it.' : 'It has an owner.', more: free ? undefined : `${short(String(owner))} may be able to change some of its settings.` }
}

// ---------------------------------------------------------------- Solana

const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
async function solana(t: Token): Promise<Checks> {
  const c = chainById.get(SOLANA)!, rpc = rpcFor(c), list: Check[] = []
  let soon: boolean | undefined
  const pooled = solanaPool(t).catch((): Check => ({ id: 'liquidity', title: LP, mark: 'none', text: 'Not known for this kind of pool.' }))
  const r = await rpc.call<any>('getAccountInfo', [t.address, { encoding: 'jsonParsed' }], 5000, 2)
  const info = r?.value?.data?.parsed?.info
  if (info?.supply) setToken(t, { supply: String(info.supply), decimals: Number(info.decimals ?? t.decimals) })
  const ext: any[] = info?.extensions ?? [], has = (n: string) => ext.find(e => e.extension === n)?.state
  const people = db.get<{ n: number }>('SELECT count(DISTINCT wallet) n FROM trades WHERE token=? AND buy=0', t.id)!.n
  const freeze = !!info?.freezeAuthority, delegate = has('permanentDelegate')?.delegate, stuck = !!has('nonTransferable'), hook = has('transferHook')?.programId, frozen = has('defaultAccountState')?.accountState === 'frozen'
  if (!info) list.push({ id: 'sell', title: 'Can it be sold', mark: 'none', text: 'Not known yet.' })
  else if (stuck || frozen) list.push({ id: 'sell', title: 'Can it be sold', mark: 'bad', text: stuck ? 'No. The token cannot be moved.' : 'Not by default. New wallets start frozen.' })
  else if (freeze || delegate || hook) list.push({ id: 'sell', title: 'Can it be sold', mark: 'bad', text: freeze ? 'Only as long as nobody freezes your wallet.' : delegate ? 'Somebody can take it out of any wallet.' : 'Another program decides about every transfer.', more: 'That right is written into the token.' })
  else list.push({ id: 'sell', title: 'Can it be sold', mark: 'good', text: people > 1 ? `Yes. ${people} wallets sold in the last trades.` : 'Yes. Nothing in the token stops a sale.', more: 'The token has no right to freeze wallets or take tokens out of them.' })
  const fee = has('transferFeeConfig')?.newerTransferFee?.transferFeeBasisPoints
  if (info) list.push({ id: 'tax', title: 'Tax', mark: fee > 1500 ? 'bad' : fee > 500 ? 'mid' : 'good', text: fee ? `${percent(fee / 100)} on every transfer.` : '0% when you buy, 0% when you sell.', more: t.pad === 'pump' ? "Pump.fun's own trading fee comes on top." : "The pool's own fee comes on top." })
  list.push(await pooled)
  list.push(devCheck(t))
  const top = await solanaTop(t).catch(() => null)
  if (top) { setToken(t, { top10: top.sum }); list.push(mark10('Biggest holders', top.sum, top.list.length)) }
  else { const h = await holderCheck(t); list.push(h.check); soon = h.soon }
  if (info) list.push({ id: 'contract', title: 'The contract', mark: info.mintAuthority ? 'mid' : 'good', text: info.mintAuthority ? 'More tokens can be made.' : 'No more tokens can be made.', more: info.mintAuthority ? `By ${short(info.mintAuthority)}.` : r.value.owner === T22 ? 'A Token-2022 token.' : undefined })
  return { at: now(), list, top: top?.list ?? [], ...(soon ? { soon } : {}) }
}

let topRest = 0
async function solanaTop(t: Token): Promise<{ sum: number; list: { wallet: string; share: number }[] } | null> {
  const rpc = rpcFor(chainById.get(SOLANA)!), supply = BigInt(t.supply)
  if (supply <= 0n) return null
  const one = 10 ** t.decimals
  let acc: { amount: string }[], owners: (string | null)[]
  const big = (await jupBiggest(t.address).catch(() => [])).slice(0, 40)
  if (big.length) { acc = big.map(h => ({ amount: BigInt(Math.round(h.amount * one)).toString() })); owners = big.map(h => h.address) }
  else {
    // Many free nodes refuse this one question. Then the public count is used, and the node is left alone for a while.
    if (Date.now() < topRest) return null
    const r = await rpc.call<any>('getTokenLargestAccounts', [t.address], 5000, 1).catch(() => null)
    if (!r) { topRest = Date.now() + 300_000; return null }
    acc = r.value
    const o = await rpc.call<any>('getMultipleAccounts', [r.value.map((a: any) => a.address), { encoding: 'jsonParsed' }], 5000, 2)
    owners = o.value.map((v: any) => v?.data?.parsed?.info?.owner ?? null)
  }
  const uniq = [...new Set(owners.filter((x): x is string => !!x))]
  const who = uniq.length ? await rpc.call<any>('getMultipleAccounts', [uniq, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }], 5000, 2) : { value: [] }
  // pools and curves are accounts of a program, people's wallets belong to the system program or do not exist yet
  const person = new Map(uniq.map((u, i) => [u, !who.value[i] || who.value[i].owner === '11111111111111111111111111111111']))
  const pools = new Set(db.all<{ key: string }>('SELECT key FROM pools WHERE token=?', t.id).map(p => p.key))
  const by = new Map<string, bigint>()
  acc.forEach((a, i) => { const w = owners[i]; if (w && person.get(w) && !pools.has(w)) by.set(w, (by.get(w) ?? 0n) + BigInt(a.amount)) })
  const list = [...by].filter(x => x[1] > 0n).sort((a, b) => (b[1] > a[1] ? 1 : -1)).slice(0, 10).map(([wallet, v]) => ({ wallet, share: Number((v * 1000000n) / supply) / 10000 }))
  return { sum: list.reduce((a, x) => a + x.share, 0), list }
}

async function solanaPool(t: Token): Promise<Check> {
  const p = t.pool ? poolById(t.pool) : undefined
  if (t.pad_state === 'curve') return { id: 'liquidity', title: LP, mark: 'mid', text: "The money is in Pump.fun's curve.", more: 'There is no pool yet that one person could empty. When the curve is full it moves to a DEX.' }
  if (p && /pumpswap/i.test(p.dex)) {
    const rpc = rpcFor(chainById.get(SOLANA)!)
    const r = await rpc.call<any>('getAccountInfo', [p.key, { encoding: 'base64' }], 5000, 2)
    const b = Buffer.from(r?.value?.data?.[0] ?? '', 'base64')
    if (b.length >= 211) {
      const lp = encode58(b.subarray(107, 139)), minted = b.readBigUInt64LE(203)
      const s = await rpc.call<any>('getTokenSupply', [lp], 5000, 2)
      const out = BigInt(s.value.amount), share = minted > 0n ? Number(((minted - (out < minted ? out : minted)) * 10000n) / minted) / 100 : 0
      return { id: 'liquidity', title: LP, mark: share >= 95 ? 'good' : share >= 50 ? 'mid' : 'bad', text: share >= 1 ? `${percent(share)} is locked for good.` : 'No. It can be taken out.', more: share >= 1 ? 'The shares of the pool were burned.' : undefined }
    }
  }
  return { id: 'liquidity', title: LP, mark: 'none', text: 'Not known for this kind of pool.' }
}
export const isPlainKey = (s: string) => decode58(s)?.length === 32

// ---------------------------------------------------------------- together

const running = new Map<number, Promise<Checks>>()
export function saved(t: Token): Checks | null {
  const r = db.get<{ data: string }>('SELECT data FROM checks WHERE token=?', t.id)
  if (!r) return null
  const c = JSON.parse(r.data) as Checks
  const i = c.list.findIndex(x => x.id === 'dev')
  if (i >= 0) c.list[i] = devCheck(t)
  return c
}
const seenAs = (t: Token) => `${t.pad_state ?? ''}:${t.pool ?? ''}`
/** Fresh ones, at most every five minutes for one token, and once at a time. */
export function checksFor(t: Token, maxAge = 300): Promise<Checks> {
  const have = saved(t)
  if (have && have.seen === seenAs(t) && now() - have.at < (have.soon ? 6 : maxAge)) return Promise.resolve(have)
  let r = running.get(t.id)
  if (!r) {
    const seen = seenAs(t)
    r = make(t).then(c => { c.seen = seen; db.run('INSERT INTO checks VALUES(?,?,?) ON CONFLICT(token) DO UPDATE SET at=excluded.at, data=excluded.data', t.id, c.at, JSON.stringify(c)); return c }).finally(() => running.delete(t.id))
    running.set(t.id, r)
  }
  return r
}
async function make(t: Token): Promise<Checks> {
  if (isSolana(t.chain)) return solana(t)
  const p = t.pool ? poolById(t.pool) : undefined
  const none = (id: string, title: string): Check => ({ id, title, mark: 'none', text: 'Not known yet.' })
  const blank = [none('sell', 'Can it be sold'), none('tax', 'Tax')]
  const [sale, liquidity, h, contract] = await Promise.all([
    p ? shaped(t, p).then(x => sellCheck(t, x)).catch(() => blank) : blank,
    p ? liquidityCheck(t, p).catch(() => none('liquidity', LP)) : none('liquidity', LP),
    holderCheck(t).catch((): Awaited<ReturnType<typeof holderCheck>> => ({ check: none('holders', 'Biggest holders'), top: [] })),
    contractCheck(t).catch(() => none('contract', 'The contract')),
  ])
  // a test sale needs a wallet that holds the token, and those come with the last trades
  const waiting = t.source === 'api' && sale[0]!.mark === 'none' && !db.get('SELECT 1 FROM trades WHERE token=? LIMIT 1', t.id)
  return { at: now(), list: [...sale, liquidity, devCheck(t), h.check, contract], top: h.top, ...(h.soon || waiting ? { soon: true } : {}) }
}
/** Pools from the public lists carry no kind. The contract itself says what it is. */
async function shaped(t: Token, p: Pool): Promise<Pool> {
  if (p.kind !== 'api' || p.key.length !== 42) return p
  const rpc = rpcFor(chainById.get(t.chain)!)
  const [t0, r, s, t1] = await rpc.read([{ address: p.key, abi: v2pool, functionName: 'token0' }, { address: p.key, abi: v2pool, functionName: 'getReserves' }, { address: p.key, abi: v3pool, functionName: 'tickSpacing' }, { address: p.key, abi: v2pool, functionName: 'token1' }])
  if (!t0 || !t1) return p
  const a = String(t0).toLowerCase(), b = String(t1).toLowerCase()
  return { ...p, kind: r ? 'v2' : s !== null ? 'v3' : 'api', token0: a, token1: b, base0: a === t.address ? 1 : 0, quote: a === t.address ? b : a }
}
export const heldText = (raw: string, t: Token) => amount(units(BigInt(raw), t.decimals))
export { num, word }
