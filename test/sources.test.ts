import { addr, now, travel } from './lib/sources.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config } from '../src/config.ts'
import { db } from '../src/db.ts'
import { addPool, addToken, forget, setToken, tokenById, type Token } from '../src/market/store.ts'
import { fetchCandles, geckoReset } from '../src/source/gecko.ts'
import { HolderCounts } from '../src/source/holders.ts'
import { jupReset } from '../src/source/jupiter.ts'

const SOL = config.relay.solana, real = globalThis.fetch
const asked: string[] = []
/** Stands in for the public sources. What is not listed does not answer. */
function sources(say: (url: string) => unknown) {
  asked.length = 0
  geckoReset(); jupReset()
  globalThis.fetch = (async (u: any) => { const url = String(u); if (/node\.test/.test(url)) return real(u); asked.push(url); const v = say(url); return v === undefined ? new Response('no', { status: 500 }) : typeof v === 'number' ? new Response('', { status: v }) : Response.json(v) }) as typeof fetch
}
const row = (chain: number, x: Partial<Token> = {}) => { const a = addr(chain === SOL), t = addToken({ chain, address: a, name: 'T ' + a.slice(-5), symbol: 'T' + a.slice(-5), source: 'api', created_at: now() - 86400 }); setToken(t, { score: 5, last_trade: now(), price: 1, liquidity: 20_000, ...x }); return t }

test('a Solana chart comes from Jupiter and the slow source is not asked', async () => {
  const t = row(SOL), h = now() - (now() % 3600)
  sources(u => (/datapi\.jup\.ag/.test(u) ? { candles: [{ time: h - 3600, open: 1, high: 3, low: 1, close: 2, volume: 10 }, { time: h, open: 2, high: 2, low: 1, close: 1.5, volume: 5 }] } : undefined))
  await fetchCandles(t, 3600)
  assert.equal(asked.length, 1)
  const c = db.all<{ o: number; h: number; c: number; v: number }>('SELECT o,h,c,v FROM candles WHERE token=? AND step=3600 ORDER BY t', t.id)
  assert.deepEqual(c.map(x => [x.o, x.h, x.c, x.v]), [[1, 3, 2, 10], [2, 2, 1.5, 5]])
  assert.equal(tokenById(t.id)!.spark!.split(',').length, 24)
})
test('when Jupiter does not answer, the chart comes from GeckoTerminal', async () => {
  const t = row(SOL), h = now() - (now() % 3600), p = addPool({ chain: SOL, key: addr(true), kind: 'api', token: t.id })
  setToken(t, { pool: p.id })
  sources(u => (/geckoterminal/.test(u) ? { data: { attributes: { ohlcv_list: [[h, 1, 2, 1, 2, 7]] } } } : undefined))
  await fetchCandles(t, 3600)
  assert.equal(db.get<{ v: number }>('SELECT v FROM candles WHERE token=? AND step=3600', t.id)!.v, 7)
})
test('holders are filled in for listed rows, in one call for Solana and one by one elsewhere', async () => {
  db.run('DELETE FROM tokens'); forget()
  const a = row(SOL), b = row(SOL), e = row(1), x = row(196), own = row(196, { ledger: 1, holders: 12 }), h = new HolderCounts(), told: number[] = []
  h.onCount = l => told.push(...l)
  sources(u => {
    if (/lite-api\.jup/.test(u)) return [{ id: a.address, holderCount: 111 }, { id: b.address, holderCount: 222 }, { id: 'somebody else', holderCount: 9 }]
    if (/gopluslabs.*token_security\/1\?/.test(u)) return { code: 1, result: { [e.address]: { holder_count: '333' } } }
    if (/geckoterminal.*x-layer.*info/.test(u)) return { data: { attributes: { holders: { count: 444 } } } }
  })
  h.plan(); await h.jupiter(); await h.goplus(); await h.gecko()
  assert.deepEqual([a, b, e, x, own].map(t => tokenById(t.id)!.holders), [111, 222, 333, 444, 12])
  assert.deepEqual(told.sort(), [a.id, b.id, e.id, x.id].sort())
  assert.equal(asked.filter(u => /jup/.test(u)).length, 1)
  // nothing is asked twice until hours have passed
  asked.length = 0; h.plan(); await h.jupiter(); await h.goplus(); await h.gecko(); assert.equal(asked.length, 0)
  travel(7 * 3600); for (const t of [a, b, e, x]) setToken(t, { last_trade: now() })
  h.plan(); await h.jupiter(); assert.equal(asked.length, 1)
})
test('a token the first source does not know is asked at the second, and a number that is there is never wiped', async () => {
  const t = row(8453, { score: 99 }), h = new HolderCounts()
  sources(u => (/gopluslabs/.test(u) ? { code: 1, result: {} } : /geckoterminal/.test(u) ? { data: { attributes: { holders: { count: 55 } } } } : undefined))
  h.plan(); await h.goplus(); h.plan(); await h.gecko()
  assert.equal(tokenById(t.id)!.holders, 55)
  travel(7 * 3600); setToken(t, { last_trade: now() })
  sources(u => (/gopluslabs/.test(u) ? { code: 1, result: {} } : /geckoterminal/.test(u) ? { data: { attributes: {} } } : undefined))
  h.plan(); await h.goplus().catch(() => {}); h.plan(); await h.gecko().catch(() => {})
  assert.equal(tokenById(t.id)!.holders, 55)
})
test('a busy source makes the job wait and the token stays in line', async () => {
  const t = row(56, { score: 99 }), h = new HolderCounts()
  sources(() => ({ code: 4029, message: 'too many requests' }))
  h.plan(); await assert.rejects(h.goplus(), /busy/)
  sources(u => (/gopluslabs/.test(u) ? { code: 1, result: { [t.address]: { holder_count: '7' } } } : undefined))
  h.plan(); await h.goplus()
  assert.equal(tokenById(t.id)!.holders, 7)
})
