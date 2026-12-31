// One question, for any chain: what does this wallet hold of this token, now or at an earlier block.
import { chainById, isSolana, SOLANA } from '../config.ts'
import { rpcFor, hex, RpcError } from './rpc.ts'
import type { Token } from '../market/store.ts'

export async function holds(t: Token, wallet: string, block?: number): Promise<bigint> {
  const c = chainById.get(t.chain)!, rpc = rpcFor(c)
  if (isSolana(t.chain)) {
    if (wallet.startsWith('0x')) return 0n
    const r = await rpc.call<any>('getTokenAccountsByOwner', [wallet, { mint: t.address }, { encoding: 'jsonParsed' }])
    return r.value.reduce((a: bigint, x: any) => a + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n)
  }
  if (!wallet.startsWith('0x')) return 0n
  try {
    const r = await rpc.call<string>('eth_call', [{ to: t.address, data: '0x70a08231' + wallet.slice(2).padStart(64, '0') }, block === undefined ? 'latest' : hex(block)])
    return r && r.length >= 66 ? BigInt(r.slice(0, 66)) : 0n
  } catch (e) {
    if (e instanceof RpcError) return 0n
    throw e
  }
}

/** True for an ordinary wallet, false for a contract or a program's account. */
export async function isPerson(chain: number, wallet: string): Promise<boolean> {
  const rpc = rpcFor(chainById.get(chain)!)
  if (chain === SOLANA) {
    const r = await rpc.call<any>('getAccountInfo', [wallet, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }])
    return !r?.value || r.value.owner === '11111111111111111111111111111111'
  }
  const code = await rpc.call<string>('eth_getCode', [wallet, 'latest'])
  return code === '0x' || code.startsWith('0xef0100')
}

export async function supplyOf(t: Token): Promise<bigint> {
  const rpc = rpcFor(chainById.get(t.chain)!)
  if (isSolana(t.chain)) return BigInt((await rpc.call<any>('getTokenSupply', [t.address])).value.amount)
  const r = await rpc.call<string>('eth_call', [{ to: t.address, data: '0x18160ddd' }, 'latest'])
  return BigInt(r.slice(0, 66))
}

/** The last block at or before a moment, by halving. */
export async function blockAt(chain: number, ts: number): Promise<number> {
  const c = chainById.get(chain)!, rpc = rpcFor(c)
  let hi = (await rpc.blockNumber()) - c.lag
  const time = async (b: number) => Number(BigInt((await rpc.call<any>('eth_getBlockByNumber', [hex(b), false])).timestamp))
  const top = await time(hi)
  if (ts >= top) return hi
  let lo = Math.max(1, hi - Math.ceil(((top - ts) * 1000 * 2) / c.blockMs) - 100)
  while ((await time(lo)) > ts) { hi = lo; lo = Math.max(1, lo - (hi - lo + 1000) * 4); if (lo === 1) break }
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if ((await time(mid)) <= ts) lo = mid; else hi = mid }
  return lo
}
