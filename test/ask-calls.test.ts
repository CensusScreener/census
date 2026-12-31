import { BURNER, BURNER2, COIN, answers, burnLog, contracts, give, head, makeToken, now, OKB, person, signed, SUPPLY, timeOf, travel, web, type Person } from './lib/setup.ts'
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeFunctionData, encodeErrorResult, encodeFunctionResult, type Abi } from 'viem'
import { db } from '../src/db.ts'
import { config, SOLANA } from '../src/config.ts'
import { BurnReader } from '../src/burn/indexer.ts'
import { draft, prepare } from '../src/burn/quote.ts'
import { fromChain } from '../src/burn/relay.ts'
import { answer, questions, readQuestion } from '../src/page/ask.ts'
import { bookCall, callsBy, callsOn, ranking, recordOf, returnAt, settleCalls, whyNot, type Call } from '../src/page/calls.ts'
import { review, report } from '../src/page/pages.ts'
import { setToken, type Token } from '../src/market/store.ts'
import { messageFor } from '../src/auth/messages.ts'
import burner from '../src/burn/burner.json' with { type: 'json' }

const abi = burner.abi as Abi
let reader: BurnReader
before(() => { reader = new BurnReader(() => 90) })
db.setMeta('price:' + BURNER, OKB.toString())
const PRICE = (OKB * 2n) / 100n
const refs = new Map<string, bigint>()
let missing = OKB, fail: `0x${string}` | null = null, last: any = null
answers.set(BURNER, ([p]: any) => {
  const f = decodeFunctionData({ abi, data: p.data }) as any
  const back = (functionName: string, result: any) => encodeFunctionResult({ abi, functionName, result } as any)
  if (f.functionName === 'burn') { if (fail) throw Object.assign(new Error('execution reverted'), { code: 3, data: fail }); last = { o: f.args[0], value: BigInt(p.value), from: p.from }; return back('burn', [1n, last.value * 1000n]) }
  if (f.functionName === 'missing') return back('missing', missing)
  if (f.functionName === 'pagePrice') return back('pagePrice', OKB)
  if (f.functionName === 'questionPrice' || f.functionName === 'callPrice') return back(f.functionName, PRICE)
  if (f.functionName === 'census') return back('census', COIN)
  return undefined
})
const ask = async (t: Token, p: Person, text: string, sender = p) => {
  const ref = await draft(t, { kind: 'question', payer: p.address, payerChain: 196, text })
  await reader.take(burnLog({ kind: 2, chain: t.chain, token: t.address, sender: sender.address, payer: p.address, ref, okb: PRICE }))
  return ref
}
const reply = async (t: Token, p: Person, text: string, q = questions(t.chain, t.address)[0]!) => { const s = await signed(p, 'answer', t, { id: q.id, question: q.body, text }); answer(t, s.a, s.sig, s.message) }

test('a question shows as soon as its burn is on the chain, and only the developer answers', async () => {
  const { t, dev } = await makeToken(), p = person()
  await draft(t, { kind: 'question', payer: p.address, payerChain: 196, text: 'Never paid, so never shown?' })
  assert.equal(questions(t.chain, t.address).length, 0)
  await ask(t, p, 'Will the liquidity stay locked after March?')
  const q = questions(t.chain, t.address)[0]!
  assert.equal(q.asker, p.address); assert.equal(q.answer, null)
  await assert.rejects(reply(t, p, 'Yes, trust me on that.'), /Only the developer/)
  await reply(t, dev, 'Yes. We extend it before it ends.')
  const a = questions(t.chain, t.address)[0]!
  assert.equal(a.answer_by, dev.address); assert.ok(a.answer_message!.includes('Question: Will the liquidity stay locked after March?')); assert.ok(a.answer_sig)
  await reply(t, dev, 'Yes. We extend it a week before it ends.')
  travel(1000)
  await assert.rejects(reply(t, dev, 'No.'), /fifteen minutes/)
})
test('cheat 23: an answer cannot be moved under another question', async () => {
  const { t, dev } = await makeToken(), p = person()
  await ask(t, p, 'Did you sell yesterday evening?')
  const q = questions(t.chain, t.address)[0]!
  const s = await signed(dev, 'answer', t, { id: q.id, question: 'Are you well?', text: 'Yes, of course.' })
  assert.throws(() => answer(t, s.a, s.sig, s.message), /not the one on the page/)
})
test('cheat 24: putting a question into another person\'s mouth does not work', async () => {
  const { t } = await makeToken(), victim = person(), evil = person()
  await ask(t, victim, 'I am a thief, ask me anything about it?', evil)
  assert.equal(questions(t.chain, t.address).length, 0)
})
test('questions are read before anything is paid', async () => {
  const { t } = await makeToken(), p = person()
  for (const [text, why] of [['short', /at least 10/], ['x y '.repeat(100), /at most/], ['Join our telegram for the answer', /other chats/]] as const) await assert.rejects(draft(t, { kind: 'question', payer: p.address, payerChain: 196, text }), why)
  assert.equal(readQuestion('  two\nlines are one  '), 'two lines are one')
})
test('a removed question leaves its place and the reason, and cannot be answered', async () => {
  const { t, dev } = await makeToken(), p = person()
  await ask(t, p, 'Something that has to go, or not?')
  const q = questions(t.chain, t.address)[0]!
  const s = await signed(p, 'report', t, { what: 'question', target: String(q.id), reason: 'abuse' }); await report(t, s.a, s.sig)
  review(t.chain, t.address, String(q.id), 'removed', 'it names a private person')
  assert.equal(questions(t.chain, t.address)[0]!.removed, 'it names a private person')
  await assert.rejects(reply(t, dev, 'An answer to it.'), /not here/)
})

// ---------------------------------------------------------------- calls
/** A straight line of prices as five minute candles. */
function prices(t: Token, from: number, to: number, f: (ts: number) => number) { for (let x = from - (from % 300); x <= to; x += 300) { const p = f(x); db.run('INSERT OR REPLACE INTO candles(token,step,t,o,h,l,c,v) VALUES(?,300,?,?,?,?,?,1)', t.id, x, p, p, p, p) } }
const call = async (t: Token, p: Person) => { const ref = await draft(t, { kind: 'call', payer: p.address, payerChain: 196 }); await reader.take(burnLog({ kind: 3, chain: t.chain, token: t.address, sender: p.address, ref, okb: PRICE })) }

test('a call saves price, time and liquidity, and is measured after a day and after a week', async () => {
  const { t } = await makeToken(), p = person(), at = now()
  prices(t, at - 7200, at, () => 0.01); prices(t, at + 300, at + 86400 * 8, x => (x < at + 2 * 86400 ? 0.015 : 0.012))
  await call(t, p)
  const c = callsOn(t.chain, t.address)[0]!
  assert.equal(c.entry, 0.01); assert.equal(c.liquidity, 50_000); assert.equal(c.void, null)
  assert.equal(await settleCalls(), 0)
  travel(86400 + 60); await settleCalls()
  assert.ok(Math.abs(callsBy(p.address)[0]!.r1! - 50) < 0.01); assert.equal(callsBy(p.address)[0]!.result, null)
  travel(6 * 86400); await settleCalls()
  assert.ok(Math.abs(callsBy(p.address)[0]!.result! - 35) < 0.01, 'the middle of plus 50 and plus 20')
})
test('cheat 25: calling after the jump, or into a dip one made oneself, gets the worse price', async () => {
  const { t } = await makeToken(), p = person(), at = now()
  prices(t, at - 7200, at - 600, () => 0.02); prices(t, at - 599, at, () => 0.01)
  await call(t, p)
  assert.ok(callsOn(t.chain, t.address)[0]!.entry! > 0.015)
})
test('cheat 26: dead pools, brand new tokens and tokens with a handful of holders do not count', async () => {
  const { t } = await makeToken(), p = person().address
  assert.equal(whyNot(t, p), null)
  assert.match(whyNot({ ...t, liquidity: 900 }, p)!, /Calls count from \$5\.0k of liquidity/)
  assert.match(whyNot({ ...t, created_at: now() - 600 }, p)!, /1 hour old/)
  assert.match(whyNot({ ...t, holders: 4 }, p)!, /30 holders/)
  assert.match(whyNot({ ...t, price: null }, p)!, /no price/)
  assert.match(whyNot({ ...t, price_at: now() - 86400 }, p)!, /not traded/)
})
test('cheat 27: a pump one cannot sell into is no gain, a drained pool is a full loss', () => {
  const c = { entry: 1, liquidity: 10_000 } as Call
  assert.equal(returnAt(c, 9, 10_000), 300, 'capped')
  assert.equal(returnAt(c, 9, 4000), 0, 'the liquidity left')
  assert.equal(returnAt(c, 9, 100), -100)
  assert.equal(returnAt(c, 0.4, 9000), -60)
})
test('cheat 28: calling the same token again and again, or one\'s own, builds no record', async () => {
  const { t, dev } = await makeToken(), p = person()
  await call(t, p)
  await assert.rejects(call(t, p), /in the last 24 hours/)
  bookCall(t, { ref: 'again', caller: p.address, tx: '0x1', block: 1, at: now() })
  assert.match(callsBy(p.address)[0]!.void!, /in the last 24 hours/, 'burned past the site: it stays visible and does not count')
  await call(t, dev)
  assert.equal(callsBy(dev.address)[0]!.own, 1)
  db.run('UPDATE calls SET result=300 WHERE caller=?', dev.address)
  assert.equal(recordOf(dev.address).settled, 0)
})
test('cheat 29: one lucky wallet out of many does not lead, and bad calls stay in the record', () => {
  const put = (w: string, results: number[]) => results.forEach((r, i) => db.run("INSERT INTO calls(chain,token,ref,caller,tx,block,at,entry,liquidity,r1,r2,result) VALUES(196,?,?,?,'0x',1,1,1,1,?,?,?)", '0x' + (i % 4), w + i, w, r, r, r))
  put('0xlucky', [300]); put('0xsteady', [20, 30, -10, 25, 15, 20, 30, -5]); put('0xspray', [300, -90, -80, -95, -60, -70, -90])
  const list = ranking()
  assert.equal(list[0]!.caller, '0xsteady')
  const lucky = list.find(c => c.caller === '0xlucky')!, spray = list.find(c => c.caller === '0xspray')!
  assert.equal(lucky.ranked, false); assert.ok(spray.ranked && spray.score < 0); assert.equal(spray.worst, -95)
})

// ---------------------------------------------------------------- preparing a burn
test('a burn is tried first, and the least it may bring is set from that try', async () => {
  const { t } = await makeToken(), p = person()
  const r = await prepare(t, { kind: 'page', sender: p.address, ref: '' })
  assert.equal(r.okb, '1'); assert.equal(r.burned, '1,000'); assert.equal(r.least, '970'); assert.equal(r.to, BURNER); assert.equal(r.chainId, 196)
  const o = (decodeFunctionData({ abi, data: r.data as any }) as any).args[0]
  assert.equal(o.minOut, 970n * OKB); assert.equal(BigInt(o.token), BigInt(t.address)); assert.ok(Number(o.deadline) - now() <= 600)
})
test('a part never pays too much and never leaves a crumb', async () => {
  const { t } = await makeToken(), p = person(), go = (amount?: string) => prepare(t, { kind: 'page', sender: p.address, ref: '', amount })
  assert.equal((await go('0.3')).okb, '0.3')
  missing = (OKB * 4n) / 10n
  assert.equal((await go('5')).okb, '0.4')
  assert.equal((await go('0.395')).okb, '0.4', 'the last 0.005 could not be paid alone')
  await assert.rejects(go('0.001'), /smallest part/); await assert.rejects(go('-1'), /plain number/); await assert.rejects(go('1e3'), /plain number/)
  missing = 0n; await assert.rejects(go(), /already paid/); missing = OKB
})
test('what the contract refuses is said in plain words', async () => {
  const { t } = await makeToken(), p = person()
  fail = encodeErrorResult({ abi, errorName: 'TooLittle', args: [1n, 2n] })
  await assert.rejects(prepare(t, { kind: 'call', sender: p.address, ref: '' }), /price moved too far/)
  fail = encodeErrorResult({ abi, errorName: 'AlreadyPaid', args: [] })
  await assert.rejects(prepare(t, { kind: 'page', sender: p.address, ref: '' }), /already paid/)
  fail = null
})
test('paying from another chain needs a signature first, and names the person, not the carrier', async () => {
  const { t } = await makeToken(), p = person(), carrier = '0x' + '77'.repeat(20)
  await assert.rejects(draft(t, { kind: 'page', payer: p.address, payerChain: 8453 }), /sign first/)
  const time = now(), a = { action: 'pay' as const, chain: t.chain, token: t.address, wallet: p.address, time, data: { kind: 'page', text: '', from: 8453 } }
  const ref = await draft(t, { kind: 'page', payer: p.address, payerChain: 8453, time, signature: await p.sign(messageFor(a)) })
  const q = await prepare(t, { kind: 'page', sender: carrier, ref, payer: p.address, refundTo: p.address, exact: true })
  const o = (decodeFunctionData({ abi, data: q.data as any }) as any).args[0]
  assert.equal(o.exact, true); assert.equal(BigInt(o.payer), BigInt(p.address)); assert.equal(o.refundTo.toLowerCase(), p.address)
  await reader.take(burnLog({ kind: 1, chain: t.chain, token: t.address, sender: carrier, payer: p.address, ref, okb: OKB }))
  const b = db.get('SELECT * FROM burns WHERE ref=?', ref)!
  assert.equal(b.proven, 1); assert.equal(b.payer, p.address); assert.equal(b.payer_chain, 8453)
})
test('Relay: one step is passed on, more than one is refused, silence is explained', async () => {
  const { t } = await makeToken(), p = person(), q = await prepare(t, { kind: 'page', sender: p.address, ref: '' })
  const step = { kind: 'transaction', requestId: 'r', items: [{ data: { to: '0x' + '99'.repeat(20), data: '0x01', value: '5', chainId: 8453 } }] }
  let body: any, reply: any = { steps: [step], details: { currencyIn: { amount: '30000000000000000', amountUsd: '92', currency: { decimals: 18, symbol: 'ETH' } }, timeEstimate: 3 } }
  web.set('https://api.relay.link', (_u, i) => { body = JSON.parse(i.body); return Response.json(reply) })
  const r = await fromChain(q, 8453, p.address)
  assert.equal(r.pays, '0.03'); assert.equal(r.tx!.value, '0x5'); assert.equal(body.txs[0].to, BURNER); assert.equal(body.tradeType, 'EXACT_OUTPUT'); assert.equal(body.amount, OKB.toString())
  reply = { steps: [step, step] }; await assert.rejects(fromChain(q, 8453, p.address), /more than one step/)
  reply = { steps: [{ ...step, items: [{ data: { ...step.items[0]!.data, chainId: 1 } }] }] }; await assert.rejects(fromChain(q, 8453, p.address), /another chain/)
  web.set('https://api.relay.link', () => new Response('{}', { status: 429 })); await assert.rejects(fromChain(q, 8453, p.address), /busy/)
  await assert.rejects(fromChain(q, SOLANA, p.address), /does not belong/); await assert.rejects(fromChain(q, 196, p.address), /not possible/)
})
void BURNER2; void contracts; void give; void head; void timeOf; void SUPPLY; void config; void last; void refs
