// When the site pays out the coin's tax. The transaction itself is tried in test/live/payout.ts on a local copy of X Layer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { payOut, worthIt } from '../src/burn/payout.ts'

test('a payout needs enough waiting and a small network cost', () => {
  assert.equal(worthIt(50n, 1n, 50n), true)
  assert.equal(worthIt(49n, 0n, 50n), false)
  assert.equal(worthIt(50n, 2n, 50n), false)
  assert.equal(worthIt(0n, 0n, 1n), false)
})

test('without a key or without a coin nothing is asked and nothing is sent', async () => {
  const real = globalThis.fetch
  globalThis.fetch = () => { throw new Error('asked a node') }
  try {
    assert.equal(await payOut(''), null)
    assert.equal(await payOut(undefined), null)
  } finally { globalThis.fetch = real }
})
