import { answers, give, makeToken, now, person, setDown, travel, web } from './lib/setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/db.ts'
import { chainBySlug, config, SOLANA } from '../src/config.ts'
import { addPool, addToken, addTrade, averagePrice, flushCandles, getToken, poolById, priceAt, refreshStats, score, setToken, tokenById, type Token } from '../src/market/store.ts'
import { list, search, sameTicker, byAddress } from '../src/market/lists.ts'
import { pruneSome } from '../src/market/prune.ts'
import { shareOf, takePools } from '../src/source/gecko.ts'
import { readCreate, readCurve, SolanaReader } from '../src/chain/solana.ts'
import { Rpc, RpcError } from '../src/chain/rpc.ts'
import { message } from '../src/burn/relay.ts'
import { decode58, encode58 } from '../src/util/base58.ts'

let k = 0
const plainToken = (x: Partial<Token> = {}) => { const t = addToken({ chain: 196, address: '0x' + (++k).toString(16).padStart(40, '9'), name: 'Plain ' + k, symbol: 'P' + k, supply: (10n ** 24n).toString(), created_at: now() - 86400 }); setToken(t, x); return t }
let b = 0
const trade = (t: Token, usd: number, price: number, ts = now(), buy = true, wallet = person().address) => addTrade(t, { block: ++b, idx: 0, ts, tx: '0x' + b, buy, usd, amount: 10n ** 18n, price, wallet, pool: 1 }, true)

test('candles, volume, change and market cap come out of the trades', () => {
  const t = plainToken({ liquidity: 20_000 }), at = now()
  trade(t, 100, 1, at - 7200); trade(t, 50, 1.5, at - 1800, false); trade(t, 25, 2, at - 60)
  flushCandles(); refreshStats(t.id)
  assert.equal(t.vol24h, 175); assert.equal(t.vol1h, 75); assert.equal(t.buys24h, 2); assert.equal(t.sells24h, 1); assert.equal(t.traders24h, 3)
  assert.equal(t.price, 2); assert.equal(t.mcap, 2_000_000); assert.equal(Math.round(t.ch24h!), 100)
  const c = db.get('SELECT * FROM candles WHERE token=? AND step=3600 ORDER BY t DESC LIMIT 1', t.id)!
  assert.equal(c.h, 2); assert.equal(c.c, 2)
  assert.equal(t.spark!.split(',').length, 24)
})
test('market cap leaves out what was burned', () => {
  const t = plainToken({ liquidity: 20_000, gone: (5n * 10n ** 23n).toString() }); trade(t, 1, 1); flushCandles(); refreshStats(t.id)
  assert.equal(t.mcap, 500_000)
})
test('a candle that is written in two goes keeps its first price and its extremes', () => {
  const t = plainToken(), at = now() - (now() % 3600) - 3600
  trade(t, 1, 5, at + 1); trade(t, 1, 9, at + 2); flushCandles(); trade(t, 1, 3, at + 3); flushCandles()
  const c = db.get('SELECT * FROM candles WHERE token=? AND step=3600', t.id)!
  assert.deepEqual([c.o, c.h, c.l, c.c, c.v], [5, 9, 3, 3, 3])
})
test('average and past prices', () => {
  const t = plainToken(), at = now() - 86400 * 5, base = at - (at % 300)
  for (const [i, p] of [1, 1, 3, 3].entries()) db.run('INSERT INTO candles(token,step,t,o,h,l,c,v) VALUES(?,300,?,?,?,?,?,1)', t.id, base + i * 300, p, p, p, p)
  assert.equal(averagePrice(t.id, base, base + 1200), 2)
  assert.equal(averagePrice(t.id, base + 1200, base + 2400), 3, 'no trades: the last price stands')
  assert.equal(priceAt(t.id, base + 700), 1); assert.equal(averagePrice(999999, 0, 1), null)
})
test('cheat 30: trading with oneself does not make a token trend', () => {
  const at = now(), base = { liquidity: 50_000, last_trade: at, buys24h: 100, sells24h: 100 }
  const honest = score({ ...base, traders24h: 200, vol24h: 60_000, vol1h: 3000 } as Token, at), wash = score({ ...base, traders24h: 3, vol24h: 9e9, vol1h: 9e8 } as Token, at)
  assert.equal(wash, 0)
  assert.ok(score({ ...base, traders24h: 6, vol24h: 9e9, vol1h: 9e8 } as Token, at) < honest)
  assert.equal(score({ ...base, liquidity: 50, traders24h: 500, vol24h: 1e6, vol1h: 1e5 } as Token, at), 0, 'no liquidity, no rank')
  assert.ok(score({ ...base, last_trade: at - 43200, traders24h: 200, vol24h: 60_000, vol1h: 0 } as Token, at) < honest / 10)
})
test('paying for a page changes nothing on the board', () => {
  const a = plainToken({ score: 50, last_trade: now(), price: 1 }), p = plainToken({ score: 60, last_trade: now(), price: 1 })
  const order = () => list({ tab: 'trending' }).map(t => t.id).filter(i => i === a.id || i === p.id)
  assert.deepEqual(order(), [p.id, a.id]); setToken(a, { page: 1 }); assert.deepEqual(order(), [p.id, a.id])
  assert.deepEqual(list({ tab: 'trending', page: true }).map(t => t.id), [a.id])
})
test('lists: filters, sorting and chains', () => {
  const base = { last_trade: now(), price: 1, traders24h: 50, vol24h: 1000 }
  const x = plainToken({ ...base, liquidity: 500_000, holders: 900, ch24h: 5 }), y = plainToken({ ...base, liquidity: 90_000, holders: 40, ch24h: 50 })
  const ids = (q: any) => list({ tab: 'top', ...q }).map(t => t.id).filter(i => i === x.id || i === y.id)
  assert.deepEqual(ids({ sort: '24h' }), [y.id, x.id]); assert.deepEqual(ids({ sort: '24h', up: true }), [x.id, y.id]); assert.deepEqual(ids({ minLiquidity: 100_000 }), [x.id])
  assert.deepEqual(ids({ minHolders: 100 }), [x.id]); assert.deepEqual(ids({ chain: 1 }), []); assert.doesNotThrow(() => list({ tab: 'top', sort: 'price; DROP TABLE tokens' }))
  assert.ok(list({ tab: 'new' }).length > 2)
})
test('search finds names, tickers and pieces, puts the real one before its copies, and takes any signs', () => {
  const real = addToken({ chain: 196, address: '0x' + 'e1'.repeat(20), name: 'Stairwell Nine', symbol: 'STW9' }), copy = addToken({ chain: 196, address: '0x' + 'e2'.repeat(20), name: 'Stairwell Nine', symbol: 'STW9' })
  setToken(real, { liquidity: 90_000, traders24h: 40 }); setToken(copy, { liquidity: 100 })
  for (const q of ['stairw', '$STW9', 'nine stair', 'STW9']) assert.deepEqual(search(q).map(t => t.id).slice(0, 2), [real.id, copy.id], q)
  assert.equal(sameTicker(real), 1)
  for (const q of ['"', '*', '\'; --', '((', 'NEAR(', 'a AND', '^', '   ', '%', '\u0000', 'x'.repeat(5000)]) assert.doesNotThrow(() => search(q), q)
  assert.equal(byAddress('0x' + 'E1'.repeat(20))[0]!.id, real.id); assert.equal(search('stairw', 1).length, 0)
})
test('quiet tokens make room, tokens with a page or a burn never do', async () => {
  const old = now() - 30 * 86400
  const quiet = plainToken({ last_trade: old }), paid = plainToken({ last_trade: old, page: 1 }), asked = plainToken({ last_trade: old }), busy = plainToken({ last_trade: now() })
  db.run("INSERT INTO burns(contract,n,block,idx,ts,tx,kind,chain,token,page,ref,sender,payer,payer_chain,proven,okb,burned) VALUES('0x',1,1,1,1,'0x',2,196,?,'','','','',196,1,'1','1')", asked.address)
  while (pruneSome()) { /* all of them */ }
  assert.equal(tokenById(quiet.id), undefined)
  for (const t of [paid, asked, busy]) assert.ok(tokenById(t.id))
  assert.equal(search(quiet.name).some(t => t.id === quiet.id), false)
})

// ---------------------------------------------------------------- sources
const pools = (own: string, x: any = {}) => ({
  data: [{ id: 'bsc_0xpool', attributes: { address: x.pool ?? '0xPool' + own.slice(-4), base_token_price_usd: x.price ?? '2.5', quote_token_price_usd: '600', reserve_in_usd: x.liquidity ?? '80000', fdv_usd: '1000000', pool_created_at: '2026-12-01T00:00:00Z', price_change_percentage: { h24: '12' }, volume_usd: { h24: '5000' }, transactions: { h24: { buys: 10, sells: 5, buyers: 9, sellers: 4 }, m5: { buys: 1, sells: 0 } } }, relationships: { base_token: { data: { id: 'bsc_' + own } }, quote_token: { data: { id: 'bsc_0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c' } }, dex: { data: { id: 'pancake' } } } }],
  included: [{ type: 'token', id: 'bsc_' + own, attributes: { name: 'Bee', symbol: 'BEE', decimals: 9 } }, { type: 'dex', id: 'pancake', attributes: { name: 'Pancake' } }],
})
test('lists from a public source are booked, and never overwrite a fresh number of our own', () => {
  const c = chainBySlug.get('bnb')!, own = '0x' + 'be'.repeat(20)
  const [t] = takePools(c, pools(own))
  assert.equal(t!.price, 2.5); assert.equal(t!.decimals, 9); assert.equal(t!.mcap, 1_000_000); assert.equal(t!.source, 'api')
  takePools(c, pools(own, { pool: '0xother', price: '9', liquidity: '10' })); assert.equal(t!.price, 2.5, 'a small second pool does not set the price')
  const mine = plainToken({ price: 1, price_at: now() }), x = chainBySlug.get('xlayer')!
  takePools(x, pools(mine.address)); assert.equal(mine.price, 1)
  setToken(mine, { price_at: now() - 3600 }); takePools(x, pools(mine.address, { price: '3' })); assert.equal(mine.price, 3, 'when our own reading stands still it fills in')
  assert.deepEqual(takePools(c, null), []); assert.deepEqual(takePools(c, { data: [{ attributes: {}, relationships: {} }] }), [])
})
const str = (s: string) => { const n = Buffer.alloc(4); n.writeUInt32LE(Buffer.byteLength(s)); return Buffer.concat([n, Buffer.from(s)]) }
const key = (n: number) => Buffer.alloc(32, n)
const create = Buffer.concat([Buffer.from('1b72a94ddeeb6376', 'hex'), str('Lantern'), str('LNTN'), str('https://x/y.json'), key(1), key(2), key(3), key(4), Buffer.alloc(74), Buffer.alloc(32)]).toString('base64')
test('Pump.fun: a new coin is read from its record, a simulated transaction is not', () => {
  const r = readCreate(create)!
  assert.deepEqual([r.name, r.symbol, r.mint, r.creator, r.quote], ['Lantern', 'LNTN', encode58(key(1)), encode58(key(4)), null])
  assert.equal(readCreate('AAAA'), null); assert.equal(readCreate(Buffer.concat([Buffer.from('1b72a94ddeeb6376', 'hex'), Buffer.alloc(200, 255)]).toString('base64')), null)
  const s = new SolanaReader(chainBySlug.get('solana')!), pump = s.chain.launchpads.pump!.program
  const m = (signature: string) => ({ params: { result: { value: { err: null, signature, logs: [`Program ${pump} invoke [1]`, 'Program data: ' + create] } } } })
  s.message(m('1'.repeat(64))); assert.equal(getToken(SOLANA, encode58(key(1))), undefined, 'cheat 31: simulated')
  s.message(m('5abc')); const t = getToken(SOLANA, encode58(key(1)))!
  assert.equal(t.name, 'Lantern'); assert.equal(t.pad_state, 'curve')
  const c = Buffer.alloc(81); c.writeBigUInt64LE(1_000_000_000_000_000n, 8); c.writeBigUInt64LE(30_000_000_000n, 16); c.writeBigUInt64LE(396_550_000_000_000n, 24); c.writeBigUInt64LE(5_000_000_000n, 32)
  s.native = 200; assert.ok(s.curve(t, readCurve(c.toString('base64'))!, now()))
  assert.ok(Math.abs(t.price! - 6e-6) < 1e-12); assert.equal(Math.round(t.pad_progress!), 50); assert.equal(t.liquidity, 2000)
})
test('a node that fails is left alone for a while and the next one answers', async () => {
  const seen: string[] = []
  web.set('http://one/', () => { seen.push('one'); return new Response('busy', { status: 429 }) }); web.set('http://two/', (_u, i) => { seen.push('two'); return Response.json({ jsonrpc: '2.0', id: JSON.parse(i.body).id, result: '0x10' }) })
  const r = new Rpc('test', [{ url: 'http://one/', rps: 1000 }, { url: 'http://two/', rps: 1000 }])
  assert.equal(await r.blockNumber(), 16); assert.equal(await r.blockNumber(), 16)
  assert.deepEqual(seen, ['one', 'two', 'two'])
})
test('a revert is an answer, a dead chain is an error', async () => {
  answers.set('eth_call', () => { throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x1234' }) })
  const { rpcFor } = await import('../src/chain/rpc.ts'), r = rpcFor(chainBySlug.get('xlayer')!)
  await assert.rejects(r.call('eth_call', [{}, 'latest']), (e: any) => e instanceof RpcError && e.data === '0x1234')
  setDown(true); await assert.rejects(r.call('eth_chainId'), /X Layer/); setDown(false); answers.delete('eth_call')
})
test('a Solana transaction is put together the way the chain reads it', () => {
  const me = encode58(key(7)), a = encode58(key(8)), b2 = encode58(key(9)), prog = encode58(key(10)), look = encode58(key(11)), hash = encode58(key(12))
  const m = message([{ programId: prog, data: 'beef', keys: [{ pubkey: me, isSigner: true, isWritable: true }, { pubkey: a, isSigner: false, isWritable: false }, { pubkey: b2, isSigner: false, isWritable: true }] }], me, hash, [{ key: look, addresses: [encode58(key(1)), b2] }])
  let o = 0
  const take = (n: number) => m.subarray(o, (o += n))
  assert.deepEqual([...take(4)], [0x80, 1, 0, 2]); assert.equal(take(1)[0], 3)
  assert.deepEqual([encode58(take(32)), encode58(take(32)), encode58(take(32))], [me, a, prog]); assert.equal(encode58(take(32)), hash)
  assert.deepEqual([...take(1 + 1 + 1 + 3 + 1 + 2)], [1, 2, 3, 0, 1, 3, 2, 0xbe, 0xef]); assert.equal(take(1)[0], 1); assert.equal(encode58(take(32)), look); assert.deepEqual([...take(3)], [1, 1, 0]); assert.equal(o, m.length)
  assert.ok(decode58(me))
})
void addPool; void give; void makeToken; void travel; void config

test('what a list said about a pool gives way to what the pool says itself', () => {
  const t = addToken({ chain: 196, address: '0x' + 'e7'.repeat(20), name: 'Late', symbol: 'LATE', source: 'api' }), key = '0x' + '07'.repeat(20)
  const listed = addPool({ chain: 196, key, kind: 'api', dex: 'Listed', token: t.id, token0: t.address, token1: '0xusd', base0: 1, quote: '0xusd' })
  const real = addPool({ chain: 196, key, kind: 'v3', dex: 'Uniswap V3', token: t.id, token0: '0xusd', token1: t.address, base0: 0, quote: '0xusd', fee: 500, spacing: 10 })
  assert.equal(real.id, listed.id)
  assert.equal(poolById(real.id)!.kind, 'v3')
  assert.equal(poolById(real.id)!.base0, 0)
  assert.equal(addPool({ chain: 196, key, kind: 'api', token0: t.address, base0: 1 }).kind, 'v3', 'and never the other way round')
})

test('a share of the biggest holders above 100 percent is not shown', () => {
  assert.equal(shareOf('297.4'), null)
  assert.equal(shareOf('-1'), null)
  assert.equal(shareOf(null), null)
  assert.equal(shareOf('41.5'), 41.5)
})
