import { person, signed, makeToken, travel, now } from './lib/setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { accept, checkSignature, messageFor, stable, walletFor } from '../src/auth/messages.ts'
import { encode58 } from '../src/util/base58.ts'
import { SOLANA } from '../src/config.ts'

const T = { chain: 196, address: '0x' + '12'.repeat(20) }
test('the signed text says in plain words what happens, for which token, from which wallet', () => {
  const m = messageFor({ action: 'answer', chain: 196, token: T.address, wallet: '0x' + '34'.repeat(20), time: 1_800_000_000, data: { id: 1, question: 'Why?', text: 'Because.' } })
  for (const s of ['Census', 'Answer a question on this page.', T.address, 'X Layer', 'Question: Why?', 'Answer: Because.', 'Site: census.test', 'It moves nothing and costs nothing.']) assert.ok(m.includes(s), s)
  assert.ok(!m.includes('\u2014'))
})
test('a signature is good once, for one wallet, for ten minutes, for exactly this content', async () => {
  const p = person(), q = person()
  const { a, sig } = await signed(p, 'recall', T, {})
  await assert.rejects(accept(a, sig), /already sent/)
  const b = { ...a, time: now() - 1 }, s2 = await p.sign(messageFor(b))
  await assert.rejects(accept({ ...b, wallet: q.address }, s2), /does not belong/)
  await assert.rejects(accept({ ...b, chain: 1 }, s2), /does not belong/)
  await assert.rejects(accept({ ...b, token: '0x' + '13'.repeat(20) }, s2), /does not belong/)
  await assert.rejects(accept({ ...b, data: { x: 1 } }, s2), /does not belong/)
  travel(1300)
  await assert.rejects(accept(b, s2), /too old/)
  const future = { ...a, time: now() + 5000 }
  await assert.rejects(accept(future, await p.sign(messageFor(future))), /too old/)
})
test('every field of the content is covered, whatever order it came in', () => {
  assert.equal(stable({ b: 1, a: [2, { d: 1, c: null }] }), stable({ a: [2, { c: null, d: 1 }], b: 1 }))
  const base = { action: 'edit' as const, chain: 196, token: T.address, wallet: '0x' + '34'.repeat(20), time: 1, data: { name: 'A', links: [{ kind: 'X', url: 'https://x.com/a' }] } }
  const m = messageFor(base)
  assert.notEqual(m, messageFor({ ...base, data: { name: 'A', links: [{ kind: 'Docs', url: 'https://x.com/a' }] } }), 'the kind of a link is covered too')
})
test('Solana wallets sign the same text', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const wallet = encode58(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  const m = messageFor({ action: 'recall', chain: SOLANA, token: wallet, wallet, time: 1, data: {} })
  const s = encode58(sign(null, Buffer.from(m), privateKey))
  assert.equal(await checkSignature(m, s, wallet), true)
  assert.equal(await checkSignature(m + ' ', s, wallet), false)
  assert.equal(await checkSignature(m, encode58(Buffer.alloc(64)), wallet), false)
  assert.equal(await checkSignature(m, 'nonsense!', wallet), false)
})
test('the wallet has to be of the kind the token lives on', () => {
  assert.throws(() => walletFor(SOLANA, '0x' + '34'.repeat(20)), /Solana wallet/)
  assert.throws(() => walletFor(196, 'So11111111111111111111111111111111111111112'), /EVM wallet/)
  assert.throws(() => walletFor(196, 'hello'), /not a wallet/)
  assert.equal(walletFor(196, '0x' + 'AB'.repeat(20)), '0x' + 'ab'.repeat(20))
})
test('made tokens work', async () => { const { t, dev } = await makeToken(); assert.equal(t.creator, dev.address) })
