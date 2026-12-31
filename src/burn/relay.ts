// Paying from another chain. Relay (relay.link) takes the coin there and carries out our contract call on X Layer.
// The burn is exact: if a part of the page was paid by somebody else in the meantime, nothing is burned and Relay sends the money back.
import { createHash } from 'node:crypto'
import { chainById, config, SOLANA } from '../config.ts'
import { Refused } from '../auth/messages.ts'
import { decode58, encode58 } from '../util/base58.ts'
import { rpcFor } from '../chain/rpc.ts'
import { exact } from '../util/num.ts'
import type { Prepared } from './quote.ts'

const NATIVE = '0x0000000000000000000000000000000000000000'
export interface FromElsewhere { chainId: number; tx?: { to: string; data: string; value: string; chainId: number }; solana?: string; pays: string; symbol: string; usd: string | null; seconds: number | null; request: string | null }

export const payChains = () => config.chains.filter(c => c.id !== config.coin.chain).map(c => c.id)

export async function fromChain(p: Prepared, from: number, wallet: string): Promise<FromElsewhere> {
  const c = chainById.get(from)
  if (!c || from === config.coin.chain) throw new Refused('Paying from that chain is not possible.')
  const evm = wallet.startsWith('0x')
  if ((from === SOLANA) === evm) throw new Refused('That wallet does not belong to that chain.')
  const key = process.env.RELAY_KEY
  const body = {
    user: wallet, recipient: evm ? wallet : p.to, originChainId: from, destinationChainId: config.coin.chain,
    originCurrency: from === SOLANA ? '11111111111111111111111111111111' : NATIVE, destinationCurrency: NATIVE, amount: BigInt(p.value).toString(), tradeType: 'EXACT_OUTPUT',
    refundTo: wallet, txs: [{ to: p.to, value: BigInt(p.value).toString(), data: p.data }],
  }
  const r = await fetch(`${config.relay.url}/quote/v2`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (!r) throw new Refused('Relay does not answer right now. You can pay with OKB on X Layer.', 503)
  if (r.status === 429) throw new Refused('Relay is busy right now. Please try again in a minute, or pay with OKB on X Layer.', 503)
  const j: any = await r.json().catch(() => null)
  if (!r.ok) throw new Refused('Relay cannot carry this payment right now. You can pay with OKB on X Layer.', 503)
  const steps: any[] = j.steps ?? []
  // one step only: a payment that first needs a permission, or several signatures, is not what we promised
  const items = steps.flatMap(s => s.items ?? [])
  if (steps.length !== 1 || items.length !== 1 || steps[0].kind !== 'transaction') throw new Refused('Relay asks for more than one step for this payment. Please pay with OKB on X Layer.', 503)
  const d = items[0].data, pays = j.details?.currencyIn
  const out: FromElsewhere = { chainId: from, pays: exact(BigInt(pays?.amount ?? 0), pays?.currency?.decimals ?? 18, 6), symbol: pays?.currency?.symbol ?? c.native, usd: pays?.amountUsd ?? null, seconds: j.details?.timeEstimate ?? null, request: steps[0].requestId ?? null }
  if (from === SOLANA) out.solana = (await compile(d, wallet)).toString('base64')
  else {
    if (Number(d.chainId) !== from) throw new Refused('Relay answered for another chain.', 503)
    out.tx = { to: d.to, data: d.data, value: '0x' + BigInt(d.value ?? 0).toString(16), chainId: from }
  }
  return out
}

// ---------------------------------------------------------------- a Solana transaction from instructions

interface Ix { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }
const compact = (n: number) => { const o: number[] = []; do { let b = n & 127; n >>= 7; if (n) b |= 128; o.push(b) } while (n); return Buffer.from(o) }

/** Version 0 message with one empty signature, ready for the wallet to sign. */
export function message(instructions: Ix[], payer: string, blockhash: string, tables: { key: string; addresses: string[] }[] = []): Buffer {
  const meta = new Map<string, { s: boolean; w: boolean; p: boolean }>([[payer, { s: true, w: true, p: false }]])
  for (const ix of instructions) {
    for (const k of ix.keys) { const m = meta.get(k.pubkey) ?? { s: false, w: false, p: false }; m.s ||= k.isSigner; m.w ||= k.isWritable; meta.set(k.pubkey, m) }
    const m = meta.get(ix.programId) ?? { s: false, w: false, p: false }; m.p = true; meta.set(ix.programId, m)
  }
  const used = tables.map(t => ({ key: t.key, w: [] as number[], r: [] as number[] })), looked: { k: string; w: boolean }[] = []
  for (const [k, m] of meta) {
    if (m.s || m.p) continue
    const t = tables.findIndex(x => x.addresses.includes(k))
    if (t < 0) continue
    used[t]![m.w ? 'w' : 'r'].push(tables[t]!.addresses.indexOf(k))
    meta.delete(k)
    looked.push({ k, w: m.w })
  }
  const list = [...meta], rank = (m: { s: boolean; w: boolean }) => (m.s ? 0 : 2) + (m.w ? 0 : 1)
  list.sort((a, b) => (a[0] === payer ? -1 : b[0] === payer ? 1 : rank(a[1]) - rank(b[1])))
  const signers = list.filter(x => x[1].s)
  const order = list.map(x => x[0])
  // looked up accounts come after the written out ones: first all writable, table by table, then the others
  for (const kind of ['w', 'r'] as const) used.forEach((u, i) => { for (const n of u[kind]) order.push(tables[i]!.addresses[n]!) })
  const at = (k: string) => { const i = order.indexOf(k); if (i < 0) throw new Error('missing account'); return i }
  const parts: Buffer[] = [Buffer.from([0x80, signers.length, signers.filter(x => !x[1].w).length, list.filter(x => !x[1].s && !x[1].w).length]), compact(list.length), ...list.map(x => decode58(x[0])!), decode58(blockhash)!, compact(instructions.length)]
  for (const ix of instructions) { const d = Buffer.from(ix.data, 'hex'); parts.push(Buffer.from([at(ix.programId)]), compact(ix.keys.length), Buffer.from(ix.keys.map(k => at(k.pubkey))), compact(d.length), d) }
  const live = used.filter(u => u.w.length + u.r.length)
  parts.push(compact(live.length))
  for (const u of live) parts.push(decode58(u.key)!, compact(u.w.length), Buffer.from(u.w), compact(u.r.length), Buffer.from(u.r))
  if (signers.length !== 1) throw new Error('more than one signer')
  return Buffer.concat(parts)
}

async function compile(d: any, wallet: string): Promise<Buffer> {
  const rpc = rpcFor(chainById.get(SOLANA)!)
  const keys: string[] = d.addressLookupTableAddresses ?? []
  const [b, ...acc] = await Promise.all([rpc.call<any>('getLatestBlockhash', [{ commitment: 'confirmed' }]), ...keys.map(k => rpc.call<any>('getAccountInfo', [k, { encoding: 'base64' }]))])
  const tables = keys.map((key, i) => { const raw = Buffer.from(acc[i]?.value?.data?.[0] ?? '', 'base64'), addresses: string[] = []; for (let o = 56; o + 32 <= raw.length; o += 32) addresses.push(encode58(raw.subarray(o, o + 32))); return { key, addresses } })
  const m = message(d.instructions, wallet, b.value.blockhash, tables)
  return Buffer.concat([Buffer.from([1]), Buffer.alloc(64), m])
}
export const fingerprint = (b: Buffer) => createHash('sha256').update(b).digest('hex')
