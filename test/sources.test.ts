import { addr, now, travel } from './lib/sources.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config } from '../src/config.ts'
import { db } from '../src/db.ts'
import { addPool, addToken, forget, getToken, setToken, tokenById, type Token } from '../src/market/store.ts'
import { fetchCandles, fetchTrades, geckoReset } from '../src/source/gecko.ts'
import { HolderCounts } from '../src/source/holders.ts'
import { SolanaLists, takeJup } from '../src/source/solana.ts'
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
const jup = (id: string, x: object = {}) => ({ id, name: 'J', symbol: 'J', decimals: 6, usdPrice: 2, liquidity: 50_000, mcap: 2_000_000, holderCount: 111, firstPool: { id: addr(true), createdAt: '2026-12-01T00:00:00Z' }, stats5m: { numBuys: 3, numSells: 1 }, stats1h: { priceChange: 4, buyVolume: 10, sellVolume: 20 }, stats24h: { priceChange: -7, buyVolume: 1000, sellVolume: 500, numBuys: 90, numSells: 60, numTraders: 70 }, ...x })
test('Solana rows take price, volume and holders from Jupiter, and a row it does not know leaves the lists', async () => {
  db.run('DELETE FROM tokens'); forget()
  const a = row(SOL, { price: 99, holders: null }), lost = row(SOL), l = new SolanaLists(), fresh = addr(true), curve = addr(true)
  sources(u => (/tokens\/v2\/toptrending/.test(u) ? [jup(fresh, { holderCount: 5 }), jup(curve, { launchpad: 'pump.fun' })] : /tokens\/v2\/search/.test(u) ? [jup(a.address), jup('somebody else')] : undefined))
  await l.round()
  const t = tokenById(a.id)!
  assert.deepEqual([t.price, t.holders, t.vol24h, t.vol1h, t.ch24h, t.traders24h, t.mcap, t.last_trade], [2, 111, 1500, 30, -7, 70, 2_000_000, now()])
  assert.ok(t.score > 0)
  assert.equal(tokenById(lost.id)!.score, 0)
  assert.equal(getToken(SOL, fresh)!.holders, 5)
  assert.equal(getToken(SOL, curve), undefined, 'a coin on the curve is entered by the reader of the chain')
  assert.equal(getToken(SOL, 'somebody else'), undefined)
})
test('our own reading of a curve is not replaced by an older price from a list', () => {
  const t = row(SOL, { pad: 'pump', pad_state: 'curve', price: 5, price_at: now() })
  takeJup([jup(t.address) as any]); assert.equal(tokenById(t.id)!.price, 5); assert.equal(tokenById(t.id)!.vol24h, 1500)
  takeJup([jup(t.address, { graduatedPool: addr(true) }) as any]); assert.equal(tokenById(t.id)!.price, 2); assert.equal(tokenById(t.id)!.pad_state, 'dex')
})
test('Solana trades are booked once, with exact amounts', async () => {
  const t = row(SOL, { decimals: 6 })
  sources(u => (/v1\/txs/.test(u) ? { txs: [{ type: 'buy', usdVolume: 3, usdPrice: 2, amount: 1.5, traderAddress: 'W', txHash: 'H', actionId: '488591472000301010', timestamp: new Date(now() * 1000).toISOString() }] } : undefined))
  await fetchTrades(t); await fetchTrades(t)
  const r = db.all<{ block: number; amount: string; buy: number }>('SELECT block,amount,buy FROM trades WHERE token=?', t.id)
  assert.equal(r.length, 1); assert.deepEqual([r[0]!.block, r[0]!.amount, r[0]!.buy], [488591472, '1500000', 1])
})
test('holders are filled in for listed rows, one by one', async () => {
  db.run('DELETE FROM tokens'); forget()
  const e = row(1), x = row(196), own = row(196, { ledger: 1, holders: 12 }), h = new HolderCounts(), told: number[] = []
  h.onCount = l => told.push(...l)
  sources(u => {
    if (/gopluslabs.*token_security\/1\?/.test(u)) return { code: 1, result: { [e.address]: { holder_count: '333' } } }
    if (/geckoterminal.*x-layer.*info/.test(u)) return { data: { attributes: { holders: { count: 444 } } } }
  })
  h.plan(); await h.goplus(); await h.gecko()
  assert.deepEqual([e, x, own].map(t => tokenById(t.id)!.holders), [333, 444, 12])
  assert.deepEqual(told.sort(), [e.id, x.id].sort())
  // nothing is asked twice until hours have passed
  asked.length = 0; h.plan(); await h.goplus(); await h.gecko(); assert.equal(asked.length, 0)
  travel(7 * 3600); for (const t of [e, x]) setToken(t, { last_trade: now() })
  h.plan(); await h.goplus(); assert.equal(asked.length, 1)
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
