// Every test file gets a database in memory, a config with a coin that exists, and a chain made of a few maps instead of real nodes.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, multicall3Abi, type Abi } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

export const COIN = '0x' + 'c0'.repeat(20)
export const BURNER = '0x' + 'b0'.repeat(20)
export const BURNER2 = '0x' + 'b1'.repeat(20)

const dir = mkdtempSync(join(tmpdir(), 'ct-'))
const c = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'config', 'census.json'), 'utf8'))
c.coin.address = COIN
c.coin.burners = [{ address: BURNER, fromBlock: 1 }]
if (!process.env.TEST_NO_COIN) c.site.origin = 'https://census.test'
else { c.coin.address = ''; c.coin.burners = [] }
c.limits.sharePageMs = 0 // tests change things behind the back of the site; the one about sharing turns it on
for (const x of c.chains) { x.rpc = [{ url: `http://node.test/${x.slug}`, rps: 100000, batch: 100, logs: true, old: true }]; x.ws = [] }
writeFileSync(join(dir, 'config.json'), JSON.stringify(c))
process.env.CENSUS_CONFIG = join(dir, 'config.json')
process.env.CENSUS_DB = ':memory:'
process.env.DATA_DIR = dir
process.env.TRUST_PROXY = '1'

// ---------------------------------------------------------------- the clock
const real = Date.now.bind(Date)
let shift = 0
Date.now = () => real() + shift
export const travel = (seconds: number) => { shift += seconds * 1000 }
export const now = () => Math.floor(Date.now() / 1000)
const START = now()

// ---------------------------------------------------------------- the chain: one block a second, height 1,000,000 at the start
export const HEIGHT = 1_000_000
export const head = () => HEIGHT + (now() - START)
export const timeOf = (block: number) => START + (block - HEIGHT)
interface Step { block: number; amount: bigint }
const purse = new Map<string, Step[]>()
export const supplies = new Map<string, bigint>()
export const contracts = new Set<string>([COIN, BURNER, BURNER2])
export const logs: any[] = []
export const answers = new Map<string, (p: any[]) => unknown>()
export const asked: string[] = []
export let nodesDown = false
export const setDown = (v: boolean) => { nodesDown = v }

export function give(token: string, wallet: string, amount: bigint, block = head()) {
  const k = (token + wallet).toLowerCase(), l = purse.get(k) ?? []
  l.push({ block, amount })
  l.sort((a, b) => a.block - b.block)
  purse.set(k, l)
}
const balance = (token: string, wallet: string, block: number) => { let v = 0n; for (const s of purse.get((token + wallet).toLowerCase()) ?? []) if (s.block <= block) v = s.amount; return v }
const h = (n: number | bigint) => '0x' + n.toString(16)
const w32 = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')

function call(p: any, block: number): string {
  const to = String(p.to).toLowerCase(), data = String(p.data)
  const own = answers.get(to + ':' + data.slice(0, 10)) ?? answers.get(to)
  if (own) { const r = own([p, block]); if (typeof r === 'string') return r }
  if (data.startsWith('0x82ad56cb')) {
    const { args } = decodeFunctionData({ abi: multicall3Abi, data: data as any }) as any
    return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: args[0].map((x: any) => { try { return { success: true, returnData: call({ to: x.target, data: x.callData }, block) as any } } catch { return { success: false, returnData: '0x' } } }) } as any)
  }
  if (to === c.secondKey?.address?.toLowerCase()) return '0x' + '0'.repeat(256) // nobody has a second key
  if (data.startsWith('0x70a08231')) return w32(balance(to, '0x' + data.slice(34, 74), block))
  if (data.startsWith('0x18160ddd')) return w32(supplies.get(to) ?? 0n)
  if (data.startsWith('0x313ce567')) return w32(18n)
  if (data.startsWith('0x06fdde03') || data.startsWith('0x95d89b41')) return encodeAbiParameters([{ type: 'string' }], ['Met'])
  throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' })
}
function answer(m: string, p: any[]): unknown {
  asked.push(m)
  const own = answers.get(m)
  if (own) return own(p)
  const at = (b: any) => (typeof b === 'string' && b.startsWith('0x') ? Number(BigInt(b)) : head())
  switch (m) {
    case 'eth_blockNumber': return h(head())
    case 'eth_getBlockByNumber': { const b = at(p[0]); return { number: h(b), timestamp: h(timeOf(b)) } }
    case 'eth_getCode': return contracts.has(String(p[0]).toLowerCase()) ? '0x6001' : '0x'
    case 'eth_call': return call(p[0], at(p[1]))
    case 'eth_estimateGas': return h(300000)
    case 'eth_getLogs': { const f = p[0], a = at(f.fromBlock), b = at(f.toBlock); return logs.filter(l => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b && (!f.address || l.address === f.address)) }
  }
  throw Object.assign(new Error('method not found'), { code: -32601 })
}
export const web = new Map<string, (url: string, init: any) => Response | Promise<Response>>()
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url)
  for (const [k, f] of web) if (u.startsWith(k)) return f(u, init)
  if (!u.startsWith('http://node.test/')) return new Response('no', { status: 404 })
  if (nodesDown) throw new Error('fetch failed')
  const body = JSON.parse(init.body), one = async (b: any) => { try { return { jsonrpc: '2.0', id: b.id, result: await answer(b.method, b.params) } } catch (e: any) { return { jsonrpc: '2.0', id: b.id, error: { code: e.code ?? -32000, message: e.message, data: e.data } } } }
  return Response.json(Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body))
}) as typeof fetch

// ---------------------------------------------------------------- people
export const person = () => { const a = privateKeyToAccount(generatePrivateKey()); return { address: a.address.toLowerCase(), sign: (message: string) => a.signMessage({ message }) } }
export type Person = ReturnType<typeof person>

let made = 0
export const SUPPLY = 1_000_000n * 10n ** 18n
/** A token we count ourselves, with a creator who holds `share` basis points of it. */
export async function makeToken(x: { chain?: number; share?: number; dev?: Person; ledger?: number; created?: number } = {}) {
  const { addToken, setToken } = await import('../../src/market/store.ts')
  const { setCreator } = await import('../../src/token/dev.ts')
  const { db } = await import('../../src/db.ts')
  const address = '0x' + (0xa0000000 + ++made).toString(16).padStart(40, '0'), dev = x.dev ?? person(), chain = x.chain ?? 196
  const t = addToken({ chain, address, name: 'Token ' + made, symbol: 'T' + made, decimals: 18, supply: SUPPLY.toString(), created_at: x.created ?? now() - 30 * 86400, ledger: x.ledger ?? 1 })
  supplies.set(address, SUPPLY)
  contracts.add(address)
  const held = (SUPPLY * BigInt(x.share ?? 500)) / 10000n
  if (held > 0n) { give(address, dev.address, held, 1); db.run('INSERT INTO balances VALUES(?,?,?)', t.id, dev.address, held.toString()) }
  setToken(t, { price: 0.01, price_at: now(), liquidity: 50_000, holders: 500, last_trade: now() })
  setCreator(t, dev.address, 'made it', '0x' + '1'.repeat(64), now() - 30 * 86400)
  return { t, dev }
}

/** Signs what the site would show and hands it in, the way the page does. */
export async function signed(p: Person, action: string, t: { chain: number; address: string }, data: any, time = now()) {
  const { messageFor, accept } = await import('../../src/auth/messages.ts')
  const a = { action, chain: t.chain, token: t.address, wallet: p.address, time, data } as any
  const message = messageFor(a), sig = await p.sign(message)
  await accept(a, sig)
  return { a, sig, message }
}

const { default: burner } = await import('../../src/burn/burner.json', { with: { type: 'json' } })
let burned = 0
/** The log of a burn, exactly as the contract writes it. */
export function burnLog(x: { kind: number; chain: number; token: string; sender: string; payer?: string; ref?: string; okb: bigint; burned?: bigint; contract?: string; id?: number; block?: number }) {
  const pad = (a: string) => ('0x' + a.replace('0x', '').padStart(64, '0')) as `0x${string}`
  const id = x.id ?? ++burned, block = x.block ?? head()
  const topics = encodeEventTopics({ abi: burner.abi as Abi, eventName: 'Burned', args: { id: BigInt(id), page: pad('1'), sender: x.sender as any } as any }) as string[]
  const data = encodeAbiParameters([{ type: 'uint8' }, { type: 'uint64' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }], [x.kind, BigInt(x.chain), pad(x.token), pad(x.ref ?? '0'), pad(x.payer ?? x.sender), x.okb, x.burned ?? x.okb * 1000n])
  const l = { address: x.contract ?? BURNER, topics, data, blockNumber: h(block), blockTimestamp: h(timeOf(block)), logIndex: h(id), transactionHash: '0x' + id.toString(16).padStart(64, 'e'), removed: false }
  return l
}
export const OKB = 10n ** 18n
