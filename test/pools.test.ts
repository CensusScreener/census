import { addr, now, travel } from './lib/sources.ts'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { chainBySlug } from '../src/config.ts'
import { db } from '../src/db.ts'
import { addPool, addToken, forget, setToken, tokenById, type Token } from '../src/market/store.ts'
import { dollars, moveBy, PoolPrices, ratioOf, readLive } from '../src/chain/pools.ts'
import { takePools } from '../src/source/gecko.ts'

const c = chainBySlug.get('bnb')!, WBNB = c.wrapped, USDT = c.stables[0]!, Q96 = 2 ** 96
const near = (a: number | null, b: number, d = 1e-6) => assert.ok(a !== null && Math.abs(a / b - 1) < d, `${a} is not ${b}`)
/** The square root a pool keeps, for a ratio of the second coin to the first. */
const root = (ratio: number) => BigInt(Math.round(Math.sqrt(ratio) * Q96))

// ---------------------------------------------------------------- a chain that answers what a test tells it
let block = 100, down = false, reads = 0
const says = new Map<string, unknown>()
const node = { read: async (l: any[]) => { reads++; if (down) throw new Error('no node'); return l.map(r => (r.functionName === 'getBlockNumber' ? BigInt(block) : r.functionName === 'decimals' ? says.get(r.address + ':decimals') ?? 18 : says.get((r.functionName === 'getSlot0' ? r.address + ':' + r.args[0] : r.address) + ':' + r.functionName) ?? null)) } }
/** What one BNB costs in dollars, in all the pools that are asked for it. */
const bnb = (usd: number) => { for (const p of c.live!.coin) says.set(p.pool + ':slot0', [root(p.stable < WBNB ? 1 / usd : usd), 0]) }
const open = new Set<number>()
const reader = () => new PoolPrices(c, () => open, node as any)
const key32 = () => '0x' + addr(false).slice(2).padStart(64, '0')
function row(quote: string, x: Partial<Token> = {}, key = addr(false)) {
  const t = addToken({ chain: c.id, address: addr(false), name: 'T', symbol: 'T', source: 'api', created_at: now() - 86400 })
  const p = addPool({ chain: c.id, key, kind: 'api', dex: 'x', token: t.id, token0: t.address, token1: quote, base0: 1, quote })
  setToken(t, { pool: p.id, price: 1, price_at: now(), last_trade: now() - 1000, liquidity: 50_000, traders24h: 100, vol24h: 9000, score: 5, ...x })
  return { t, key }
}
/** The ratio a pool has to have so that the token costs this many units of the other coin. */
const ratio = (t: Token, quote: string, inQuote: number) => (t.address < quote ? inQuote : 1 / inQuote)
beforeEach(() => { db.run('DELETE FROM tokens'); db.run('DELETE FROM pools'); forget(); says.clear(); open.clear(); travel(120); block = 100; down = false; reads = 0; bnb(500) })

test('dollars, whichever coin comes first in the pool and whatever its decimals are', () => {
  near(dollars(0.004, '0x1', '0x2', 18, 18, 500), 2)
  near(dollars(250, '0x2', '0x1', 18, 18, 500), 2)
  near(dollars(0.004 * 1e12, '0x1', '0x2', 6, 18, 500), 2)
  near(dollars(250 / 1e12, '0x2', '0x1', 6, 18, 500), 2)
  assert.equal(dollars(0, '0x2', '0x1', 18, 18, 500), 0)
})
test('the ratio of a pool comes from its reserves or from the root it keeps, and an empty pool has none', () => {
  near(ratioOf('v2', [200n, 50n, 0]), 0.25)
  near(ratioOf('sqrt', [root(0.25), 0]), 0.25)
  for (const v of [null, [0n, 0n, 0], [0n, 5n, 0]]) assert.equal(ratioOf('v2', v), 0)
  assert.equal(ratioOf('sqrt', [0n, 0]), 0)
})
test('prices are read from pools of every kind, against BNB and against a dollar coin', async () => {
  const two = row(WBNB), three = row(USDT), small = row(WBNB), cake = row(USDT, {}, key32()), uni = row('0x' + '0'.repeat(40), {}, key32())
  const r2 = ratio(two.t, WBNB, 0.003), rs = ratio(small.t, WBNB, 0.002)
  says.set(two.key + ':getReserves', two.t.address < WBNB ? [10n ** 24n, BigInt(Math.round(r2 * 1e24)), 0] : [10n ** 24n, BigInt(Math.round(r2 * 1e6)) * 10n ** 18n, 0])
  says.set(three.key + ':slot0', [root(ratio(three.t, USDT, 1.25)), 0])
  says.set(small.t.address + ':decimals', 9)
  says.set(small.key + ':slot0', [root(small.t.address < WBNB ? rs * 1e9 : rs / 1e9), 0])
  says.set(c.live!.vaults[0] + ':' + cake.key + ':getSlot0', [root(ratio(cake.t, USDT, 0.8)), 0, 0, 0])
  says.set(c.live!.vaults[1] + ':' + uni.key + ':getSlot0', [root(ratio(uni.t, '0x0', 0.0024)), 0, 0, 0])
  const r = reader(), moved = await r.round()
  assert.equal(moved.length, 4); assert.equal(r.count, 5)
  near(tokenById(two.t.id)!.price, 1.5); near(tokenById(three.t.id)!.price, 1.25); near(tokenById(cake.t.id)!.price, 0.8); near(tokenById(uni.t.id)!.price, 1.2)
  near(tokenById(small.t.id)!.price, 1)
  assert.ok(readLive(three.t.id))
  near(db.get<{ c: number }>('SELECT c FROM candles WHERE token=? AND step=300', three.t.id)!.c, 1.25)
})
test('changes and market value go with the price, and a price that stands still is no trade', async () => {
  const { t, key } = row(USDT, { ch24h: 10, ch1h: -50, ch5m: null, mcap: 1000 })
  says.set(key + ':slot0', [root(ratio(t, USDT, 2)), 0])
  const r = reader()
  assert.deepEqual(await r.round(), [t.id])
  const k = tokenById(t.id)!
  near(k.ch24h, 120); assert.ok(Math.abs(k.ch1h!) < 1e-6); assert.equal(k.ch5m, null); near(k.mcap, 2000)
  const was = k.last_trade
  // the lists read the database, so the time has to get there as well, whatever the pace of the rounds
  for (let i = 0; i < 9; i++) { travel(3); assert.deepEqual(await r.round(), []) }
  assert.equal(tokenById(t.id)!.last_trade, was); assert.ok(now() - db.get<{ price_at: number }>('SELECT price_at FROM tokens WHERE id=?', t.id)!.price_at <= 12)
  near(moveBy({ ch5m: 0, ch1h: 0, ch6h: 0, ch24h: 100, mcap: null }, 0.5).ch5m, -50)
})
test('when BNB itself moves, a token that is paid in it moves too', async () => {
  const { t, key } = row(WBNB)
  says.set(key + ':slot0', [root(ratio(t, WBNB, 0.002)), 0])
  const r = reader(); await r.round(); const was = tokenById(t.id)!.last_trade; travel(5); bnb(550); block++
  assert.deepEqual(await r.round(), [t.id]); near(tokenById(t.id)!.price, 1.1)
  assert.equal(tokenById(t.id)!.last_trade, was, 'nobody traded it')
  says.set(key + ':slot0', [root(ratio(t, WBNB, 0.003)), 0]); await r.round(); assert.equal(tokenById(t.id)!.last_trade, now())
})
test('an answer from an older block is not taken', async () => {
  const { t, key } = row(USDT), r = reader()
  says.set(key + ':slot0', [root(ratio(t, USDT, 1.5)), 0]); await r.round()
  block = 99; says.set(key + ':slot0', [root(ratio(t, USDT, 1.2)), 0])
  assert.deepEqual(await r.round(), []); near(tokenById(t.id)!.price, 1.5)
  block = 101; await r.round(); near(tokenById(t.id)!.price, 1.2)
})
test('a pool that says something else than the list is left alone, and looked at again later', async () => {
  const { t, key } = row(USDT), r = reader()
  says.set(key + ':slot0', [root(ratio(t, USDT, 40)), 0]); await r.round()
  // this one does not name its coins
  assert.equal(tokenById(t.id)!.price, 1); assert.equal(readLive(t.id), false)
  says.set(key + ':slot0', [root(ratio(t, USDT, 1.1)), 0]); await r.round(); assert.equal(tokenById(t.id)!.price, 1)
  travel(700); await r.round(); near(tokenById(t.id)!.price, 1.1)
  // once both agreed, a real jump is a price like any other
  says.set(key + ':slot0', [root(ratio(t, USDT, 40)), 0]); await r.round(); near(tokenById(t.id)!.price, 40)
})
test('a pool nobody can read, and one against a third coin, keep the price of the list', async () => {
  const a = row(USDT), b = row(addr(false)), r = reader()
  says.set(b.key + ':slot0', [root(7), 0]); await r.round()
  for (const x of [a, b]) { assert.equal(tokenById(x.t.id)!.price, 1); assert.equal(readLive(x.t.id), false) }
  assert.equal(r.count, 0); assert.ok(r.lastOk > 0)
})
test('no node, or no price for BNB: nothing changes, and it goes on afterwards', async () => {
  const { t, key } = row(USDT), r = reader()
  says.set(key + ':slot0', [root(ratio(t, USDT, 1.5)), 0]); down = true
  await assert.rejects(r.round()); assert.equal(tokenById(t.id)!.price, 1); assert.equal(r.lastOk, 0)
  down = false; for (const p of c.live!.coin) says.delete(p.pool + ':slot0')
  await r.round(); assert.equal(tokenById(t.id)!.price, 1); assert.equal(r.lastOk, 0)
  bnb(500); await r.round(); near(tokenById(t.id)!.price, 1.5)
})
test('a token somebody has open is read too, however quiet it is', async () => {
  const { t, key } = row(USDT, { score: 0, last_trade: now() - 3 * 86400, created_at: null, name: '' }), r = reader()
  says.set(key + ':slot0', [root(ratio(t, USDT, 1.5)), 0])
  db.run("UPDATE tokens SET name='' WHERE id=?", t.id)
  await r.round(); assert.equal(tokenById(t.id)!.price, 1)
  open.add(t.id); await r.round(); near(tokenById(t.id)!.price, 1.5)
})

const pool = (t: Token, key: string, price: number, x: object = {}) => ({ data: [{ id: 'bsc_' + key, attributes: { address: key, base_token_price_usd: String(price), fdv_usd: '1000', reserve_in_usd: '60000', price_change_percentage: { m5: '0', h1: '0', h6: '0', h24: '100' }, volume_usd: { h24: '777' }, transactions: {}, ...x }, relationships: { base_token: { data: { id: 'bsc_' + t.address } }, quote_token: { data: { id: 'bsc_' + USDT } }, dex: { data: { id: 'pancakeswap_v2' } } } }], included: [] })
test('a list brings volume and liquidity, and does not put an old price over a live one', async () => {
  const { t, key } = row(USDT), r = reader()
  says.set(key + ':slot0', [root(ratio(t, USDT, 1.5)), 0]); await r.round()
  takePools(c, pool(t, key, 1))
  let k = tokenById(t.id)!
  near(k.price, 1.5); near(k.ch24h, 200); near(k.ch1h, 50); near(k.mcap, 1500); assert.equal(k.vol24h, 777); assert.equal(k.liquidity, 60000)
  near(db.get<{ c: number }>('SELECT c FROM candles WHERE token=? AND step=300 ORDER BY t DESC', t.id)!.c, 1.5)
  // when our own reading stands still, the list is the newer one again
  travel(90); takePools(c, pool(t, key, 1.2)); k = tokenById(t.id)!
  near(k.price, 1.2); near(k.ch24h, 100); near(k.mcap, 1000); assert.equal(k.price_at, now())
})

const names = (t: Token, key: string, quote: string) => [t.address, quote].sort().forEach((a, i) => says.set(key + ':token' + i, a))
/** A pool of reserves with this much of the quote coin in it. */
const fill = (t: Token, key: string, quote: string, side: number, price: number) => { const q = BigInt(Math.round(side * 1e6)) * 10n ** 12n, own = BigInt(Math.round((side / price) * 1e6)) * 10n ** 12n; says.set(key + ':getReserves', t.address < quote ? [own, q, 0] : [q, own, 0]) }
test('a coin that lost everything shows it at once, and an older list does not bring the old price back', async () => {
  const { t, key } = row(USDT, { price: 1, liquidity: 50_000, mcap: 1000, ch24h: 0 }), r = reader()
  names(t, key, USDT); fill(t, key, USDT, 2, 0.000004); await r.round()
  let k = tokenById(t.id)!
  near(k.price, 0.000004); near(k.ch24h, -99.9996); near(k.liquidity, 4)
  takePools(c, pool(t, key, 1)); k = tokenById(t.id)!
  near(k.price, 0.000004); near(k.liquidity, 4); near(k.mcap, 0.004)
})
test('money taken out of a pool is seen even when the price stays where it was', async () => {
  const { t, key } = row(USDT), r = reader()
  names(t, key, USDT); fill(t, key, USDT, 25_000, 1); assert.deepEqual(await r.round(), [])
  fill(t, key, USDT, 10, 1); assert.deepEqual(await r.round(), [t.id]); near(tokenById(t.id)!.liquidity, 20); near(tokenById(t.id)!.price, 1)
})
