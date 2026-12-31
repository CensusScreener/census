import { BURNER, burnLog, contracts, give, head, makeToken, now, OKB, person, setDown, signed, SUPPLY, travel, type Person } from './lib/setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/db.ts'
import { config } from '../src/config.ts'
import { BurnReader } from '../src/burn/indexer.ts'
import { devTransfer, devOf } from '../src/token/dev.ts'
import { applyTransfer, balanceOf } from '../src/token/ledger.ts'
import { closeRounds, mayReopen, maybeRelease, recall, reopen, roundOf, rounds, stand, standings, vote, watchPages } from '../src/page/takeover.ts'
import { edit, pageOf, roleOf } from '../src/page/pages.ts'
import { historyOf } from '../src/page/history.ts'
import type { Token } from '../src/market/store.ts'

db.setMeta('price:' + BURNER, OKB.toString())
const reader = new BurnReader(() => 90)
const v = config.vote
let n = 1000
function sell(t: Token, dev: Person, amount: bigint) {
  const pool = '0x' + 'f1'.repeat(20)
  contracts.add(pool)
  applyTransfer(t, dev.address, pool, amount)
  devTransfer(t, { from: dev.address, to: pool, amount, tx: '0x' + (++n).toString(16).padStart(64, 'a'), block: n, idx: n, ts: now(), sale: true })
  give(t.address, dev.address, balanceOf(t.id, dev.address))
}
/** A paid page whose developer has just sold everything, with `n` holders who had the token for long. */
async function released(count = 12, x: { share?: bigint } = {}) {
  const { t, dev } = await makeToken()
  await reader.take(burnLog({ kind: 1, chain: t.chain, token: t.address, sender: dev.address, okb: OKB }))
  const holders = Array.from({ length: count }, () => { const h = person(); give(t.address, h.address, x.share ?? SUPPLY / 1000n, 5); return h })
  sell(t, dev, BigInt(devOf(t.id)!.held))
  return { t, dev, holders }
}
const say = { stand: async (t: Token, p: Person, words = 'I read every question here since the start.') => { const s = await signed(p, 'stand', t, { words }); await stand(t, s.a, s.sig) }, vote: async (t: Token, p: Person, choice: string) => { const s = await signed(p, 'vote', t, { choice }); await vote(t, s.a, s.sig) } }
const wait = async () => { travel(config.takeover.confirmSeconds + 5); await watchPages() }

test('the page is released an hour after the last sale, with the sales as evidence, and a vote opens', async () => {
  const { t, dev } = await released()
  await watchPages()
  assert.equal(pageOf(t.chain, t.address).released_at, null, 'not in the first hour')
  await wait()
  const p = pageOf(t.chain, t.address)
  assert.ok(p.released_at); assert.equal(p.run_by, 'none')
  const line = historyOf(t.chain, t.address).find(h => h.kind === 'released')!
  assert.match(line.text, /^The developer sold everything\. It held 5% of the token at most and sold in 1 sale we saw\. The page passes to the holders\.$/)
  assert.equal(JSON.parse(line.data!).sales.length, 1)
  assert.equal(roundOf(t.chain, t.address)!.state, 'open')
  assert.equal(roleOf(t, dev.address), null)
  const s = await signed(dev, 'edit', t, { text: 'Still mine.' })
  assert.throws(() => edit(t, s.a, s.sig, s.message), /sold everything/)
})
test('cheat 14: the chain decides, not our own count: a developer who still holds is not released', async () => {
  const { t, dev } = await released()
  give(t.address, dev.address, SUPPLY / 20n)
  await wait()
  assert.equal(pageOf(t.chain, t.address).released_at, null)
  assert.equal(devOf(t.id)!.state, 'holds')
})
test('a chain that does not answer releases nothing', async () => {
  const { t } = await released()
  setDown(true); travel(config.takeover.confirmSeconds + 5)
  const w = watchPages(); await w; setDown(false)
  assert.equal(pageOf(t.chain, t.address).released_at, null)
})
test('holders vote and the winner runs the page', async () => {
  const { t, holders } = await released()
  await wait()
  await say.stand(t, holders[0]!); await say.stand(t, holders[1]!)
  for (const h of holders) await say.vote(t, h, holders[h === holders[2] || h === holders[1] ? 1 : 0]!.address)
  travel(v.hours * 3600); await closeRounds()
  const p = pageOf(t.chain, t.address)
  assert.equal(p.runner, holders[0]!.address); assert.equal(p.run_by, 'holder')
  assert.equal(roleOf(t, holders[0]!.address), 'runner')
  const s = await signed(holders[0]!, 'edit', t, { text: 'Run by the holders now.' }); edit(t, s.a, s.sig, s.message)
  assert.match(historyOf(t.chain, t.address)[0]!.text, /The runner changed the page/)
  assert.match(historyOf(t.chain, t.address).find(h => h.kind === 'runner')!.text, /chosen by 10 of 12 wallets/)
})
test('cheat 15: tokens moved to a second wallet cannot vote twice', async () => {
  const { t, holders } = await released()
  await wait()
  await say.stand(t, holders[0]!); await say.vote(t, holders[0]!, holders[0]!.address)
  travel(60)
  const second = person(); give(t.address, second.address, SUPPLY / 1000n); give(t.address, holders[0]!.address, 0n)
  await assert.rejects(say.vote(t, second, holders[0]!.address), /when the page was released/)
})
test('cheat 16: tokens bought or handed out in the hours before the release do not vote', async () => {
  const { t, dev } = await makeToken(), late = person(), old = person()
  await reader.take(burnLog({ kind: 1, chain: t.chain, token: t.address, sender: dev.address, okb: OKB }))
  give(t.address, old.address, SUPPLY / 1000n, 5); give(t.address, late.address, SUPPLY / 100n)
  sell(t, dev, BigInt(devOf(t.id)!.held)); await wait()
  await say.stand(t, old)
  await assert.rejects(say.vote(t, late, old.address), /and before that/)
})
test('cheat 17: one huge wallet does not decide alone', async () => {
  const { t, holders } = await released(11), whale = person()
  give(t.address, whale.address, SUPPLY / 3n, 5)
  await wait()
  await say.stand(t, whale); await say.stand(t, holders[0]!)
  await say.vote(t, whale, whale.address)
  for (const h of holders) await say.vote(t, h, holders[0]!.address)
  const s = standings(roundOf(t.chain, t.address)!.id)
  assert.equal(s.list[0]!.weight, (SUPPLY * 11n) / 1000n); assert.equal(s.list[1]!.weight, SUPPLY / 100n, 'capped at 1% of the supply')
  travel(v.hours * 3600); await closeRounds()
  assert.equal(pageOf(t.chain, t.address).runner, holders[0]!.address)
})
test('a whale with four helpers does not reach five wallets behind one name', async () => {
  const { t, holders } = await released(6), whale = person()
  give(t.address, whale.address, SUPPLY / 3n, 5)
  await wait()
  await say.stand(t, whale); await say.stand(t, holders[0]!)
  await say.vote(t, whale, whale.address)
  for (const h of holders.slice(0, 3)) await say.vote(t, h, whale.address)
  for (const h of holders.slice(3)) await say.vote(t, h, holders[0]!.address)
  travel(v.hours * 3600); await closeRounds()
  assert.equal(pageOf(t.chain, t.address).runner, null)
  assert.match(roundOf(t.chain, t.address)!.note!, /7 wallets voted, 10 are needed/)
})
test('cheat 18: the developer, his other wallets, pools and contracts have no vote', async () => {
  const { t, dev, holders } = await released()
  await wait(); await say.stand(t, holders[0]!)
  await assert.rejects(say.vote(t, dev, holders[0]!.address), /no vote here/)
  await assert.rejects(say.stand(t, dev), /no vote here/)
  const c = person(); contracts.add(c.address); give(t.address, c.address, SUPPLY / 100n, 5)
  await assert.rejects(say.vote(t, c, holders[0]!.address), /contracts do not vote/)
})
test('changing a vote replaces it, voting for somebody who does not stand is refused, standing ends in time', async () => {
  const { t, holders } = await released()
  await wait()
  await say.stand(t, holders[0]!); await say.stand(t, holders[1]!)
  await say.vote(t, holders[2]!, holders[0]!.address); await say.vote(t, holders[2]!, holders[1]!.address)
  const s = standings(roundOf(t.chain, t.address)!.id)
  assert.equal(s.wallets, 1); assert.equal(s.list[0]!.wallet, holders[1]!.address)
  await assert.rejects(say.vote(t, holders[3]!, holders[4]!.address), /not standing/)
  travel(v.standHours * 3600 + 5)
  await assert.rejects(say.stand(t, holders[4]!), /time to stand is over/)
  await say.vote(t, holders[4]!, holders[1]!.address)
  travel((v.hours - v.standHours) * 3600)
  await assert.rejects(say.vote(t, holders[5]!, holders[1]!.address), /no vote open/)
})
test('nobody stands: the page stays without a runner, readable, and holders can open the next vote later', async () => {
  const { t, dev, holders } = await released()
  await wait(); travel(v.hours * 3600); await closeRounds()
  assert.match(roundOf(t.chain, t.address)!.note!, /Nobody stood/)
  assert.equal(pageOf(t.chain, t.address).run_by, 'none')
  assert.match(mayReopen(t)!, /7 days after/)
  travel(v.retryDays * 86400 + 5)
  assert.equal(mayReopen(t), null)
  await assert.rejects(reopen(t, (await signed(person(), 'reopen', t, {})).a), /Only wallets that hold/)
  await assert.rejects(reopen(t, (await signed(dev, 'reopen', t, {})).a), /no vote here/)
  await reopen(t, (await signed(holders[0]!, 'reopen', t, {})).a)
  assert.equal(rounds(t.chain, t.address).length, 2)
})
test('cheat 19: a runner who sells out loses the page like the developer did', async () => {
  const { t, holders } = await released()
  await wait(); await say.stand(t, holders[0]!)
  for (const h of holders) await say.vote(t, h, holders[0]!.address)
  travel(v.hours * 3600); await closeRounds()
  await watchPages(); assert.equal(pageOf(t.chain, t.address).runner, holders[0]!.address)
  travel(10); give(t.address, holders[0]!.address, 0n)
  await watchPages(); assert.equal(pageOf(t.chain, t.address).runner, holders[0]!.address, 'not at the first look')
  travel(config.takeover.confirmSeconds + 5); await watchPages()
  assert.equal(pageOf(t.chain, t.address).runner, null)
  assert.equal(roundOf(t.chain, t.address)!.why, 'runner')
})
test('ten holders can ask for a new vote after a month; the runner stays until it is decided', async () => {
  const { t, holders } = await released()
  await wait(); await say.stand(t, holders[0]!)
  for (const h of holders) await say.vote(t, h, holders[0]!.address)
  travel(v.hours * 3600); await closeRounds()
  const ask = async (p: Person) => { const s = await signed(p, 'recall', t, {}); await recall(t, s.a, s.sig) }
  await assert.rejects(ask(holders[1]!), /30 days/)
  travel(v.recallDays * 86400 + 5)
  await assert.rejects(ask(person()), /less than/)
  for (const h of holders.slice(1, 10)) await ask(h)
  assert.equal(roundOf(t.chain, t.address)!.state, 'won')
  await ask(holders[10]!)
  assert.equal(roundOf(t.chain, t.address)!.why, 'recall')
  assert.equal(pageOf(t.chain, t.address).runner, holders[0]!.address)
})
test('cheat 20: on a chain without old balances, tokens handed on after voting take the vote along', async () => {
  const { t, dev } = await makeToken({ chain: 56 })
  await reader.take(burnLog({ kind: 1, chain: 56, token: t.address, sender: dev.address, okb: OKB }))
  const holders = Array.from({ length: 12 }, () => { const h = person(); give(t.address, h.address, SUPPLY / 1000n, 5); return h })
  sell(t, dev, BigInt(devOf(t.id)!.held)); await wait()
  assert.equal(roundOf(56, t.address)!.block, null)
  await say.stand(t, holders[0]!)
  for (const h of holders) await say.vote(t, h, holders[0]!.address)
  travel(10); for (const h of holders.slice(0, 8)) give(t.address, h.address, 0n)
  travel(v.hours * 3600); await closeRounds()
  assert.equal(standings(roundOf(56, t.address)!.id).weight, (SUPPLY * 4n) / 1000n)
})
test('a page paid for a token whose developer sold out long ago passes to the holders at once', async () => {
  const { t, dev } = await makeToken()
  sell(t, dev, BigInt(devOf(t.id)!.held)); travel(10 * 86400)
  assert.equal(await maybeRelease({ ...t } as Token), true)
  await reader.take(burnLog({ kind: 1, chain: t.chain, token: t.address, sender: person().address, okb: OKB }))
  assert.ok(pageOf(t.chain, t.address).on_at); assert.ok(pageOf(t.chain, t.address).released_at)
  assert.equal(rounds(t.chain, t.address).length, 1)
})
void head
