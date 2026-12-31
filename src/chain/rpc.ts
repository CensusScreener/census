// A small JSON-RPC client over several public nodes. Each node can fail alone:
// it is left alone for a while and the next one is asked.
import type { NodeConfig } from '../config.ts'
import { encodeFunctionData, decodeFunctionResult, type Abi } from 'viem'

export class RpcError extends Error {
  code: number
  data: string | undefined
  constructor(message: string, code: number, data?: string) {
    super(message)
    this.code = code
    this.data = data
  }
}

interface Node { url: string; restUntil: number; nextAt: number; gap: number; fails: number; batch: number; logs: boolean; old: boolean; ok: number; bad: number; no: Set<string> }
interface Call { method: string; params: unknown[] }

const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11'
const multicallAbi = [{
  type: 'function', name: 'aggregate3', stateMutability: 'payable',
  inputs: [{ name: 'calls', type: 'tuple[]', components: [{ name: 'target', type: 'address' }, { name: 'allowFailure', type: 'bool' }, { name: 'callData', type: 'bytes' }] }],
  outputs: [{ name: 'r', type: 'tuple[]', components: [{ name: 'success', type: 'bool' }, { name: 'returnData', type: 'bytes' }] }],
}] as const

export const hex = (n: number | bigint) => '0x' + n.toString(16)
export const num = (h: string | null | undefined) => (h ? Number(BigInt(h)) : 0)

/** A node that does not offer a method is not asked for it again. */
const NOT_HERE = /whitelist|not (supported|available|allowed)|does not exist|method not found/i

/** An answer that belongs to the question (a revert), not to the node's health. */
function isAnswer(code: number, message: string): boolean {
  if (code === 3) return true
  return /revert|insufficient funds|invalid opcode|out of gas|stack underflow|bad jump|execution|gas required exceeds/i.test(message) && !/timeout|timed out|limit/i.test(message)
}

export interface Read { address: string; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[] }

export class Rpc {
  readonly name: string
  readonly nodes: Node[]
  private id = 1
  constructor(name: string, nodes: (string | NodeConfig)[]) {
    this.name = name
    this.nodes = nodes.map(x => {
      const n = typeof x === 'string' ? { url: x } : x
      return { url: n.url, restUntil: 0, nextAt: 0, gap: 1000 / (n.rps ?? 10), fails: 0, batch: n.batch ?? 10, logs: n.logs ?? true, old: n.old ?? true, ok: 0, bad: 0, no: new Set<string>() }
    })
  }

  /** What the call needs from a node. */
  private can(n: Node, c: Call): boolean {
    if (n.no.has(c.method)) return false
    if (c.method === 'eth_getLogs') return n.logs || !!(c.params[0] as any)?.address
    if (c.method === 'eth_call' || c.method === 'eth_getCode' || c.method === 'eth_getBalance') return n.old || !/^0x/.test(String(c.params[1] ?? 'latest'))
    return true
  }

  /** The node that is free first. Each one is asked at its own pace. */
  private pick(skip: Set<Node>, list: Call[]): Node | null {
    let best: Node | null = null
    for (const n of this.nodes) {
      if (skip.has(n) || !list.every(c => this.can(n, c))) continue
      if (!best || Math.max(n.nextAt, n.restUntil) < Math.max(best.nextAt, best.restUntil)) best = n
    }
    return best
  }

  private async post(node: Node, body: unknown, timeout: number): Promise<any> {
    const r = await fetch(node.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) })
    if (!r.ok) {
      const t = await r.text().catch(() => '')
      // some nodes answer a revert with a 4xx or 5xx and a proper body
      try {
        const j = JSON.parse(t)
        if (j?.error || Array.isArray(j)) return j
      } catch { /* not JSON */ }
      throw new Error(`HTTP ${r.status}`)
    }
    return await r.json()
  }

  private failed(node: Node, message: string) {
    node.fails++
    node.bad++
    const limited = /429|rate|limit/i.test(message)
    node.restUntil = Date.now() + Math.min(limited ? 1500 * node.fails : 500 * 2 ** Math.min(node.fails, 7), 60_000)
  }
  private worked(node: Node) {
    node.fails = 0
    node.restUntil = 0
    node.ok++
  }

  /** One call. Throws RpcError when the chain itself says no, Error when no node could answer. */
  async call<T = any>(method: string, params: unknown[] = [], timeout = 15_000, rounds = 3): Promise<T> {
    const [r] = await this.batch([{ method, params }], timeout, rounds)
    if (r instanceof Error) throw r
    return r as T
  }

  /** Many calls, answers in the same order. A single failed one comes back as an Error in its place. */
  async batch(calls: Call[], timeout = 15_000, rounds = 3): Promise<unknown[]> {
    const out: unknown[] = new Array(calls.length)
    const work: Promise<void>[] = []
    for (let i = 0; i < calls.length;) {
      const able = this.nodes.filter(n => this.can(n, calls[i]!))
      const size = Math.max(1, ...able.map(n => n.batch))
      work.push(this.chunk(calls, i, Math.min(i + size, calls.length), out, timeout, rounds))
      i += size
    }
    await Promise.all(work)
    return out
  }

  private async chunk(calls: Call[], from: number, to: number, out: unknown[], timeout: number, rounds: number) {
    let left = Array.from({ length: to - from }, (_, k) => from + k)
    let last = 'no node'
    for (let round = 0; round < rounds && left.length; round++) {
      const tried = new Set<Node>()
      while (left.length && tried.size < this.nodes.length) {
        const node = this.pick(tried, left.map(k => calls[k]!))
        if (!node) break
        tried.add(node)
        const t = Date.now()
        const wait = Math.max(node.nextAt, Math.min(node.restUntil, t + 4000)) - t
        node.nextAt = Math.max(node.nextAt, t) + node.gap
        if (wait > 0) await new Promise(r => setTimeout(r, wait))
        const ids = new Map<number, number>()
        // a node that takes smaller packs gets the first part, the rest goes round again
        const now = left.slice(0, node.batch), later = left.slice(node.batch)
        const body = now.map(k => {
          const id = this.id++
          ids.set(id, k)
          return { jsonrpc: '2.0', id, method: calls[k]!.method, params: calls[k]!.params }
        })
        try {
          const res = await this.post(node, body.length === 1 ? body[0] : body, timeout)
          const list = Array.isArray(res) ? res : [res]
          const again: number[] = []
          let bad = ''
          for (const r of list) {
            const k = body.length === 1 ? now[0]! : ids.get(r?.id)
            if (k === undefined) { if (r?.error) bad = String(r.error.message); continue }
            if (r?.error) {
              const code = Number(r.error.code ?? 0)
              const message = String(r.error.message ?? '')
              if (isAnswer(code, message)) out[k] = new RpcError(message, code, typeof r.error.data === 'string' ? r.error.data : r.error.data?.data)
              else { bad = message; again.push(k); out[k] = new RpcError(message, code) }
            } else if (r && 'result' in r) out[k] = r.result
            ids.delete(r.id)
          }
          if (body.length > 1) for (const k of ids.values()) if (out[k] === undefined && !again.includes(k)) again.push(k)
          if (NOT_HERE.test(bad)) {
            for (const k of now) node.no.add(calls[k]!.method)
            last = bad
          } else if (bad || again.length) { last = bad || 'half an answer'; this.failed(node, last) } else this.worked(node)
          left = [...again, ...later]
          if (later.length && !again.length) tried.delete(node)
        } catch (e) {
          last = e instanceof Error ? e.message : String(e)
          this.failed(node, last)
        }
      }
      if (left.length && round < rounds - 1) await new Promise(r => setTimeout(r, 400 * (round + 1)))
    }
    for (const k of left) out[k] = new Error(`${this.name}: ${last}`)
  }

  blockNumber = async () => num(await this.call<string>('eth_blockNumber'))

  /** Read-only contract calls packed into one. A failed read is null. */
  async read(reads: Read[], block: number | 'latest' = 'latest', pack = 250): Promise<any[]> {
    const out: any[] = new Array(reads.length).fill(null)
    const parts: number[] = []
    for (let i = 0; i < reads.length; i += pack) parts.push(i)
    await Promise.all(parts.map(async i => {
      const slice = reads.slice(i, i + pack)
      const data = encodeFunctionData({
        abi: multicallAbi, functionName: 'aggregate3',
        args: [slice.map(r => ({ target: r.address as `0x${string}`, allowFailure: true, callData: encodeFunctionData({ abi: r.abi as Abi, functionName: r.functionName, args: r.args as any }) }))],
      })
      const raw = await this.call<`0x${string}`>('eth_call', [{ to: MULTICALL, data }, block === 'latest' ? 'latest' : hex(block)], 20_000)
      const res = decodeFunctionResult({ abi: multicallAbi, functionName: 'aggregate3', data: raw })
      res.forEach((x, k) => {
        if (!x.success || x.returnData === '0x') return
        const r = slice[k]!
        try {
          out[i + k] = decodeFunctionResult({ abi: r.abi as Abi, functionName: r.functionName, data: x.returnData })
        } catch { /* the contract answered with something else */ }
      })
    }))
    return out
  }

  /** The block a contract was made in: ten looks at a time, each round leaves a tenth. Needs nodes that keep old state. */
  async madeAt(address: string, head: number, notBefore = 0): Promise<number | null> {
    let lo = notBefore, hi = head
    const has = async (list: number[]) => (await this.batch(list.map(b => ({ method: 'eth_getCode', params: [address, hex(b)] })))).map(r => { if (r instanceof Error) throw r; return String(r ?? '0x').length > 2 })
    const [first, last] = await has([lo, hi])
    if (!last || (first && notBefore > 0)) return null
    while (hi - lo > 1) {
      const marks = [...new Set(Array.from({ length: 9 }, (_, i) => Math.floor(lo + ((hi - lo) * (i + 1)) / 10)))].filter(b => b > lo && b < hi)
      const there = await has(marks), i = there.indexOf(true)
      if (i < 0) lo = marks[marks.length - 1]!
      else { hi = marks[i]!; if (i > 0) lo = marks[i - 1]! }
    }
    return hi
  }

  health() {
    const t = Date.now()
    return this.nodes.map(n => ({ node: new URL(n.url).host, up: n.restUntil <= t, answered: n.ok, failed: n.bad }))
  }
}

const all = new Map<number, Rpc>()
export function rpcFor(chain: { id: number; name: string; rpc: NodeConfig[] }): Rpc {
  let r = all.get(chain.id)
  if (!r) all.set(chain.id, (r = new Rpc(chain.name, chain.rpc)))
  return r
}
