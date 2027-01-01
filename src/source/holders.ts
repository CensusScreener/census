// How many wallets hold a token. For tokens seen from their first transfer Census counts itself (token/ledger.ts).
// For all others a public source is asked ahead of time, for the rows people see first, and again every few hours:
// Jupiter for Solana, GoPlus for the EVM chains it counts, GeckoTerminal for X Layer and for what the others do not know.
import { config, type ChainConfig } from '../config.ts'
import { list, TABS } from '../market/lists.ts'
import { setToken, tokenById, type Token } from '../market/store.ts'
import { fetchInfo } from './gecko.ts'
import { jupHolders } from './jupiter.ts'

const GOPLUS = 'https://api.gopluslabs.io/api/v1/token_security'
const AGAIN = 6 * 3600_000, MISSED = 3600_000
type Source = 'jupiter' | 'goplus' | 'gecko'
const first = (c: ChainConfig): Source => (c.id === config.relay.solana ? 'jupiter' : [1, 56, 8453, 4663].includes(c.id) ? 'goplus' : 'gecko')

export async function goplusHolders(chain: number, address: string): Promise<number | null> {
  const r = await fetch(`${GOPLUS}/${chain}?contract_addresses=${address}`, { signal: AbortSignal.timeout(10_000) })
  const j: any = r.status === 429 ? { code: 4029 } : await r.json()
  if (j?.code === 4029) throw new Error('busy')
  const n = Number(j?.result?.[address.toLowerCase()]?.holder_count)
  return Number.isInteger(n) && n > 0 ? n : null
}

export class HolderCounts {
  onCount: ((ids: number[]) => void) | null = null
  private stop = false
  /** When a token is asked about next, and where. */
  private next = new Map<number, { at: number; from: Source }>()
  private jobs: Record<Source, Token[]> = { jupiter: [], goplus: [], gecko: [] }

  end() { this.stop = true }

  /** What is due: the first rows of every list of every chain that Census does not count itself, rows without a number first. */
  plan() {
    const t = Date.now(), seen = new Set<number>(), none: Token[][] = [], old: Token[][] = []
    for (const c of config.chains) {
      const a: Token[] = [], b: Token[] = []
      for (const tab of TABS) for (const row of list({ tab, chain: c.id, n: tab === 'trending' ? 100 : 50 })) {
        if (row.ledger || seen.has(row.id) || t < (this.next.get(row.id)?.at ?? 0)) continue
        seen.add(row.id)
        ;(row.holders === null ? a : b).push(row)
      }
      none.push(a); old.push(b)
    }
    this.jobs = { jupiter: [], goplus: [], gecko: [] }
    // the chains take turns, so none waits for another
    for (const rows of [none, old]) for (let i = 0; rows.some(r => i < r.length); i++) rows.forEach((r, k) => { const x = r[i]; if (x) this.jobs[this.next.get(x.id)?.from ?? first(config.chains[k]!)].push(x) })
    if (this.next.size > 20_000) this.next.clear()
  }

  private book(row: Token, n: number | null, from: Source, was = tokenById(row.id)?.holders) {
    const t = tokenById(row.id), c = config.chains.find(x => x.id === row.chain)!
    if (n === null) { this.next.set(row.id, from === 'gecko' ? { at: Date.now() + MISSED, from: first(c) } : { at: 0, from: 'gecko' }); return }
    this.next.set(row.id, { at: Date.now() + AGAIN, from })
    if (!t || t.ledger || was === n) return
    setToken(t, { holders: n })
    this.onCount?.([t.id])
  }

  async jupiter() {
    const part = this.jobs.jupiter.splice(0, 100)
    if (!part.length) return
    const got = await jupHolders(part.map(t => t.address))
    for (const t of part) this.book(t, got.get(t.address) ?? null, 'jupiter')
  }
  async goplus() {
    const t = this.jobs.goplus.shift()
    if (t) this.book(t, await goplusHolders(t.chain, t.address), 'goplus')
  }
  async gecko() {
    // with nothing of its own to do it helps from the far end of the other line
    const t = this.jobs.gecko.shift() ?? this.jobs.goplus.pop(), k = t && tokenById(t.id)
    if (!k) return
    const was = k.holders
    this.book(k, (await fetchInfo(k, false))?.holders ?? null, 'gecko', was)
  }

  private async loop(job: () => Promise<void>, seconds: number, rest: number) {
    while (!this.stop) {
      let wait = seconds
      try { await job() } catch { wait = rest }
      await new Promise(r => setTimeout(r, wait * 1000).unref())
    }
  }
  run() {
    void this.loop(async () => this.plan(), 45, 45)
    void this.loop(() => this.jupiter(), 5, 20)
    void this.loop(() => this.goplus(), 4, 12)
    void this.loop(() => this.gecko(), 12, 30)
  }
}
