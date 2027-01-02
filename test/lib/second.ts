// A stand-in for the contract of the second key: it keeps the same state, writes the same events, and checks the signatures for real.
import { answers, head, logs, now } from './setup.ts'
import { decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionResult, hashMessage, keccak256, recoverAddress, type Hex } from 'viem'
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js'
import { config } from '../../src/config.ts'
import { abi } from '../../src/key/second.ts'

export type K = ReturnType<typeof slh.keygen>
export const AT = '0x' + '5e'.repeat(20), ZERO = ('0x' + '0'.repeat(64)) as Hex
config.secondKey = { address: AT, fromBlock: head() }
const state = new Map<string, { key: Hex; since: number; lost: number; count: number }>(), done = new Map<string, number>()
const of = (w: string) => state.get(w.toLowerCase()) ?? { key: ZERO, since: 0, lost: 0, count: 0 }
export const hex = (b: Uint8Array) => ('0x' + Buffer.from(b).toString('hex')) as Hex, raw = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'))
const digest = (...x: (string | number)[]) => keccak256(new TextEncoder().encode(x.join('|').toLowerCase()))
const id = (w: string, k: string, p: string, c: string) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }], [w as Hex, k as Hex, p as Hex, c as Hex]))
const words = (f: string, k: string, n: bigint) => `${f} ${k} ${n}`
const no = (errorName: string) => { throw Object.assign(new Error('execution reverted'), { code: 3, data: encodeErrorResult({ abi, errorName } as any) }) }
let n = 0
// A real signature takes seconds. One test makes real ones, the others use a short way the stand-in knows.
export const quick = new Set<string>(), fast = (key: string, d: string) => ('0x' + keccak256(Buffer.from(key.slice(2) + d.slice(2), 'hex')).slice(2).repeat(246).slice(0, 15712)) as Hex
export const quickKey = (): K => { const publicKey = crypto.getRandomValues(new Uint8Array(32)); quick.add(hex(publicKey)); return { publicKey, secretKey: new Uint8Array(0) } as any }
function happened(eventName: string, args: any, data: Hex) { logs.push({ address: AT, blockNumber: '0x' + head().toString(16), logIndex: '0x' + (++n).toString(16), transactionHash: '0x' + n.toString(16).padStart(64, '0'), topics: encodeEventTopics({ abi, eventName, args } as any), data }) }

/** What the contract would do. `go` is false while it is only tried out. */
export async function run(p: any, go: boolean): Promise<string> {
  const { functionName: f, args: a } = decodeFunctionData({ abi, data: p.data }) as any, w = a[0], s = of(w)
  const pq = (key: string, d: string, sig: string) => (quick.has(key) ? sig === fast(key, d) : slh.verify(raw(sig), raw(d), raw(key))) || no('WrongKey')
  const ec = async (text: string, sig: Hex) => (await recoverAddress({ hash: hashMessage(text), signature: sig })).toLowerCase() === w.toLowerCase() || no('WrongWallet')
  if (f === 'add') { if (s.key !== ZERO) no('HasKey'); await ec(words('add', a[1], BigInt(s.count)), a[2]); pq(a[1], digest('add', w, a[1], s.count), a[3]); if (go) { state.set(w.toLowerCase(), { key: a[1], since: now(), lost: 0, count: s.count + 1 }); happened('KeyAdded', { wallet: w }, a[1]) } }
  if (f === 'seal') { if (s.key === ZERO) no('NoKey'); pq(s.key, digest('seal', w, a[1], a[2], s.count), a[3]); if (go) { s.count++; done.set(id(w, s.key, a[1], a[2]), now()); happened('Sealed', { wallet: w, page: a[1] }, encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [a[2], s.key])) } }
  if (f === 'reportLoss') { await ec(words('lost', s.key, BigInt(s.count)), a[1]); if (go) { s.count++; s.lost = now() + 604800; happened('LossReported', { wallet: w }, encodeAbiParameters([{ type: 'uint64' }], [BigInt(s.lost)])) } }
  if (f === 'stopLoss') { pq(s.key, digest('stop', w, s.count), a[1]); if (go) { s.count++; s.lost = 0; happened('LossStopped', { wallet: w }, '0x') } }
  return '0x' + n.toString(16).padStart(64, '0')
}
answers.set(AT, ([p]: any) => {
  const { functionName: f, args: a } = decodeFunctionData({ abi, data: p.data }) as any, back = (result: any) => encodeFunctionResult({ abi, functionName: f, result } as any), text = (k: string) => hex(new TextEncoder().encode(words(k, a[0], a[1])))
  const s = a?.[0]?.length === 42 ? of(a[0]) : null
  if (f === 'keyOf') return back([s!.key, BigInt(s!.since), BigInt(s!.lost), BigInt(s!.count)])
  if (f === 'sealedAt') return back(BigInt(done.get(a[0]) ?? 0))
  if (f === 'sealDigest') return back(digest('seal', a[0], a[1], a[2], s!.count))
  if (f === 'addDigest') return back(digest('add', a[0], a[1], s!.count))
  if (f === 'stopDigest') return back(digest('stop', a[0], s!.count))
  if (f === 'addText') return back(text('add'))
  if (f === 'lossText') return back(text('lost'))
  if (f === 'WAIT') return back(604800n)
  return undefined
})
answers.set('eth_estimateGas', async ([p]: any) => { if (String(p.to).toLowerCase() !== AT) return '0x493e0'; await run(p, false); return '0x55730' })
answers.set('eth_getTransactionReceipt', ([h]: any) => { const l = logs.find(x => x.transactionHash === h && x.address === AT); return l ? { status: '0x1', blockNumber: l.blockNumber, logs: [l] } : null })
export const sign = (k: K, d: string) => (k.secretKey.length ? hex(slh.sign(raw(d), k.secretKey)) : fast(hex(k.publicKey), d))
