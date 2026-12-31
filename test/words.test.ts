import './lib/setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { amount, bps, count, exact, money, parseUnits, percent, price, span, units } from '../src/util/num.ts'
import { clean, cleanText, esc } from '../src/util/text.ts'
import { decode58, encode58 } from '../src/util/base58.ts'
import { normalAddress, SOLANA } from '../src/config.ts'
import { readLink, readText } from '../src/page/filter.ts'
import { fromHexToken } from './lib/words.ts'

test('exact amounts never pass through a float', () => {
  assert.equal(parseUnits('0.000000000000000001', 18), 1n)
  assert.equal(parseUnits('123456789012345678901234567890', 18), 123456789012345678901234567890n * 10n ** 18n)
  assert.equal(exact(123456789012345678901234567890n, 18), '123,456,789,012.34567890123456789')
  assert.equal(exact(999999999999999999n, 18, 2), '0.99', 'cut, not rounded up')
  for (const bad of ['', '-1', '1e18', '1,5', ' ', '0x10', '1.0000000000000000001', 'NaN']) assert.throws(() => parseUnits(bad, 18), bad)
  assert.equal(bps(1n, 3n), 3333.33)
  assert.equal(bps(5n, 0n), 0)
  assert.equal(units(1500000n, 6), 1.5)
})
test('numbers read well at every size', () => {
  assert.equal(price(0.04127), '$0.04127')
  assert.equal(price(0.000000312), '$0.0₆312')
  assert.equal(price(1.2), '$1.20')
  assert.equal(price(91234.5), '$91,235')
  assert.equal(price(null), 'n/a')
  assert.equal(money(612_000), '$612k')
  assert.equal(money(999_600), '$1.00M')
  assert.equal(money(1_840_000), '$1.84M')
  assert.equal(money(0.001), 'under $0.01')
  assert.equal(percent(-11.6, true), '-11.6%')
  assert.equal(percent(18, true), '+18%')
  assert.equal(percent(0.04), '0.04%')
  assert.equal(percent(10), '10%')
  assert.equal(percent(100), '100%')
  assert.equal(count(18204), '18,204')
  assert.equal(amount(12_400_000), '12.40M')
  assert.equal(span(172800), '2 days')
  assert.equal(span(86400), '24 hours')
})
test('names from strangers cannot hide, flip or break anything', () => {
  assert.equal(clean('US\u202eDC\u200b'), 'USDC')
  assert.equal(clean('a\nb\tc'), 'a b c')
  assert.equal([...clean('x'.repeat(100), 40)].length, 40)
  assert.equal(clean('Z' + '\u0301'.repeat(50)).length <= 4, true)
  assert.equal(esc('<img src=x onerror="a">\''), '&lt;img src=x onerror=&quot;a&quot;&gt;&#39;')
  assert.equal(cleanText('one\r\n\r\n\r\n\r\ntwo', 100), 'one\n\ntwo')
})
test('addresses: EVM ones are compared in lower case, Solana ones keep theirs', () => {
  assert.equal(normalAddress(196, '0xABCDEFabcdef0000000000000000000000000001'), '0xabcdefabcdef0000000000000000000000000001')
  assert.equal(normalAddress(196, 'So11111111111111111111111111111111111111112'), null)
  assert.equal(normalAddress(SOLANA, 'So11111111111111111111111111111111111111112'), 'So11111111111111111111111111111111111111112')
  assert.equal(normalAddress(SOLANA, '0xabc'), null)
  const k = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  assert.equal(encode58(decode58(k)!), k)
  assert.equal(encode58(Buffer.alloc(32)), '1'.repeat(32))
  assert.equal(decode58('0OIl'), null)
  assert.equal(fromHexToken(k), k)
})
test('the filter lets honest questions through', () => {
  for (const s of ['Will the liquidity stay locked after March?', 'Why did the team wallet move 2% of the tokens last week?', 'When does the next print run open?', 'Is the contract verified, and who can change the tax?', 'Warum ist die Steuer so hoch?', 'What is the plan for 2027 and why 3 wallets?', 'Do you hold the keys to 0x7c4e00000000000000000000000000000000019ab?', '合约什么时候开源？', 'Can kids use the game safely?', 'Is this a class action risk?'])
    assert.deepEqual(readText(s), { ok: true }, s)
})
test('cheat 21: traps, links, invitations, private data and abuse are refused, also when written crookedly', () => {
  const kinds: [string, string][] = [
    ['Claim your free airdrop now', 'trap'], ['Send 1 OKB and get two back', 'trap'], ['Enter your seed phrase here', 'trap'], ['Vаlidate your wаllet please', 'trap'], ['type your 12 words', 'trap'], ['private  key needed', 'trap'],
    ['go to census-claim.xyz', 'link'], ['see https://a.b', 'link'], ['look at example (dot) com now', 'link'], ['join our telegram', 'link'], ['dm me for help', 'link'],
    ['write to me@some.org', 'private'], ['call +44 20 7946 0958', 'private'],
    ['kys you loser', 'abuse'], ['i will kill you', 'abuse'], ['!!!!!!!!', 'noise'], ['aaaaaaaaaaaaaaaaaaa', 'noise'],
  ]
  for (const [s, k] of kinds) { const r = readText(s); assert.equal(r.ok, false, s); assert.equal((r as any).kind, k, s) }
})
test('anything sexual with children is refused in every spelling tried', () => {
  for (const s of ['ch1ld p0rn', 'c h i l d p o r n', 'nude kids', 'sexy schoolgirl', 'naked 12 year old', 'сhild sex']) { const r = readText(s); assert.equal(r.ok, false, s); assert.equal((r as any).kind, 'child', s) }
})
test('cheat 22: links with tricks in them are refused', () => {
  for (const s of ['http://a.com', 'javascript:alert(1)', 'https://user@evil.com', 'https://evil.com:8443', 'https://127.0.0.1/x', 'https://[::1]/', 'https://localhost/', 'https://xn--pple-43d.com', 'https://bit.ly/abc', 'https://airdrop-okb.com', 'https://а.com', 'data:text/html,x', 'https://' + 'a'.repeat(250) + '.com'])
    assert.ok('why' in readLink(s), s)
  assert.deepEqual(readLink('https://www.quillmoth.org/about'), { url: 'https://www.quillmoth.org/about', host: 'quillmoth.org' })
})
