import { contracts, give, makeToken, now, person, SUPPLY, travel, answers } from './lib/setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/db.ts'
import { devMoves, devOf, devTransfer, devWallets, pending, stateOf } from '../src/token/dev.ts'
import { settleMoves } from '../src/token/devscan.ts'
import { applyTransfer, balanceOf, biggest } from '../src/token/ledger.ts'
import type { Token } from '../src/market/store.ts'

const DEAD = '0x000000000000000000000000000000000000dead'
let n = 0
/** A transfer as the chain reader books it: balances first, then the developer's record. */
function move(t: Token, from: string, to: string, amount: bigint, sale: boolean | null = false) {
  applyTransfer(t, from, to, amount)
  devTransfer(t, { from, to, amount, tx: '0x' + (++n).toString(16).padStart(64, 'a'), block: n, idx: n, ts: now(), sale })
  give(t.address, from, balanceOf(t.id, from)); give(t.address, to, balanceOf(t.id, to))
}
const state = (t: Token) => devOf(t.id)!.state
const part = (bpsOf: number) => (SUPPLY * BigInt(bpsOf)) / 10000n
const pool = () => { const p = person().address; contracts.add(p); return p }

test('selling everything is sold, and the sales are on record', async () => {
  const { t, dev } = await makeToken({ share: 410 }), p = pool()
  assert.equal(state(t), 'holds')
  move(t, dev.address, p, part(200), true)
  assert.equal(state(t), 'holds')
  move(t, dev.address, p, part(210), true)
  assert.equal(state(t), 'sold')
  assert.equal(devMoves(t.id).filter(m => m.kind === 'sold').length, 2)
  assert.equal(devOf(t.id)!.sold, part(410).toString())
})
test('cheat 1: moving everything to a fresh wallet is not selling, the wallet is watched', async () => {
  const { t, dev } = await makeToken(), second = person().address
  move(t, dev.address, second, part(500))
  await settleMoves()
  assert.equal(state(t), 'holds')
  assert.deepEqual(devWallets(t.id), [dev.address, second])
})
test('cheat 2: selling through a second and a third wallet still counts as selling', async () => {
  const { t, dev } = await makeToken(), a = person().address, b = person().address, p = pool()
  move(t, dev.address, a, part(500)); move(t, a, b, part(500))
  assert.equal(state(t), 'holds')
  move(t, b, p, part(500), true)
  assert.equal(state(t), 'sold')
})
test('cheat 3: keeping a crumb does not keep the page', async () => {
  const { t, dev } = await makeToken({ share: 1000 }), p = pool()
  move(t, dev.address, p, part(1000) - 10n ** 18n, true)
  assert.equal(state(t), 'sold')
})
test('selling most but keeping something that counts is not sold out', async () => {
  const { t, dev } = await makeToken({ share: 1000 }), p = pool()
  move(t, dev.address, p, part(950), true)
  assert.equal(state(t), 'holds')
})
test('cheat 4: buying a little back brings the state back to holds, buying a crumb does not', async () => {
  const { t, dev } = await makeToken(), p = pool()
  move(t, dev.address, p, part(500), true)
  assert.equal(state(t), 'sold')
  move(t, p, dev.address, 10n ** 18n)
  assert.equal(state(t), 'sold')
  move(t, p, dev.address, part(100))
  assert.equal(state(t), 'holds')
})
test('burned is not sold', async () => {
  const { t, dev } = await makeToken()
  move(t, dev.address, DEAD, part(500))
  assert.equal(state(t), 'left')
  assert.equal(devMoves(t.id)[0]!.kind, 'burned')
})
test('put into a contract, a locker for one, is not sold', async () => {
  const { t, dev } = await makeToken(), locker = pool()
  move(t, dev.address, locker, part(500), null)
  assert.ok(pending.has(t.id), 'it waits until the chain says what stands at the other end')
  answers.set('eth_getTransactionReceipt', () => ({ logs: [] }))
  await settleMoves()
  assert.equal(state(t), 'left')
  assert.equal(devMoves(t.id)[0]!.kind, 'contract')
  assert.ok(!devWallets(t.id).includes(locker))
})
test('half burned and half sold is not called sold', async () => {
  const { t, dev } = await makeToken(), p = pool()
  move(t, dev.address, DEAD, part(250)); move(t, dev.address, p, part(250), true)
  assert.equal(state(t), 'left')
})
test('a developer who never held anything is shown as exactly that', async () => {
  const { t } = await makeToken({ share: 0 })
  assert.equal(stateOf({ peak: 0n, held: 0n, sold: 0n, burned: 0n, locked: 0n, unclear: 0n, supply: SUPPLY }), 'never')
  assert.equal(devOf(t.id)!.peak, '0')
})
test('small gifts are neither followed nor selling, giving it all away is not "sold"', async () => {
  const { t, dev } = await makeToken({ share: 1000 })
  move(t, dev.address, person().address, part(5))
  await settleMoves()
  assert.equal(devWallets(t.id).length, 1)
  for (let i = 0; i < 199; i++) move(t, dev.address, person().address, part(5))
  assert.equal(state(t), 'left')
})
test('cheat 5: a tax or a transfer that does not add up stops the count instead of showing wrong holders', async () => {
  const { t } = await makeToken()
  applyTransfer(t, person().address, person().address, 5n)
  assert.equal(t.ledger, 0)
  assert.equal(t.holders, null)
})
test('the biggest holders leave out pools, burn wallets and the token itself, and sort by size and not by text', async () => {
  const { t } = await makeToken({ share: 0 }), a = person().address, b = person().address
  for (const [w, v] of [[a, 9n], [b, 10n], [DEAD, 100n], [t.address, 50n], ['0x360e68faccca8ca495c1b759fd9eee466db9fb32', 77n]] as const) db.run('INSERT INTO balances VALUES(?,?,?)', t.id, w, v.toString())
  assert.deepEqual(biggest(t, 5).map(x => x.wallet), [b, a])
})
test('the time a state began does not start again with every look', async () => {
  const { t, dev } = await makeToken(), p = pool()
  move(t, dev.address, p, part(500), true)
  const since = devOf(t.id)!.since!
  travel(1000)
  move(t, p, dev.address, 1n)
  assert.equal(devOf(t.id)!.since, since)
})
