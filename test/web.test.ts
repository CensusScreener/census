// The site as a visitor meets it: a real server on a local port, asked over HTTP.
import { BURNER, COIN, answers, burnLog, give, makeToken, now, OKB, person, SUPPLY, type Person } from './lib/setup.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { request, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { decodeFunctionData, encodeFunctionResult, type Abi } from 'viem'
import { db } from '../src/db.ts'
import { config } from '../src/config.ts'
import { serve } from '../src/web/http.ts'
import { startLive, stopLive, tell, tellBurn } from '../src/web/live.ts'
import { setPay } from '../src/web/pay.ts'
import { apiBurn } from '../src/web/data.ts'
import { setHealth } from '../src/web/about.ts'
import { addPool, addTrade, flushCandles, setToken } from '../src/market/store.ts'
import { BurnReader, burnByTx } from '../src/burn/indexer.ts'
import { backup, KEPT, restore } from '../src/backup.ts'
import burner from '../src/burn/burner.json' with { type: 'json' }
import '../src/web/home.ts'
import '../src/web/board.ts'
import '../src/web/token.ts'
import '../src/web/embed.ts'
import '../src/web/act.ts'
import '../src/web/pages.ts'
import '../src/web/images.ts'
import '../src/web/keys.ts'
import '../src/web/api.ts'

const abi = burner.abi as Abi, PRICE = (OKB * 2n) / 100n
db.setMeta('price:' + BURNER, OKB.toString())
answers.set(BURNER, ([p]: any) => {
  const f = decodeFunctionData({ abi, data: p.data }) as any, back = (functionName: string, result: any) => encodeFunctionResult({ abi, functionName, result } as any)
  if (f.functionName === 'burn') return back('burn', [1n, BigInt(p.value) * 1000n])
  if (f.functionName === 'missing' || f.functionName === 'pagePrice') return back(f.functionName, OKB)
  if (f.functionName === 'questionPrice' || f.functionName === 'callPrice') return back(f.functionName, PRICE)
  if (f.functionName === 'census') return back('census', COIN)
  return undefined
})

let port = 0, server: Awaited<ReturnType<typeof serve>>, reader: BurnReader
before(async () => {
  reader = new BurnReader(() => 90)
  setPay(() => 90, null)
  setHealth(() => ({ chains: [], burns: null }))
  server = await serve(0, '127.0.0.1')
  port = (server.address() as AddressInfo).port
  startLive()
})
after(() => { stopLive(); server.closeAllConnections(); server.close() })

let last = 0
interface Got { status: number; headers: IncomingMessage['headers']; text: string; json: any }
/** Every call comes from a new address unless one is named, so one test does not use up the allowance of another. */
function get(path: string, o: { method?: string; body?: unknown; raw?: string; type?: string; from?: string } = {}): Promise<Got> {
  const body = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body))
  return new Promise((done, fail) => {
    const r = request({ host: '127.0.0.1', port, path, method: o.method ?? (body === undefined ? 'GET' : 'POST'), headers: { 'x-forwarded-for': o.from ?? `10.0.${++last >> 8}.${last & 255}`, ...(body === undefined ? {} : { 'content-type': o.type ?? 'application/json', 'content-length': String(Buffer.byteLength(body)) }) } }, res => {
      const parts: Buffer[] = []
      res.on('data', d => parts.push(d))
      res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); let json: any = null; try { json = JSON.parse(text) } catch { /* a page */ } done({ status: res.statusCode!, headers: res.headers, text, json }) })
      res.on('error', fail)
    })
    r.on('error', fail)
    r.end(body)
  })
}
const seen = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#?\w+;/g, ' ')
const act = async (p: Person, action: string, address: string, data: unknown, change: (a: any) => any = a => a) => {
  const m = await get('/act/message', { body: { action, chain: 'xlayer', token: address, wallet: p.address, data } })
  if (m.status !== 200) return m
  return get('/act/send', { body: { act: change(m.json.act), signature: await p.sign(m.json.message) } })
}
const pay = async (address: string, p: Person, okb = OKB) => reader.take(burnLog({ kind: 1, chain: 196, token: address, sender: p.address, okb }))

test('every page answers, carries its protection, and uses none of the words that are not allowed', async () => {
  const { t } = await makeToken(), base = `/t/xlayer/${t.address}`
  for (const p of ['/', '/board', '/board?tab=new&chain=xlayer', '/board?tab=curve', '/board?tab=top&sort=volume', '/takeover', '/burns', '/calls', '/census', '/keys', '/watchlist', '/search?q=Token', '/docs', '/developers', '/embed', '/terms', base, base + '/unlock', base + '/edit', base + '/vote', base + '/versions', '/callers/' + person().address]) {
    const r = await get(p)
    assert.equal(r.status, 200, p)
    assert.match(String(r.headers['content-security-policy']), /default-src 'none'; script-src 'self'/, p)
    assert.equal(r.headers['x-frame-options'], 'DENY'); assert.equal(r.headers['x-content-type-options'], 'nosniff')
    assert.equal(r.headers['set-cookie'], undefined, p + ' sets a cookie')
    const text = seen(r.text)
    const bad = /\u2014|\p{Extended_Pictographic}|(?<!quantum-)\b(safe|safest|guaranteed?|risk-free|fair launch|supply drops|coming soon|placeholder|lorem|demo|vault|guard|shield|sealed|undefined|NaN|\[object)\b/iu.exec(text.replace(/[\u2190-\u21ff]/g, ''))
    assert.equal(bad, null, `${p} says "${bad?.[0]}" in "${text.slice(Math.max(0, (bad?.index ?? 0) - 60), (bad?.index ?? 0) + 40)}"`)
    assert.ok(!/<script(?![^>]*\b(src|type="application\/json")=?)[^>]*>/.test(r.text), p + ' has a script of its own in the page')
  }
  for (const [p, type] of [['/robots.txt', /text\/plain/], ['/sitemap.xml', /xml/], ['/manifest.webmanifest', /manifest/], ['/logo.svg', /svg/], ['/js/site.js', /javascript/], ['/css/site.css', /css/], ['/health', /json/]] as const) { const r = await get(p); assert.equal(r.status, 200, p); assert.match(String(r.headers['content-type']), type) }
})

test('cheat 32: a token cannot write code into the site with its name', async () => {
  const { t } = await makeToken()
  setToken(t, { name: '</script><img src=x onerror=alert(1)>', symbol: '"><svg onload=1>' })
  for (const p of [`/t/xlayer/${t.address}`, `/embed/xlayer/${t.address}`, `/embed/xlayer/${t.address}?view=bar`, `/embed?token=xlayer:${t.address}`, `/t/xlayer/${t.address}/unlock`, '/search?q=' + encodeURIComponent('</script><img src=x>'), '/board?tab=new', '/search?q=%22%3E%3Csvg%20onload=1%3E']) {
    const r = await get(p)
    assert.equal(r.status, 200)
    assert.ok(!/<img src=x|<svg onload/i.test(r.text), p)
  }
})

test('a chart for other websites: only it can be framed, and it can do nothing but show', async () => {
  const { t } = await makeToken(), path = `/embed/xlayer/${t.address}`
  for (const q of ['', '?theme=light', '?theme=auto', '?view=bar', '?theme=nonsense&view=%3Cscript%3E']) {
    const r = await get(path + q), csp = String(r.headers['content-security-policy'])
    assert.equal(r.status, 200, q)
    assert.equal(r.headers['x-frame-options'], undefined, q)
    assert.match(csp, /default-src 'none'; script-src 'self'/); assert.match(csp, /frame-ancestors \*/); assert.ok(!/frame-ancestors 'none'|frame-src/.test(csp))
    assert.equal(r.headers['set-cookie'], undefined)
    // nothing to sign, to pay or to connect, and every link leaves the frame
    assert.ok(!/js\/(sign|burn|edit|vote|token)\.js|<form|<input|data-sign|nonsense/.test(r.text), q)
    for (const a of r.text.match(/<a [^>]*>/g) ?? []) assert.match(a, /target="_blank"/, a)
    assert.ok(r.text.includes(`data-theme="${q.includes('light') ? 'light' : 'dark'}"`), q)
    assert.equal(r.text.includes('js/chart.js'), !q.includes('bar'), q)
  }
  // a token that is not there says so inside the frame, and still does not open the rest of the site to frames
  const none = await get('/embed/xlayer/nothing')
  assert.equal(none.status, 404); assert.equal(none.headers['x-frame-options'], undefined); assert.match(none.text, /no token at this address/i)
  for (const p of ['/', `/t/xlayer/${t.address}`, `/t/xlayer/${t.address}/unlock`, '/embed', '/api/v1/chains']) { const r = await get(p); assert.equal(r.headers['x-frame-options'], 'DENY', p); assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'none'/, p) }
})

test('the line to paste names the token by its address alone, never by a name it gave itself', async () => {
  const { t } = await makeToken()
  setToken(t, { name: '"></iframe><script src=//x>', symbol: '" onload="x' })
  const r = await get(`/embed?token=xlayer:${t.address}`)
  const line = /<pre id="code">([^<]*)<\/pre>/.exec(r.text)![1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;|&#34;/g, '"').replace(/&amp;/g, '&')
  assert.match(line, new RegExp(`^<iframe src="https?://[a-z0-9.:-]+/embed/xlayer/${t.address}\\?theme=dark" title="Live price chart" width="100%" height="520" style="border:0;border-radius:8px" loading="lazy"></iframe>$`))
})

test('cheat 33: files outside the public folder cannot be read', async () => {
  for (const p of ['/css/../../package.json', '/css/%2e%2e/%2e%2e/package.json', '/js/..%2f..%2fconfig%2fcensus.json', '/photos/%2e%2e%2f%2e%2e%2fsrc/main.ts', '/css/%00', '/img/../../../etc/passwd', '//etc/passwd', '/js/%']) {
    const r = await get(p)
    assert.ok(r.status === 404 || r.status === 400, `${p} gave ${r.status}`)
    assert.ok(!r.text.includes('"dependencies"') && !r.text.includes('GeckoLists'))
  }
})

test('one visitor who asks too much waits a moment, the others notice nothing', async () => {
  const from = '203.0.113.7'
  let stopped: Got | null = null
  for (let i = 0; i < config.limits.writePerMinute + 3 && !stopped; i++) { const r = await get('/act/message', { body: {}, from }); if (r.status === 429) stopped = r }
  assert.ok(stopped, 'never stopped')
  assert.ok(Number(stopped!.headers['retry-after']) > 0)
  assert.match(stopped!.json.error, /wait a moment/)
  assert.notEqual((await get('/act/message', { body: {} })).status, 429)
  // an address the visitor made up does not help: only the one the proxy added counts
  assert.equal((await get('/act/message', { body: {}, from: '198.51.100.1, ' + from })).status, 429)
})

test('what cannot be read is refused with a sentence', async () => {
  const { t } = await makeToken()
  const say = async (p: string, o: any, status: number) => { const r = await get(p, o); assert.equal(r.status, status, p + ' ' + r.text.slice(0, 100)); assert.ok(r.json?.error?.length > 5, p) }
  await say('/act/message', { raw: 'x=1', type: 'application/x-www-form-urlencoded' }, 415)
  await say('/act/message', { raw: '{"a":' }, 400)
  await say('/act/message', { raw: JSON.stringify({ a: 'x'.repeat(60_000) }) }, 413)
  await say('/act/message', { body: { action: 'delete', chain: 'xlayer', token: t.address, wallet: t.address, data: {} } }, 400)
  await say('/act/send', { body: { act: { action: 'pay', chain: 'xlayer', token: t.address, wallet: t.address, data: {} }, signature: '0x' } }, 400)
  await say('/api/v1/tokens?chain=mars', {}, 400)
  await say('/api/v1/tokens?sort=luck', {}, 400)
  await say('/api/v1/tokens/xlayer/0x123', {}, 404)
  await say('/api/v1/nothing', {}, 404)
  await say('/api/v1/tokens', { method: 'POST', body: {} }, 405)
  await say('/burn/status?ref=1', {}, 400)
  const r = await get('/nothing/here')
  assert.equal(r.status, 404); assert.match(r.text, /<h1/)
})

test('the API says the same as the pages', async () => {
  const { t, dev } = await makeToken()
  const list = await get('/api/v1/tokens?chain=xlayer&list=new&limit=500')
  assert.equal(list.status, 200); assert.equal(list.headers['access-control-allow-origin'], '*')
  const mine = list.json.tokens.find((x: any) => x.address === t.address)
  assert.ok(mine); assert.ok(list.json.tokens.length <= 100); assert.equal(mine.id, t.id)
  assert.equal(mine.supply, SUPPLY.toString())
  const d = (await get(`/api/v1/tokens/xlayer/${t.address}/developer`)).json
  assert.equal(d.wallet, dev.address); assert.equal(d.state, 'holds')
  assert.ok((await get(`/t/xlayer/${t.address}`)).text.includes(dev.address))
  assert.equal((await get('/api/v1/tokens/xlayer/' + t.address.toUpperCase().replace('0X', '0x'))).json.address, t.address)
  for (const p of ['trades', 'candles?step=60', 'holders', 'page', 'questions', 'calls', 'history']) assert.equal((await get(`/api/v1/tokens/xlayer/${t.address}/${p}`)).status, 200, p)
  for (const p of ['chains', 'burns', 'callers', 'calls', 'search?q=Token']) assert.equal((await get('/api/v1/' + p)).status, 200, p)
})

test('writing on a page: text from the server, signature from the wallet, once', async () => {
  const { t, dev } = await makeToken(), other = person(), words = 'A reading club, run by its holders.'
  const data = { text: words, logo: '', banner: '', links: [{ kind: 'Website', url: 'https://example.org/club' }] }
  const no = await act(other, 'edit', t.address, data)
  assert.equal(no.status, 403); assert.match(no.json.error, /Only the wallet that made this token/)
  const ok = await act(dev, 'edit', t.address, data)
  assert.equal(ok.status, 200, ok.text)
  assert.ok(!(await get(`/t/xlayer/${t.address}`)).text.includes(words), 'shown before it was paid')
  await pay(t.address, person())
  const page = (await get(`/t/xlayer/${t.address}`)).text
  assert.ok(page.includes(words)); assert.match(page, /href="https:\/\/example\.org\/club"[^>]*rel="noopener noreferrer nofollow ugc"/)
  // signed one thing, sent another
  const changed = await act(dev, 'edit', t.address, { ...data, text: 'Version two of the text.' }, a => ({ ...a, data: { ...a.data, text: 'Send your coins to me.' } }))
  assert.equal(changed.status, 401, changed.text)
  // the same signature a second time
  const m = await get('/act/message', { body: { action: 'edit', chain: 'xlayer', token: t.address, wallet: dev.address, data: { ...data, text: 'Version three of the text.' } } }), signature = await dev.sign(m.json.message)
  assert.equal((await get('/act/send', { body: { act: m.json.act, signature } })).status, 200)
  assert.notEqual((await get('/act/send', { body: { act: m.json.act, signature } })).status, 200)
})

test('a question from the first click to the receipt', async () => {
  const { t } = await makeToken(), p = person(), text = 'Will there be a second print run in spring?'
  const r = await get('/burn/prepare', { body: { kind: 'question', chain: 'xlayer', token: t.address, payer: p.address, from: 196, text } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.pay.to, BURNER); assert.equal(BigInt(r.json.pay.value), PRICE)
  const o = (decodeFunctionData({ abi, data: r.json.pay.data }) as any).args[0]
  assert.equal(o.ref, r.json.ref); assert.equal(o.minOut, (PRICE * 1000n * 97n) / 100n)
  assert.equal((await get('/burn/status?ref=' + r.json.ref)).json.state, 'waiting')
  const l = burnLog({ kind: 2, chain: 196, token: t.address, sender: p.address, ref: r.json.ref, okb: PRICE })
  await reader.take(l)
  const s = (await get('/burn/status?ref=' + r.json.ref)).json
  assert.equal(s.state, 'done'); assert.equal(s.tx, l.transactionHash)
  const receipt = await get('/burns/' + s.tx)
  assert.equal(receipt.status, 200); assert.ok(receipt.text.includes(p.address)); assert.match(receipt.text, /0\.02 OKB/)
  assert.ok((await get(`/t/xlayer/${t.address}`)).text.includes(text))
  assert.equal((await get('/api/v1/burns/' + s.tx)).status, 200)
})

test('live: numbers, trades and burns arrive, and one visitor cannot hold every line', async () => {
  const { t } = await makeToken(), from = '192.0.2.44'
  const p = addPool({ chain: 196, key: '0x' + 'd1'.repeat(20), kind: 'v2', dex: 'Test', token: t.id, token0: t.address, token1: config.chains[0]!.wrapped, base0: 1, quote: config.chains[0]!.wrapped })
  setToken(t, { pool: p.id })
  let heard = ''
  const open = (query: string) => new Promise<IncomingMessage>((done, fail) => { const r = request({ host: '127.0.0.1', port, path: '/live?' + query, headers: { 'x-forwarded-for': from } }, res => { res.on('error', () => {}); done(res) }); r.on('error', fail); r.end() })
  const first = await open(`ids=${t.id}&trades=${t.id}&burns`)
  assert.match(String(first.headers['content-type']), /event-stream/)
  first.on('data', d => { heard += d })
  const wallet = person().address
  addTrade(t, { block: 1_000_100, idx: 3, ts: now(), tx: '0x' + 'ab'.repeat(32), buy: true, usd: 42, amount: 10n ** 21n, price: 0.0123, wallet, pool: p.id }, true)
  flushCandles()
  tell([t.id])
  const { t: burned } = await makeToken(), l = burnLog({ kind: 1, chain: 196, token: burned.address, sender: wallet, okb: OKB })
  await reader.take(l)
  tellBurn(apiBurn(burnByTx(l.transactionHash)[0]!))
  for (let i = 0; i < 40 && !/event: burn/.test(heard); i++) await new Promise(r => setTimeout(r, 100))
  assert.match(heard, /event: tokens/); assert.match(heard, /event: trades\ndata: \[\{[^\n]*\$42/); assert.match(heard, /event: burn/)
  const more = []
  for (let i = 1; i < config.limits.streamsPerVisitor; i++) more.push(await open('ids=1'))
  assert.equal((await get('/live?ids=1', { from })).status, 429)
  for (const x of [first, ...more]) x.destroy()
})

test('everything that cannot be read again from a chain comes back from the daily copy', async () => {
  const { t, dev } = await makeToken()
  give(t.address, dev.address, SUPPLY / 20n)
  await pay(t.address, dev)
  await act(dev, 'edit', t.address, { text: 'Kept for good.', logo: '', banner: '', links: [] })
  const to = backup('2030-01-02'), had = Object.fromEntries(KEPT.map(k => [k, db.get<{ n: number }>(`SELECT count(*) n FROM ${k}`)!.n]))
  assert.ok(had.pages! > 0 && had.contents! > 0 && had.burns! > 0 && had.questions! > 0)
  assert.throws(() => restore(to), /already has/)
  // into a new place, the way the owner would do it after a loss
  const dir = mkdtempSync(join(tmpdir(), 'ct-')), run = () => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'restore.ts'), to], { env: { ...process.env, DATA_DIR: dir, CENSUS_DB: join(dir, 'census.db') }, encoding: 'utf8' })
  const first = run()
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(JSON.parse(first.stdout), had)
  const second = run()
  assert.equal(second.status, 1); assert.match(second.stderr, /already has/)
})

test('a page many ask for at once is made once, and nobody sees one from before a change', async () => {
  const { t } = await makeToken(), path = `/t/xlayer/${t.address}`
  config.limits.sharePageMs = 60_000
  try {
    setToken(t, { name: 'Before' })
    const all = await Promise.all(Array.from({ length: 20 }, () => get(path)))
    assert.ok(all.every(r => r.status === 200 && r.text === all[0]!.text && r.text.includes('Before')))
    setToken(t, { name: 'After' })
    assert.ok((await get(path)).text.includes('Before'), 'it was not shared')
    tellBurn({})
    assert.ok((await get(path)).text.includes('After'), 'an old page after a change')
    // answers that say no are never shared, and neither are different addresses
    assert.equal((await get('/api/v1/tokens?list=nothing')).status, 400)
    assert.notEqual((await get('/docs')).text, (await get('/terms')).text)
  } finally { config.limits.sharePageMs = 0 }
})

test('the second key answers in a way the page can show, also when it says no', async () => {
  for (const [path, body, status] of [['/key/ask', { step: 'dance' }, 400], ['/key/ask', { step: 'stop', wallet: person().address }, 409], ['/key/send', { step: 'add', wallet: person().address }, 400]] as const) {
    const r = await get(path, { method: 'POST', body })
    assert.equal(r.status, status, path)
    assert.ok(JSON.parse(r.text).error)
  }
})
