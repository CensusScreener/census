// Share cards for links on X and in chats. Drawn by a worker, kept for five minutes.
import { Worker } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../config.ts'
import { shown } from '../page/pages.ts'
import { picture } from '../page/images.ts'
import type { Token } from '../market/store.ts'
import { money, percent, price, short } from '../util/num.ts'
import { Refused } from '../auth/messages.ts'
import { limits, route } from './http.ts'
import { chainName, nameOf, windowOf } from './parts.ts'
import { standing } from './data.ts'
import { findToken } from './find.ts'
import type { Card } from './card-worker.ts'

let worker: Worker | null = null, next = 0, idle: NodeJS.Timeout | null = null
const waiting = new Map<number, { done: (b: Buffer) => void; fail: (e: Error) => void }>()
function draw(card: Card | null): Promise<Buffer> {
  if (waiting.size > 30) return Promise.reject(new Refused('Many cards are being drawn right now. Please try again in a moment.', 503))
  if (!worker) {
    worker = new Worker(join(import.meta.dirname, 'card-worker.ts'))
    worker.on('message', m => { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w?.fail(new Error(m.error)); else w?.done(Buffer.from(m.bytes)) })
    worker.on('error', e => { for (const w of waiting.values()) w.fail(e as Error); waiting.clear(); worker = null })
    worker.unref()
  }
  // the photo stays in memory only while cards are asked for
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => { if (!waiting.size) { void worker?.terminate(); worker = null } }, 120_000)
  idle.unref()
  const id = ++next
  return new Promise((done, fail) => { waiting.set(id, { done, fail }); worker!.postMessage({ id, card }) })
}
const kept = new Map<string, { at: number; b: Promise<Buffer> }>()
function keep(k: string, seconds: number, make: () => Promise<Buffer>): Promise<Buffer> {
  const h = kept.get(k)
  if (h && Date.now() - h.at < seconds * 1000) return h.b
  if (kept.size > 300) kept.delete(kept.keys().next().value!)
  const b = make()
  kept.delete(k); kept.set(k, { at: Date.now(), b })
  b.catch(() => kept.delete(k))
  return b
}
function cardOf(t: Token): Card {
  const s = standing(t), logo = t.page ? shown(t)?.content.logo : null, p = logo ? picture(logo) : undefined
  return {
    name: nameOf(t), address: short(t.address), line: `${t.symbol} on ${chainName(t.chain)}`, price: price(t.price), change: t.ch24h === null ? '' : `${percent(t.ch24h, true)} in 24 hours`, down: (t.ch24h ?? 0) < 0,
    facts: `Market cap ${money(t.mcap)}   Liquidity ${money(t.liquidity)}`, status: s.text, lit: s.lit,
    picture: p && !p.hidden ? p.bytes : readFileSync(join(root, 'public', windowOf(t.address).split('?')[0]!)), mime: p && !p.hidden ? p.mime : 'image/jpeg',
  }
}
const reply = async (b: Promise<Buffer>, seconds: number) => ({ body: await b, type: 'image/jpeg', cache: `public, max-age=${seconds}` })
route('GET', '/card/census.jpg', 'file', () => reply(keep('census', 86400, () => draw(null)), 86400))
route('GET', '/card/:chain/:file', 'file', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!.replace(/\.jpg$/, ''), false)
  if (!limits.take(a.who, 'card', 40)) throw new Refused('Please wait a moment.', 429)
  return reply(keep(t.chain + ':' + t.address, 300, () => draw(cardOf(t))), 300)
})
