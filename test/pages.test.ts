import { BURNER, BURNER2, burnLog, contracts, give, head, makeToken, now, OKB, person, signed, SUPPLY, travel, answers, logs, supplies, type Person } from './lib/setup.ts'
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/db.ts'
import { config } from '../src/config.ts'
import { BurnReader, burnByTx, totals } from '../src/burn/indexer.ts'
import { acceptLink, closeProposals, edit, hiddenTargets, judge, labelFor, link, liveRow, maySuggest, openProposal, pageOf, paidBy, propose, report, review, roleOf, shown } from '../src/page/pages.ts'
import { historyOf } from '../src/page/history.ts'
import { getToken, setToken, type Token } from '../src/market/store.ts'

config.coin.burners.push({ address: BURNER2, fromBlock: 1 })
db.setMeta('price:' + BURNER, OKB.toString()); db.setMeta('price:' + BURNER2, (2n * OKB).toString())
let reader: BurnReader
before(() => { reader = new BurnReader(() => 90) })
const burn = (t: Token, p: Person | string, okb: bigint, more: any = {}) => reader.take(burnLog({ kind: 1, chain: t.chain, token: t.address, sender: typeof p === 'string' ? p : p.address, okb, ...more }))
const LINKS = [{ kind: 'Website', url: 'https://quillmoth.org/' }]
const write = async (t: Token, p: Person, text = 'A reading club that prints books.', links: any[] = LINKS) => { const s = await signed(p, 'edit', t, { name: t.name, text, links, logo: null, banner: null }); edit(t, s.a, s.sig, s.message) }

test('a page paid by its developer comes on at once and says "Dev paid"', async () => {
  const { t, dev } = await makeToken()
  assert.equal(shown(t), null)
  await write(t, dev)
  assert.equal(shown(t), null, 'written, but not paid: nothing to see yet')
  await burn(t, dev, OKB)
  const p = pageOf(t.chain, t.address)
  assert.equal(p.label, 'dev'); assert.ok(p.on_at); assert.equal(getToken(t.chain, t.address)!.page, 1)
  assert.equal(shown(t)!.content.text, 'A reading club that prints books.')
})
test('many wallets pay together, every part is on record, and the page says "Holders paid"', async () => {
  const { t } = await makeToken(), people = [person(), person(), person()]
  for (const p of people) give(t.address, p.address, SUPPLY / 1000n, 5)
  await burn(t, people[0]!, (OKB * 3n) / 10n); await burn(t, people[1]!, (OKB * 5n) / 10n)
  assert.equal(pageOf(t.chain, t.address).on_at, null)
  assert.equal(pageOf(t.chain, t.address).okb, ((OKB * 8n) / 10n).toString())
  await burn(t, people[2]!, (OKB * 2n) / 10n)
  assert.equal(pageOf(t.chain, t.address).label, 'holders')
  assert.deepEqual(paidBy(t.chain, t.address).map(x => x.payer), people.map(p => p.address))
  assert.equal(historyOf(t.chain, t.address).filter(h => h.kind === 'part').length, 3)
})
test('strangers who pay are neither the developer nor holders', async () => {
  const { t } = await makeToken()
  await burn(t, person(), OKB)
  assert.equal(pageOf(t.chain, t.address).label, 'community')
})
test('cheat 6: writing the developer into somebody else\'s payment does not make it "Dev paid"', async () => {
  const { t, dev } = await makeToken()
  await burn(t, person(), OKB, { payer: dev.address })
  assert.equal(pageOf(t.chain, t.address).label, 'community')
  assert.equal(paidBy(t.chain, t.address)[0]!.proven, 0)
})
test('cheat 7: one part from the developer does not turn a page of others into "Dev paid"', async () => {
  const { t, dev } = await makeToken(), h = person()
  give(t.address, h.address, SUPPLY / 1000n, 5)
  await burn(t, dev, OKB / 100n); await burn(t, h, (OKB * 99n) / 100n)
  assert.equal(pageOf(t.chain, t.address).label, 'holders')
})
test('cheat 8: a burn record from any other contract counts for nothing', async () => {
  const { t } = await makeToken(), l = burnLog({ kind: 1, chain: t.chain, token: t.address, sender: person().address, okb: OKB, contract: '0x' + 'ee'.repeat(20) })
  logs.push(l)
  db.setMeta('burns:' + BURNER, head() - 5); db.setMeta('burns:' + BURNER2, head() - 5)
  travel(5)
  assert.equal(await reader.step(), 0)
  assert.equal(pageOf(t.chain, t.address).on_at, null)
})
test('the same burn is booked once, however often it is read', async () => {
  const { t, dev } = await makeToken(), l = burnLog({ kind: 1, chain: t.chain, token: t.address, sender: dev.address, okb: OKB / 2n })
  assert.equal(await reader.take(l), true); assert.equal(await reader.take(l), false)
  assert.equal(pageOf(t.chain, t.address).okb, (OKB / 2n).toString())
  assert.equal(burnByTx(l.transactionHash).length, 1)
})
test('parts paid to two contracts with different prices are never added up', async () => {
  const { t, dev } = await makeToken()
  await burn(t, dev, OKB / 2n); await burn(t, dev, OKB, { contract: BURNER2 })
  assert.equal(pageOf(t.chain, t.address).on_at, null, 'half of the one and half of the other is not a whole')
  await burn(t, dev, OKB, { contract: BURNER2 })
  assert.ok(pageOf(t.chain, t.address).on_at)
})
test('a burn for a token nobody has seen yet finds the token first', async () => {
  const a = '0x' + 'd7'.repeat(20)
  supplies.set(a, SUPPLY); contracts.add(a)
  await reader.take(burnLog({ kind: 1, chain: 196, token: a, sender: person().address, okb: OKB / 2n }))
  assert.equal(getToken(196, a)!.name, 'Met')
})
test('cheat 9: paying for a page does not give the right to write on it', async () => {
  const { t, dev } = await makeToken(), stranger = person()
  await burn(t, stranger, OKB)
  await assert.rejects(write(t, stranger), /Only the wallet that made this token/)
  await write(t, dev)
  assert.equal(liveRow(t.chain, t.address)!.role, 'dev')
})
test('cheat 10: a scam link put on somebody else\'s token by paying for it needs the holders\' yes', async () => {
  const { t, dev } = await makeToken(), evil = person()
  await burn(t, evil, OKB)
  const s = await signed(evil, 'propose', t, { text: 'The new home of this token.', links: [{ kind: 'Website', url: 'https://new-home.org/' }], logo: null, banner: null })
  await propose(t, s.a, s.sig, s.message)
  assert.equal(shown(t), null, 'a proposal is not shown as the page')
  const id = openProposal(t.chain, t.address)!.id
  // his own empty wallets have no voice
  const j = await signed(evil, 'judge', t, { id, yes: true })
  await assert.rejects(judge(t, j.a, j.sig), /less than 0.01%/)
  // five holders say no, one big holder says yes
  for (let i = 0; i < 6; i++) { const h = person(); give(t.address, h.address, i ? SUPPLY / 400n : SUPPLY / 4n, 5); const v = await signed(h, 'judge', t, { id, yes: i === 0 }); await judge(t, v.a, v.sig) }
  travel(config.proposal.hours * 3600 + 5); closeProposals()
  assert.equal(shown(t), null)
  assert.equal(maySuggest(t, person().address), 'Only somebody who paid a part of this page can propose what it shows.')
  await write(t, dev)
  assert.match(maySuggest(t, evil.address)!, /The developer sets/)
})
test('a proposal the holders like goes live, tokens bought after it was made do not count, and the developer can still take over', async () => {
  const { t, dev } = await makeToken(), payer = person()
  await burn(t, payer, OKB)
  db.setMeta('cursor:196', head())
  const s = await signed(payer, 'propose', t, { text: 'What this token is about.', links: LINKS, logo: null, banner: null })
  await propose(t, s.a, s.sig, s.message)
  const id = openProposal(t.chain, t.address)!.id
  travel(100)
  const late = person(); give(t.address, late.address, SUPPLY / 100n)
  const l = await signed(late, 'judge', t, { id, yes: true })
  await assert.rejects(judge(t, l.a, l.sig), /when the proposal was made/)
  for (let i = 0; i < 5; i++) { const h = person(); give(t.address, h.address, SUPPLY / 500n, 5); const v = await signed(h, 'judge', t, { id, yes: true }); await judge(t, v.a, v.sig) }
  travel(config.proposal.hours * 3600 + 5); closeProposals()
  assert.equal(shown(t)!.row.role, 'payer')
  await write(t, dev, 'The words of the developer.')
  assert.equal(shown(t)!.content.text, 'The words of the developer.')
  assert.match(historyOf(t.chain, t.address)[0]!.text, /The developer changed the page: name, text/)
})
test('cheat 11: naming somebody else\'s wallet as one\'s own needs that wallet\'s signature', async () => {
  const { t, dev } = await makeToken(), second = person()
  const a = await signed(dev, 'link', t, { other: second.address })
  link(t, a.a)
  assert.equal(roleOf(t, second.address), null, 'asked, not yet agreed')
  await assert.rejects(async () => { const x = await signed(person(), 'accept', t, { other: dev.address }); acceptLink(t, x.a) }, /name this wallet first/)
  const b = await signed(second, 'accept', t, { other: dev.address })
  acceptLink(t, b.a)
  assert.equal(roleOf(t, second.address), 'dev')
  await burn(t, second, OKB)
  assert.equal(pageOf(t.chain, t.address).label, 'dev', 'and its payments are the developer\'s')
})
test('cheat 12: a wallet that was only sent tokens cannot speak for the developer', async () => {
  const { t } = await makeToken(), other = person()
  const { addDevWallet } = await import('../src/token/dev.ts')
  addDevWallet(t.id, other.address, 'received', null, 1, now())
  assert.equal(roleOf(t, other.address), null)
  assert.equal(labelFor(t, [{ payer: other.address, okb: '1', held: 1, proven: 1, tx: '', ts: 0, n: 1, contract: '' }]), 'holders')
})
test('cheat 13: reports from empty wallets do nothing; enough holders hide a link for a while, never the numbers', async () => {
  const { t, dev } = await makeToken()
  await burn(t, dev, OKB); await write(t, dev)
  const target = 'https://quillmoth.org/'
  const say = async (p: Person) => { const s = await signed(p, 'report', t, { what: 'link', target, reason: 'scam' }); await report(t, s.a, s.sig) }
  await assert.rejects(say(person()), /can report/)
  const holders = Array.from({ length: 3 }, () => { const h = person(); give(t.address, h.address, SUPPLY / 1000n, 5); return h })
  await say(holders[0]!); await say(holders[1]!)
  assert.equal(hiddenTargets(t.chain, t.address).size, 0)
  travel(1); await say(holders[1]!)
  assert.equal(hiddenTargets(t.chain, t.address).size, 0, 'one wallet counts once')
  await say(holders[2]!)
  assert.equal(shown(t)!.content.links[0]!.hidden, true)
  assert.equal(getToken(t.chain, t.address)!.price, 0.01)
  travel(config.reports.reviewHours * 3600 + 10)
  assert.equal(shown(t)!.content.links[0]!.hidden, false, 'nobody confirmed it, so it is back')
  review(t.chain, t.address, target, 'removed', 'it copies wallets')
  assert.equal(shown(t)!.content.links[0]!.hidden, true)
  assert.match(historyOf(t.chain, t.address)[0]!.text, /taken down after a report: it copies wallets/)
})
test('a report that was looked at and refused cannot be repeated', async () => {
  const { t, dev } = await makeToken()
  await burn(t, dev, OKB); await write(t, dev)
  const h = person(); give(t.address, h.address, SUPPLY / 1000n, 5)
  const s = await signed(h, 'report', t, { what: 'link', target: LINKS[0]!.url, reason: 'scam' }); await report(t, s.a, s.sig)
  review(t.chain, t.address, LINKS[0]!.url, 'kept', '')
  const g = person(); give(t.address, g.address, SUPPLY / 1000n, 5)
  const s2 = await signed(g, 'report', t, { what: 'link', target: LINKS[0]!.url, reason: 'scam' })
  await assert.rejects(report(t, s2.a, s2.sig), /looked at, and kept/)
})
test('a page cannot be changed without end, and every version stays', async () => {
  const { t, dev } = await makeToken()
  await burn(t, dev, OKB)
  for (let i = 0; i < 12; i++) await write(t, dev, 'Version number ' + i)
  await assert.rejects(write(t, dev, 'one more'), /twelve times/)
  assert.equal(db.get<{ n: number }>('SELECT count(*) n FROM contents WHERE chain=? AND token=?', t.chain, t.address)!.n, 12)
})
test('totals add up exactly', () => {
  const r = totals(), rows = db.all<{ okb: string }>('SELECT okb FROM burns')
  assert.equal(r.okb, rows.reduce((a, b) => a + BigInt(b.okb), 0n)); assert.equal(r.n, rows.length); assert.equal(r.burned, r.okb * 1000n)
})
void answers; void setToken
