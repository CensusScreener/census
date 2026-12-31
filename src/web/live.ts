// Live updates by server-sent events. A visitor names up to a hundred tokens and hears when their numbers change.
import type { ServerResponse } from 'node:http'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { Refused } from '../auth/messages.ts'
import { tokenById } from '../market/store.ts'
import { fresh, route } from './http.ts'
import { rowData, tradeData } from './data.ts'

interface Ear { res: ServerResponse; who: string; ids: Set<number>; trades: number | null; last: { block: number; idx: number }; burns: boolean; page: string | null }
const ears = new Set<Ear>()
const changed = new Set<number>()
const pages = new Set<string>()
let burnNews: unknown[] = []

export const tell = (ids: number[]) => { for (const i of ids) changed.add(i) }
export const tellPage = (chain: number, token: string) => { pages.add(chain + ':' + token); fresh() }
export const tellBurn = (b: unknown) => { burnNews.push(b); fresh() }
export const listening = () => ears.size

const write = (e: Ear, name: string, v: unknown) => {
  // somebody who does not read any more is let go instead of filling the memory
  if (e.res.writableLength > 200_000) { e.res.destroy(); ears.delete(e); return }
  e.res.write(`event: ${name}\ndata: ${JSON.stringify(v)}\n\n`)
}

export function tick() {
  if (!changed.size && !pages.size && !burnNews.length) return
  const made = new Map<number, unknown>()
  for (const e of ears) {
    const out: unknown[] = []
    for (const id of e.ids) if (changed.has(id)) {
      if (!made.has(id)) { const t = tokenById(id); made.set(id, t ? rowData(t) : null) }
      const v = made.get(id)
      if (v) out.push(v)
    }
    if (out.length) write(e, 'tokens', out)
    if (e.trades !== null && changed.has(e.trades)) {
      const rows = db.all('SELECT * FROM trades WHERE token=? AND (block>? OR (block=? AND idx>?)) ORDER BY block DESC, idx DESC LIMIT 40', e.trades, e.last.block, e.last.block, e.last.idx)
      if (rows.length) { e.last = { block: rows[0]!.block, idx: rows[0]!.idx }; write(e, 'trades', rows.map(tradeData)) }
    }
    if (e.page && pages.has(e.page)) write(e, 'page', {})
    if (e.burns) for (const b of burnNews) write(e, 'burn', b)
  }
  changed.clear(); pages.clear(); burnNews = []
}
/** Tokens somebody looks at right now. */
export const watched = () => { const s = new Set<number>(); for (const e of ears) for (const i of e.ids) s.add(i); return s }

let timers: NodeJS.Timeout[] = []
export function startLive() {
  timers = [setInterval(tick, 1000), setInterval(() => { for (const e of ears) e.res.write(': still here\n\n') }, 25_000)]
  for (const t of timers) t.unref()
}
export function stopLive() { timers.forEach(clearInterval); for (const e of ears) e.res.end(); ears.clear() }

route('GET', '/live', 'stream', a => {
  if ([...ears].filter(e => e.who === a.who).length >= config.limits.streamsPerVisitor) throw new Refused('Too many open pages at once.', 429)
  const n = (v: string | null) => { const x = Number(v); return Number.isSafeInteger(x) && x > 0 ? x : null }
  const ids = new Set((a.query.get('ids') ?? '').split(',').slice(0, 100).map(n).filter((x): x is number => x !== null)), trades = n(a.query.get('trades'))
  const last = trades ? db.get<{ block: number; idx: number }>('SELECT block,idx FROM trades WHERE token=? ORDER BY block DESC, idx DESC LIMIT 1', trades) : undefined
  a.res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff', connection: 'keep-alive' })
  a.res.write('retry: 4000\n\n')
  const e: Ear = { res: a.res, who: a.who, ids, trades, last: last ?? { block: 0, idx: 0 }, burns: a.query.has('burns'), page: a.query.get('page') }
  if (trades) ids.add(trades)
  ears.add(e)
  a.res.on('close', () => ears.delete(e))
})
