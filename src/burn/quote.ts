// Prepares a burn: what it costs, how much $CENSUS would be burned right now, and the exact transaction, tried out before anybody signs.
import { randomBytes } from 'node:crypto'
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, type Abi } from 'viem'
import { burner, burnReady, chainById, config, SOLANA } from '../config.ts'
import { db } from '../db.ts'
import { rpcFor, hex, RpcError } from '../chain/rpc.ts'
import { accept, Refused, sha, stable, walletFor } from '../auth/messages.ts'
import { exact, now, parseUnits } from '../util/num.ts'
import { KIND, toWord, type KindName } from './ids.ts'
import { priceOf, readPrices } from './indexer.ts'
import type { Token } from '../market/store.ts'
import { pageOf } from '../page/pages.ts'
import { readQuestion } from '../page/ask.ts'
import { whyNot } from '../page/calls.ts'
import contract from './burner.json' with { type: 'json' }

const abi = contract.abi as Abi
const ZERO32 = ('0x' + '0'.repeat(64)) as `0x${string}`
export const coinChain = () => chainById.get(config.coin.chain)!

export interface Order { kind: number; chain: bigint; token: `0x${string}`; ref: `0x${string}`; payer: `0x${string}`; refundTo: `0x${string}`; exact: boolean; minOut: bigint; deadline: bigint }
export interface Prepared { to: string; value: string; data: string; chainId: number; okb: string; burned: string; least: string; gas: string; deadline: number; ref: string }

export function kindOf(v: unknown): KindName {
  if (v === 'page' || v === 'question' || v === 'call') return v
  throw new Refused('Unknown kind of burn.')
}

/** OKB that a page still needs, read from the contract itself. */
export async function missing(t: Token): Promise<bigint> {
  const r = await rpcFor(coinChain()).call<`0x${string}`>('eth_call', [{ to: burner().address, data: encodeFunctionData({ abi, functionName: 'missing', args: [BigInt(t.chain), toWord(t.address)] }) }, 'latest'])
  return decodeFunctionResult({ abi, functionName: 'missing', data: r }) as unknown as bigint
}

/**
 * Keeps what somebody wants to do before they pay for it: the question itself, or who is paying from another chain.
 * The id goes into the transaction, so the burn and the words belong together and to this one wallet.
 */
export async function draft(t: Token, d: { kind: KindName; payer: string; payerChain: number; text?: unknown; signature?: string; time?: number }): Promise<string> {
  const payer = walletAny(d.payer), kind = KIND[d.kind]
  const body = d.kind === 'question' ? readQuestion(d.text) : ''
  if (d.kind === 'call') { const no = whyNot(t, payer); if (no) throw new Refused(no, 409) }
  const other = d.payerChain !== config.coin.chain
  let sig: string | null = null
  if (other) {
    // On X Layer the sender is the proof. From another chain somebody else delivers the payment, so the wallet signs first.
    if (!d.signature || !d.time) throw new Refused('Please sign first, so the burn carries your name.')
    await accept({ action: 'pay', chain: t.chain, token: t.address, wallet: payer, time: d.time, data: { kind: d.kind, text: body, from: d.payerChain } }, d.signature)
    sig = d.signature
  }
  if (db.get<{ n: number }>('SELECT count(*) n FROM intents WHERE payer=? AND burn IS NULL AND at>?', payer, now() - 3600)!.n > 60) throw new Refused('Too many unfinished payments from this wallet. Please try again in an hour.', 429)
  const id = '0x' + sha(stable({ kind, chain: t.chain, token: t.address, payer, body, salt: randomBytes(16).toString('hex') }))
  db.run('INSERT INTO intents(id,kind,chain,token,payer,payer_chain,body,sig,at) VALUES(?,?,?,?,?,?,?,?,?)', id, kind, t.chain, t.address, payer, d.payerChain, body, sig, now())
  return id
}
const walletAny = (w: string) => walletFor(w.startsWith('0x') ? 1 : SOLANA, w)

/** Words for what the contract would say no to. */
export function reasonOf(e: unknown): string {
  if (e instanceof RpcError && e.data && e.data.length >= 10) {
    try {
      const r = decodeErrorResult({ abi, data: e.data as `0x${string}` })
      const a = (r.args ?? []) as bigint[]
      switch (r.errorName) {
        case 'AlreadyPaid': return 'This page is already paid in full.'
        case 'WrongAmount': return `The amount does not fit. ${exact(a[0]!, 18, 6)} OKB is needed.`
        case 'RefAlreadyUsed': return 'This was already paid.'
        case 'TooLittle': return 'The price moved too far while you were looking. Please try again.'
        case 'Expired': return 'This offer has run out. Please try again.'
        case 'ChangeRefused': return 'Somebody else paid a part in the meantime. Please try again.'
        case 'SwapFailed': case 'NotSpent': return 'The purchase does not go through right now. Please try again in a moment.'
        default: return 'The burn contract refuses this.'
      }
    } catch { /* an error of the token or the pool */ }
  }
  if (e instanceof RpcError) return 'The purchase does not go through right now. Please try again in a moment.'
  return 'The chain does not answer right now. Please try again in a moment.'
}

async function dry(o: Order, value: bigint, sender: string): Promise<{ burned: bigint; gas: bigint }> {
  const rpc = rpcFor(coinChain()), data = encodeFunctionData({ abi, functionName: 'burn', args: [o] })
  // the wallet gets enough OKB for this one read-only try, so the answer is about the purchase and not about the purse
  const purse = { [sender]: { balance: hex(value + 10n ** 21n) } }
  const tx = { from: sender, to: burner().address, data, value: hex(value) }
  const raw = await rpc.call<`0x${string}`>('eth_call', [tx, 'latest', purse])
  const [, burned] = decodeFunctionResult({ abi, functionName: 'burn', data: raw }) as unknown as [bigint, bigint]
  const gas = await rpc.call<string>('eth_estimateGas', [tx, 'latest', purse]).then(g => BigInt(g), () => 900_000n)
  // The burn that happens to fill the curve needs about twice the gas of the one before it, and nobody knows beforehand which one that is.
  // Gas that is not used is not paid, so there is always enough for it.
  return { burned, gas: gas > 1_000_000n ? (gas * 3n) / 2n : 1_500_000n }
}

export async function prepare(t: Token, d: { kind: KindName; sender: string; ref: string; amount?: string; payer?: string; refundTo?: string; exact?: boolean }): Promise<Prepared> {
  if (!burnReady()) throw new Refused('The coin is not out yet, so nothing can be burned today.', 409)
  await readPrices()
  let value: bigint
  if (d.kind === 'page') {
    const left = await missing(t).catch(() => { throw new Refused('The chain does not answer right now. Please try again in a moment.', 503) })
    if (left === 0n) throw new Refused('This page is already paid in full.', 409)
    const least = parseUnits(config.prices.minPartOkb, 18)
    let want: bigint
    try { want = d.amount ? parseUnits(d.amount, 18) : left } catch { throw new Refused('Please write the amount as a plain number.') }
    value = want < left ? want : left
    if (value < least && value !== left) throw new Refused(`The smallest part is ${config.prices.minPartOkb} OKB.`)
    if (left - value > 0n && left - value < least) value = left // do not leave a crumb nobody could pay alone
  } else {
    const r = await rpcFor(coinChain()).call<`0x${string}`>('eth_call', [{ to: burner().address, data: encodeFunctionData({ abi, functionName: d.kind === 'question' ? 'questionPrice' : 'callPrice' }) }, 'latest'])
    value = BigInt(r)
  }
  const deadline = now() + config.prices.deadlineSeconds
  const o: Order = { kind: KIND[d.kind], chain: BigInt(t.chain), token: toWord(t.address), ref: (d.ref || ZERO32) as `0x${string}`, payer: d.payer ? toWord(d.payer) : ZERO32, refundTo: (d.refundTo ?? '0x0000000000000000000000000000000000000000') as `0x${string}`, exact: !!d.exact, minOut: 0n, deadline: BigInt(deadline) }
  let r: { burned: bigint; gas: bigint }
  try { r = await dry(o, value, d.sender) } catch (e) { throw new Refused(reasonOf(e), 409) }
  o.minOut = (r.burned * BigInt(10_000 - config.prices.slippageBps)) / 10_000n
  return {
    to: burner().address, value: hex(value), data: encodeFunctionData({ abi, functionName: 'burn', args: [o] }), chainId: config.coin.chain,
    okb: exact(value, 18, 6), burned: exact(r.burned, 18, 2), least: exact(o.minOut, 18, 2), gas: hex(r.gas), deadline, ref: d.ref,
  }
}
export { pageOf, priceOf }
