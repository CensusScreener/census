// The second key: what a page with one lets through, and what it does not. The contract itself is tested in contracts/test, and with the
// real function of X Layer in test/live/second-key.ts. Here a small stand-in keeps its state and checks the signatures for real.
import { answers, makeToken, now, person, signed, travel, type Person } from './lib/setup.ts'
import { AT, hex, quickKey, run, sign, type K } from './lib/second.ts'
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js'
import { db } from '../src/db.ts'
import { messageFor, type Act } from '../src/auth/messages.ts'
import { guard, needs, seal, ask, act, KeyReader, keyOf, guardOf, contentId, pageId, latestSeals, headOf } from '../src/key/second.ts'
import { edit, liveRow, link, acceptLink } from '../src/page/pages.ts'
import { historyOf } from '../src/page/history.ts'
import { apiToken } from '../src/web/data.ts'
// @ts-ignore the file the browser loads
import * as browser from '../public/js/slh.js'

/** Sends what Census gives back for people to send, the way their wallet would. */
async function carry(job: () => Promise<any>) { const r = await job(); assert.ok(r.self, 'without a wallet of its own Census gives it to the person'); await run(r, true); travel(5); await reader.step(); return r }

const reader = new KeyReader()
async function addKey(p: Person, k = quickKey()) {
  const q = await ask('add', p.address, hex(k.publicKey)), x = { key: hex(k.publicKey), walletSig: await p.sign(q.text!), keySig: sign(k, q.digest!) }
  await carry(() => act('add', p.address, x))
  return k
}
const change = async (p: Person, t: any, text = 'A small project about maps.') => { const a: Act = { action: 'edit', chain: t.chain, token: t.address, wallet: p.address, time: now(), data: { text, links: [], logo: null, banner: null } }; return { a, sig: await p.sign(messageFor(a)) } }
async function sealIt(t: any, a: Act, sig: string, k: K) {
  const need = (await needs(t, a))!
  return carry(() => seal(t, a, sig, sign(k, need.digest)))
}
before(() => { delete process.env.PAYOUT_KEY })

test('a page without a second key works as before', async () => {
  const { t, dev } = await makeToken(), { a, sig } = await change(dev, t)
  assert.equal(await needs(t, a), null)
  await guard(t, a)
  edit(t, a, sig, messageFor(a))
  assert.equal(apiToken(t).page.second_key, false)
})
test('with a key, a wallet alone changes nothing, and both together do', async () => {
  const { t, dev } = await makeToken(), k = await addKey(dev, slh.keygen())
  db.run('INSERT OR IGNORE INTO pages(chain,token) VALUES(?,?)', t.chain, t.address)
  assert.equal(keyOf(dev.address)?.key, hex(k.publicKey))
  assert.equal(guardOf(t)?.wallet, dev.address)
  assert.equal(apiToken(t).page.second_key, true)
  const { a, sig } = await change(dev, t)
  await assert.rejects(guard(t, a), /has not signed this change/)
  await sealIt(t, a, sig, k)
  await guard(t, a)
  edit(t, a, sig, messageFor(a))
  assert.match(liveRow(t.chain, t.address)!.data, /about maps/)
  const [s] = latestSeals(1, dev.address)
  assert.equal(s!.action, 'edit'); assert.equal(s!.token, t.address); assert.equal(s!.page, pageId(t.chain, t.address)); assert.equal(s!.content, contentId(a))
  // one letter more is another change
  const b = { ...a, data: { ...a.data, text: 'A small project about maps!' } }
  await assert.rejects(guard(t, b), /has not signed this change/)
})
test('the key of somebody else is refused before it costs anything', async () => {
  const { t, dev } = await makeToken()
  await addKey(dev)
  const { a, sig } = await change(dev, t), thief = quickKey()
  await assert.rejects(sealIt(t, a, sig, thief), /not the second key of this wallet/)
  await assert.rejects(guard(t, a), /has not signed/)
  const stranger = person(), x = await change(stranger, t)
  await assert.rejects(seal(t, x.a, x.sig, '0x' + '00'.repeat(7856)), /does not run the page/)
  await assert.rejects(seal(t, a, x.sig, '0x' + '00'.repeat(7856)), /does not belong to this wallet/)
  await assert.rejects(seal(t, a, sig, '0x1234'), /cannot be read/)
})
test('a thief with the wallet cannot name a wallet of its own to get around the key', async () => {
  const { t, dev } = await makeToken(), friend = person(), later = person()
  const l = await signed(dev, 'link', t, { other: friend.address })
  await guard(t, l.a); link(t, l.a)
  const c = await signed(friend, 'accept', t, { other: dev.address })
  acceptLink(t, c.a)
  const k = await addKey(dev)
  const evil = await signed(dev, 'link', t, { other: later.address }, now() + 1)
  await assert.rejects(guard(t, evil.a), /has not signed/)
  // a wallet named before acts under the developer's key too, and a key of its own does not help it
  const { a, sig } = await change(friend, t)
  await assert.rejects(guard(t, a), /has not signed/)
  const own = quickKey()
  await addKey(friend, own)
  await assert.rejects(sealIt(t, a, sig, own), /not the second key/)
  await sealIt(t, a, sig, k)
  await guard(t, a)
})
test('the key goes with who runs the page', async () => {
  const { t, dev } = await makeToken(), runner = person()
  await addKey(dev)
  db.run("INSERT INTO pages(chain,token,released_at,run_by) VALUES(?,?,?,'none') ON CONFLICT DO UPDATE SET released_at=excluded.released_at,run_by='none'", t.chain, t.address, now())
  assert.equal(headOf(t), null); assert.equal(guardOf(t), undefined)
  db.run("UPDATE pages SET runner=?,run_by='holder' WHERE chain=? AND token=?", runner.address, t.chain, t.address)
  const { a } = await change(runner, t)
  await guard(t, a)
  await addKey(runner)
  await assert.rejects(guard(t, a), /has not signed/)
})
test('a key reported lost is shown on the page, and the key can stop it', async () => {
  const { t, dev } = await makeToken()
  db.run('INSERT OR IGNORE INTO pages(chain,token) VALUES(?,?)', t.chain, t.address)
  const k = await addKey(dev), q = await ask('lost', dev.address), walletSig = await dev.sign(q.text!)
  await carry(() => act('lost', dev.address, { walletSig }))
  assert.ok(keyOf(dev.address)!.lost_at > now() + 604000)
  await assert.rejects(ask('lost', dev.address), /already asked/)
  const { a } = await change(dev, t)
  await assert.rejects(guard(t, a), /has not signed/, 'it still counts')
  const s = await ask('stop', dev.address), keySig = sign(k, s.digest!)
  await carry(() => act('stop', dev.address, { keySig }))
  assert.equal(keyOf(dev.address)!.lost_at, 0)
  const told = historyOf(t.chain, t.address).filter(h => h.kind === 'key').map(h => h.text).join(' | ')
  assert.match(told, /added a second key/); assert.match(told, /says its second key is lost/); assert.match(told, /stopped its own removal/)
  await assert.rejects(ask('stop', dev.address), /Nobody has asked/)
})
test('when X Layer is silent, a page with a key stays as it is', async () => {
  const { t, dev } = await makeToken()
  await addKey(dev)
  const { a } = await change(dev, t), was = answers.get(AT)!
  answers.set(AT, () => { throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' }) })
  await assert.rejects(guard(t, a), /does not answer/)
  answers.set(AT, was)
})
test('the file the browser loads makes the same keys and signatures as the library', () => {
  const seed = Uint8Array.from({ length: 48 }, (_, i) => i), a = browser.make(seed), b = slh.keygen(seed), m = new Uint8Array(32).fill(9)
  assert.equal(hex(a.open), hex(b.publicKey))
  assert.ok(slh.verify(browser.sign(m, a.secret), m, b.publicKey))
  assert.ok(!readFileSync(join(import.meta.dirname, '..', 'public', 'js', 'slh.js'), 'utf8').includes('eval('))
})
