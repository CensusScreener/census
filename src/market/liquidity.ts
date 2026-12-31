// How much can be sold into a concentrated pool. Worked out from the pool's own steps, so a promise far away from the price does not count.
import { db } from '../db.ts'
import type { Pool } from './store.ts'

const Q96 = 2 ** 96
export const sqrtAt = (tick: number) => 1.0001 ** (tick / 2)

export function addTicks(pool: number, lower: number, upper: number, delta: bigint) {
  for (const [tick, d] of [[lower, delta], [upper, -delta]] as const) {
    const r = db.get<{ net: string }>('SELECT net FROM ticks WHERE pool=? AND tick=?', pool, tick)
    const net = BigInt(r?.net ?? '0') + d
    if (net === 0n) db.run('DELETE FROM ticks WHERE pool=? AND tick=?', pool, tick)
    else db.run('INSERT INTO ticks(pool,tick,net) VALUES(?,?,?) ON CONFLICT DO UPDATE SET net=excluded.net', pool, tick, net.toString())
  }
}

/** Raw amount of the quote coin that sits in the pool at its price now. */
export function quoteInside(p: Pool, sqrtX96: number, rows: { tick: number; net: string }[]): number {
  const s = sqrtX96 / Q96
  const quoteIs1 = p.base0 === 1
  let L = 0, sum = 0
  for (let i = 0; i < rows.length - 1; i++) {
    L += Number(rows[i]!.net)
    if (L <= 0) continue
    const a = sqrtAt(rows[i]!.tick), b = sqrtAt(rows[i + 1]!.tick)
    if (quoteIs1) {
      const top = Math.min(b, s)
      if (top > a) sum += L * (top - a)
    } else {
      const low = Math.max(a, s)
      if (b > low) sum += L * (1 / low - 1 / b)
    }
  }
  return sum
}
export const ticksOf = (pool: number) => db.all<{ tick: number; net: string }>('SELECT tick,net FROM ticks WHERE pool=? ORDER BY tick', pool)
