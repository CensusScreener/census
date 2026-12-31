// The whole life of the coin on a local copy of X Layer: launched through the real Flap contracts, the burn contract deployed with
// scripts/deploy.ts, the site started with nothing but the two addresses, and every burn made in a browser with a wallet.
//   PATH=$PATH:~/.foundry/bin node test/live/trial.ts [folder for pictures]
// Nothing here reaches a real chain: all transactions go to anvil on this machine, with keys made for it.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type Browser, type Page } from 'playwright-core'
import { createPublicClient, createWalletClient, defineChain, encodePacked, getContractAddress, http, keccak256, encodeAbiParameters, parseAbi, parseEther, toHex, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'
import { PNG } from 'pngjs'

const NODE = 3851, SITE = 3852, node = `http://127.0.0.1:${NODE}`, site = `http://127.0.0.1:${SITE}`, root = join(import.meta.dirname, '..', '..')
const dir = mkdtempSync(join(tmpdir(), 'ct-trial-')), shots = process.argv[2]
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
let step = 0
const ok = (s: string) => console.log(`ok ${++step}  ${s}`)

const file = join(homedir(), '.census-dev', 'trial.json')
if (!existsSync(file)) writeFileSync(file, JSON.stringify(Array.from({ length: 16 }, generatePrivateKey)), { mode: 0o600 })
const people = (JSON.parse(readFileSync(file, 'utf8')) as Hex[]).map(k => privateKeyToAccount(k))
const [deployer, dev, alice, bob, whale] = people as [PrivateKeyAccount, PrivateKeyAccount, PrivateKeyAccount, PrivateKeyAccount, PrivateKeyAccount]
const holders = people.slice(5, 16)

const chain = defineChain({ id: 196, name: 'local copy', nativeCurrency: { name: 'OKB', symbol: 'OKB', decimals: 18 }, rpcUrls: { default: { http: [node] } } })
const pub = createPublicClient({ chain, transport: http(node, { timeout: 60_000 }), pollingInterval: 300 })
const from = (account: PrivateKeyAccount) => createWalletClient({ account, chain, transport: http(node, { timeout: 60_000 }) })
const rpc = (method: string, params: unknown[]) => pub.request({ method, params } as any) as Promise<any>
const mined = async (hash: Hex) => { const r = await pub.waitForTransactionReceipt({ hash }); if (r.status !== 'success') { const t = await pub.getTransaction({ hash }); throw new Error(`${hash} failed, ${r.gasUsed} of ${t.gas} gas used`) } return r }

const PORTAL = '0xb30D8c4216E1f21F27444D2FfAee3ad577808678', TAX_IMPL = '0x777782e7EbB89802E2379E5fFcF7336538f43333', DEAD = '0x000000000000000000000000000000000000dEaD', ZERO = '0x0000000000000000000000000000000000000000'
const flap = parseAbi([
  'struct V6 { string name; string symbol; string meta; uint8 dexThresh; bytes32 salt; uint8 migratorType; address quoteToken; uint256 quoteAmt; address beneficiary; bytes permitData; bytes32 extensionID; bytes extensionData; uint8 dexId; uint8 lpFeeProfile; uint16 buyTaxRate; uint16 sellTaxRate; uint64 taxDuration; uint64 antiFarmerDuration; uint16 mktBps; uint16 deflationBps; uint16 dividendBps; uint16 lpBps; uint256 minimumShareBalance; address dividendToken; address commissionReceiver; uint8 tokenVersion; }',
  'function newTokenV6(V6 p) payable returns (address)',
  'struct X { address inputToken; address outputToken; uint256 inputAmount; uint256 minOutputAmount; bytes permitData; }',
  'function swapExactInput(X p) payable returns (uint256)',
])
const erc = parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function totalSupply() view returns (uint256)'])
const holdsOf = (coin: Hex, w: string) => pub.readContract({ address: coin, abi: erc, functionName: 'balanceOf', args: [w as Hex] })
const buy = async (who: PrivateKeyAccount, coin: Hex, okb: string) => mined(await from(who).writeContract({ address: PORTAL, abi: flap, functionName: 'swapExactInput', args: [{ inputToken: ZERO, outputToken: coin, inputAmount: parseEther(okb), minOutputAmount: 0n, permitData: '0x' }], value: parseEther(okb), gas: 6_000_000n }))
async function sellAll(who: PrivateKeyAccount, coin: Hex) {
  const n = await holdsOf(coin, who.address)
  await mined(await from(who).writeContract({ address: coin, abi: erc, functionName: 'approve', args: [PORTAL, n] }))
  return mined(await from(who).writeContract({ address: PORTAL, abi: flap, functionName: 'swapExactInput', args: [{ inputToken: coin, outputToken: ZERO, inputAmount: n, minOutputAmount: 0n, permitData: '0x' }] }))
}

const running: { p: ChildProcess; log: () => string; name: string }[] = []
function start(name: string, cmd: string, args: string[], env: Record<string, string> = {}) {
  const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  p.stdout.on('data', d => { log += d }); p.stderr.on('data', d => { log += d })
  const it = { p, log: () => log, name }
  running.push(it)
  return it
}
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, seconds = 90): Promise<T> {
  const end = Date.now() + seconds * 1000
  let last = ''
  while (Date.now() < end) { try { const v = await f(); if (v) return v } catch (e) { last = e instanceof Error ? e.message : String(e) } await wait(700) }
  throw new Error(`${what}: not in ${seconds} seconds. ${last}`)
}
const get = async (path: string) => { const r = await fetch(site + path); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() as any : await r.text() as any } }
const api = async (path: string) => { const r = await get('/api/v1' + path); if (r.status !== 200) throw new Error(path + ' ' + JSON.stringify(r.body)); return r.body }

/** A wallet for the browser: announces itself like a real one, asks this script to sign, and only knows the local chain. */
async function person(b: Browser, who: PrivateKeyAccount, phone = false): Promise<Page> {
  const c = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone })
  await c.exposeFunction('__wallet', async (method: string, params: any[] = []) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [who.address]
    if (method === 'eth_chainId') return '0xc4'
    if (method === 'personal_sign') return who.signMessage({ message: { raw: params[0] } })
    if (method === 'eth_sendTransaction') { const x = params[0]; assert.equal(x.from.toLowerCase(), who.address.toLowerCase()); return from(who).sendTransaction({ to: x.to, data: x.data, value: BigInt(x.value ?? 0), gas: x.gas ? BigInt(x.gas) : undefined }) }
    throw new Error('This wallet does not know ' + method)
  })
  await c.addInitScript(() => {
    const provider = { request: ({ method, params }: any) => (window as any).__wallet(method, params) }
    const say = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid: 'trial', rdns: 'test.trial', name: 'Trial wallet', icon: '' }, provider } }))
    addEventListener('eip6963:requestProvider', say)
    say()
  })
  const p = await c.newPage()
  p.on('pageerror', e => { throw e })
  return p
}
const picture = async (p: Page, name: string, full = false) => { if (shots) await p.screenshot({ path: join(shots, `trial-${name}.png`), fullPage: full }) }

/** Presses through a burn the way a person does, and gives back its transaction. */
async function burn(p: Page, form: string, name: string): Promise<string> {
  await p.locator(`${form} button[type=submit]`).click()
  const it = p.locator(`${form} button`, { hasText: 'Burn it' })
  await it.waitFor({ timeout: 30_000 }).catch(async () => { throw new Error(name + ': ' + (await p.locator(`${form} .say`).textContent())) })
  await picture(p, name + '-look')
  await it.click()
  const link = p.locator(`${form} .say a`)
  await link.waitFor({ timeout: 60_000 }).catch(async () => { throw new Error(name + ': ' + (await p.locator(`${form} .say`).textContent())) })
  const href = (await link.getAttribute('href'))!
  await p.waitForNavigation({ timeout: 15_000 }).catch(() => {})
  return href.split('/').pop()!
}

let browser: Browser | undefined
try {
  // ---------------------------------------------------------------- the copy of the chain
  const anvil = start('anvil', 'anvil', ['--fork-url', process.env.XLAYER_RPC ?? 'https://rpc.xlayer.tech', '--port', String(NODE), '--chain-id', '196', '--block-time', '1', '--mnemonic-random', '--accounts', '1', '--no-storage-caching', '--quiet'])
  await until('anvil', async () => anvil.p.exitCode === null && (await pub.getBlockNumber()) > 0n, 40)
  for (const w of people) { await rpc('anvil_setBalance', [w.address, toHex(parseEther(w === whale ? '2000' : '50'))]); await rpc('anvil_setCode', [w.address, '0x']) }
  // The copy fetches every old number one by one, so the site is started with a short look back that holds little more than this coin.
  await wait(25_000)
  ok(`a local copy of X Layer at block ${await pub.getBlockNumber()}`)

  // ---------------------------------------------------------------- the coin, launched like anybody launches one
  const init = keccak256(encodePacked(['bytes', 'address', 'bytes'], ['0x3d602d80600a3d3981f3363d3d373d3d3d363d73', TAX_IMPL, '0x5af43d82803e903d91602b57fd5bf3']))
  let salt = keccak256(toHex('census trial ' + Date.now())), coin: Hex
  while (!(coin = getContractAddress({ opcode: 'CREATE2', from: PORTAL, salt, bytecodeHash: init })).toLowerCase().endsWith('7777')) salt = keccak256(encodeAbiParameters([{ type: 'bytes32' }], [salt]))
  const first = parseEther('5')
  await mined(await from(dev).writeContract({
    address: PORTAL, abi: flap, functionName: 'newTokenV6', value: first,
    args: [{ name: 'Census', symbol: 'CENSUS', meta: 'bafkreibwjuzzns6yf4wytfr5nk6vujb4yja4iejff2k76nshn2z5jkmiy4', dexThresh: 1, salt, migratorType: 1, quoteToken: ZERO, quoteAmt: first, beneficiary: dev.address, permitData: '0x', extensionID: ('0x' + '0'.repeat(64)) as Hex, extensionData: '0x', dexId: 0, lpFeeProfile: 0, buyTaxRate: 300, sellTaxRate: 300, taxDuration: BigInt(3650 * 86400), antiFarmerDuration: 0n, mktBps: 10_000, deflationBps: 0, dividendBps: 0, lpBps: 0, minimumShareBalance: 0n, dividendToken: ZERO, commissionReceiver: ZERO, tokenVersion: 6 }],
  }))
  assert.ok((await holdsOf(coin, dev.address)) > 0n)
  ok(`a test coin launched through the real Flap portal, ${coin}`)

  // ---------------------------------------------------------------- the burn contract, with the owner's script
  const c = JSON.parse(readFileSync(join(root, 'config', 'census.json'), 'utf8')), at = join(dir, 'config.json')
  // only the waiting times are shorter than on the real site, so that a vote fits into this run
  Object.assign(c.takeover, { confirmSeconds: 5, checkEverySeconds: 5 })
  Object.assign(c.vote, { hours: 100 / 3600, standHours: 60 / 3600, heldHoursBefore: 0 })
  writeFileSync(at, JSON.stringify(c))
  const d = start('deploy', process.execPath, ['scripts/deploy.ts', coin], { CENSUS_CONFIG: at, RPC_XLAYER: node, DEPLOY_KEY: (JSON.parse(readFileSync(file, 'utf8')) as string[])[0]! })
  await new Promise(r => d.p.on('exit', r))
  assert.equal(d.p.exitCode, 0, d.log())
  const filled = JSON.parse(readFileSync(at, 'utf8')).coin, burner = filled.burners[0].address as Hex
  assert.equal(filled.address.toLowerCase(), coin.toLowerCase())
  assert.ok(!d.log().includes((JSON.parse(readFileSync(file, 'utf8')) as string[])[0]!.slice(2)))
  ok(`the burn contract deployed with scripts/deploy.ts, ${burner}. ${d.log().match(/about [\d.e-]+ OKB/)?.[0]}`)

  // ---------------------------------------------------------------- the site, with nothing changed but the config
  const web = start('site', process.execPath, ['src/main.ts'], { CENSUS_CONFIG: at, DATA_DIR: dir, PORT: String(SITE), TRUST_PROXY: '1', RPC_XLAYER: node, CENSUS_CHAINS: 'xlayer,base', CENSUS_BACKFILL_HOURS: '0.012' })
  const base = `/t/xlayer/${coin.toLowerCase()}`
  await until('the site', async () => (await get('/health')).status === 200, 30)
  await until('the coin on the board', async () => (await api(`/tokens/xlayer/${coin.toLowerCase()}`)).price_usd, 90)
  assert.match((await get('/')).body, /\/board/)
  assert.doesNotMatch((await get('/census')).body, /has not been launched yet/)
  assert.ok((await get('/census')).body.toLowerCase().includes(burner.toLowerCase()))
  ok('the site knows the coin and the contract, and the coin has a price')

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? join(homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-x64/chrome-headless-shell'), args: ['--disable-gpu', '--use-mock-keychain', '--renderer-process-limit=3'] })
  const A = await person(browser, alice), B = await person(browser, bob, true), D = await person(browser, dev)
  // somebody else just watches the coin's page
  const eye = await person(browser, whale)
  await eye.goto(site + base)
  await A.goto(`${site}${base}/unlock`)
  await A.locator('input[value=part]').check()
  await A.locator('input[name=amount]').fill('0.3')
  const dead0 = await holdsOf(coin, DEAD), t1 = await burn(A, '[data-burn=page]', 'part')
  ok(`Alice burned a part of 0.3 OKB in the browser, ${t1}`)
  assert.equal((await api(`/tokens/xlayer/${coin.toLowerCase()}/page`)).full, false)

  await B.goto(`${site}${base}/unlock`)
  assert.match((await B.locator('.unlock').textContent())!, /0\.3 of 1 OKB burned/)
  const before = await pub.getBalance({ address: bob.address }), t2 = await burn(B, '[data-burn=page]', 'rest')
  const paid = before - (await pub.getBalance({ address: bob.address }))
  assert.ok(paid >= parseEther('0.7') && paid < parseEther('0.701'), String(paid))
  await until('the page on', async () => /The full page is on/.test((await get(base + '/unlock')).body), 30)
  ok(`Bob paid the missing 0.7 OKB on a phone sized screen, the page is on, ${t2}`)
  const eyes = await eye.locator('body').innerText()
  await picture(eye, 'watching')
  assert.match(eyes, /Holders paid|Dev paid|Paid|Show|changed/i)

  // ---------------------------------------------------------------- the developer writes on it
  await D.goto(`${site}${base}/edit`)
  const logo = new PNG({ width: 256, height: 256 })
  for (let i = 0; i < logo.data.length; i += 4) { const x = (i / 4) % 256, y = Math.floor(i / 1024); logo.data.set([240, 170 + (x >> 2), 60 + (y >> 2), 255], i) }
  await D.locator('input[name=logo]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG.sync.write(logo) })
  await until('the logo', async () => /Ready/.test((await D.locator('.drop--logo').textContent())!), 60)
  await D.locator('textarea[name=text]').fill('A test coin on a local copy of the chain.\nIts page was paid by two wallets.')
  await D.locator('.linkrow input').first().fill('https://example.org/')
  await D.locator('#edit [type=submit]').click()
  await until('the text', async () => (await get(base)).body.includes('Its page was paid by two wallets.'), 30)
  ok('the developer signed the text, a link and a logo, and it is live')

  // somebody who is not the developer cannot
  await A.goto(`${site}${base}/edit`)
  await A.locator('textarea[name=text]').fill('Alice was here')
  await A.locator('#edit [type=submit]').click()
  await until('the refusal', async () => (await A.locator('#edit > .say').getAttribute('class'))?.includes('bad') || /bad/.test((await A.locator('#edit > .say').evaluate(e => e.outerHTML))), 20)
  assert.ok(!(await get(base)).body.includes('Alice was here'))
  ok(`Alice cannot: "${await A.locator('#edit > .say').textContent()}"`)

  // ---------------------------------------------------------------- a question and its answer
  await A.goto(site + base)
  const ask = '[data-burn=question]'
  await A.locator('.tabs__n a', { hasText: /Ask|Question/ }).click()
  await A.locator(`${ask} textarea`).fill('Will the liquidity stay where it is?')
  const t3 = await burn(A, ask, 'question')
  await until('the question', async () => (await get(base)).body.includes('Will the liquidity stay where it is?'), 30)
  ok(`Alice asked a question for 0.02 OKB, ${t3}`)
  await D.goto(site + base)
  await D.locator('.tabs__n a', { hasText: /Ask|Question/ }).click()
  await picture(D, 'answer', true)
  await D.locator('[data-answer]').first().click()
  await D.locator('#answer textarea').fill('Yes, it is burned already.')
  await D.locator('#answer .btn--lamp').click()
  await until('the answer', async () => (await get(base)).body.includes('Yes, it is burned already.'), 30)
  ok('the developer answered with a free signature')

  // ---------------------------------------------------------------- a call on a real token of the real chain
  let real: any = null
  for (let i = 0; i < 5 && !real?.data; i++) { if (i) await wait(13_000); real = await fetch('https://api.geckoterminal.com/api/v2/networks/x-layer/trending_pools?page=1', { headers: { accept: 'application/json' } }).then(r => r.json() as any).catch(() => null) }
  let called = ''
  for (const x of (real?.data ?? []).slice(0, 12)) {
    const a = String(x.relationships.base_token.data.id).split('_')[1]!.toLowerCase()
    if (Number(x.attributes.reserve_in_usd) < 8000 || c.chains[0].stables.includes(a)) continue
    const t = await until('a price', async () => { const t = await api('/tokens/xlayer/' + a); return t.price_usd && t.liquidity_usd !== null ? t : null }, 25).catch(() => null)
    console.log('   ', x.attributes.name, t?.liquidity_usd, t?.holders)
    if (t && (await get(`/t/xlayer/${a}`)).body.includes('data-burn="call"')) { called = a; break }
  }
  if (called) {
    await B.goto(`${site}/t/xlayer/${called}`)
    const f = '[data-burn=call]'
    await B.locator('.tabs__n a', { hasText: /Call/ }).click()
    const t4 = await burn(B, f, 'call')
    await until('the call', async () => (await api('/calls')).calls.find((x: any) => x.tx === t4 || JSON.stringify(x).includes(t4)), 30)
    ok(`Bob called ${called} for 0.02 OKB, ${t4}`)
    const again = await fetch(site + '/burn/prepare', { method: 'POST', headers: { 'content-type': 'application/json', origin: site }, body: JSON.stringify({ kind: 'call', chain: 'xlayer', token: called, payer: bob.address, from: 196 }) })
    assert.equal(again.status, 409)
    ok(`a second call right after is refused before anything is paid: "${((await again.json()) as any).error}"`)
  } else console.log('--  no token was fit for a call in this short window, not tested')

  // ---------------------------------------------------------------- the curve fills and the coin moves to its pool
  for (const h of holders) await buy(h, coin, '3')
  await buy(whale, coin, '900')
  await buy(alice, coin, '1')
  const far = '0x4ed4e862860bed51a9570b96d89af5e1b0efefed'
  await A.goto(`${site}/t/base/${far}/unlock`)
  await picture(A, 'other-chain')
  const t5 = await burn(A, '[data-burn=page]', 'after-pool')
  await until('the far page', async () => /The full page is on/.test((await get(`/t/base/${far}/unlock`)).body), 40)
  const pool = await pub.readContract({ address: burner, abi: parseAbi(['function pool() view returns (address)']), functionName: 'pool' })
  assert.notEqual(pool, ZERO)
  ok(`the coin moved to its pool ${pool}, and the same buttons paid the page of a token on Base in one go, ${t5}`)

  // ---------------------------------------------------------------- the books
  const books = await api('/burns')
  const gone = (await holdsOf(coin, DEAD)) - dead0
  const sum = books.burns.reduce((a: bigint, x: any) => a + BigInt(x.burned), 0n)
  console.log('    burns', books.count, 'okb', books.okb, 'burned', books.burned, 'on the dead wallet', String(gone))
  assert.equal(BigInt(books.burned), gone)
  assert.equal(sum, gone)
  assert.equal(await pub.getBalance({ address: burner }), 0n)
  assert.equal(await holdsOf(coin, burner), 0n)
  ok('every coin the site counts is on the dead wallet, to the last digit, and the contract is empty')
  for (const t of [t1, t2, t3, t5]) assert.equal((await get('/burns/' + t)).status, 200)
  await eye.goto(site + '/burns'); await wait(1500); await picture(eye, 'burns', true)
  await eye.goto(site + '/burns/' + t2); await wait(1000); await picture(eye, 'receipt', true)
  await eye.goto(site + base); await wait(4500); await picture(eye, 'token', true)
  await eye.goto(site + '/'); await wait(1500); await picture(eye, 'home')
  ok('every receipt opens')

  // ---------------------------------------------------------------- the takeover
  await sellAll(dev, coin)
  await until('the release', async () => /The holders are voting/.test((await get(base + '/vote')).body), 90)
  ok('the developer sold everything, the page was released and the vote opened by itself')
  await A.goto(`${site}${base}/vote`)
  await A.locator('#stand textarea').fill('I have watched this coin from its first block.')
  await A.locator('#stand button').click()
  await until('the candidate', async () => (await get(base + '/vote')).body.includes('from its first block'), 45).catch(async e => { throw new Error(e.message + (await A.locator('#stand .say').textContent())) })
  const act = async (who: PrivateKeyAccount, action: string, data: object) => {
    const post = async (path: string, body: object) => { const r = await fetch(site + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: site, 'x-forwarded-for': `10.9.0.${people.indexOf(who)}` }, body: JSON.stringify(body) }), j = await r.json() as any; if (!r.ok) throw new Error(j.error); return j }
    const m = await post('/act/message', { action, chain: 'xlayer', token: coin.toLowerCase(), wallet: who.address.toLowerCase(), data })
    return post('/act/send', { act: m.act, signature: await who.signMessage({ message: m.message }) })
  }
  await A.reload()
  await A.locator('[data-vote]').first().click()
  await until("Alice's vote", async () => /<b>1<\/b> wallet voted/.test((await get(base + '/vote')).body), 20)
  await assert.rejects(act(dev, 'vote', { choice: alice.address.toLowerCase() }))
  for (const h of holders) { await act(h, 'vote', { choice: alice.address.toLowerCase() }); await wait(100) }
  await picture(A, 'vote', true)
  await until('the result', async () => /Run by holders/.test((await get(base + '/vote')).body), 180)
  ok(`${holders.length + 1} holders voted, Alice runs the page. The developer had no vote`)
  await A.goto(`${site}${base}/edit`)
  await A.locator('textarea[name=text]').fill('Written by the runner the holders chose.')
  await A.locator('#edit [type=submit]').click()
  await until("the runner's text", async () => (await get(base)).body.includes('Written by the runner the holders chose.'), 30)
  await assert.rejects(act(dev, 'edit', { text: 'The old developer again', links: [], logo: null, banner: null }))
  await eye.goto(site + base); await wait(2500); await picture(eye, 'taken', true)
  ok('the runner wrote on the page, the old developer cannot any more')

  // ---------------------------------------------------------------- start again from the same data folder
  const sums = JSON.stringify([books.count, books.burned])
  web.p.kill('SIGTERM')
  await new Promise(r => web.p.on('exit', r))
  start('site again', process.execPath, ['src/main.ts'], { CENSUS_CONFIG: at, DATA_DIR: dir, PORT: String(SITE), TRUST_PROXY: '1', RPC_XLAYER: node, CENSUS_CHAINS: 'xlayer,base', CENSUS_BACKFILL_HOURS: '0.012' })
  await until('the site again', async () => (await get('/health')).status === 200, 30)
  await wait(4000)
  const b2 = await api('/burns')
  assert.equal(JSON.stringify([b2.count, b2.burned]), sums)
  ok('after a restart nothing is counted twice and nothing is missing')
  const noise = web.log().split('\n').filter(l => /unhandled|TypeError|ReferenceError/.test(l))
  assert.deepEqual(noise, [])
  console.log(`\nAll ${step} steps passed.`)
} catch (e) {
  console.error('\nFAILED after step', step, e)
  for (const r of running) console.error(`--- ${r.name}\n` + r.log().slice(-1500))
  console.error(JSON.stringify((await get('/health').catch(() => null))?.body))
  process.exitCode = 1
} finally {
  await browser?.close()
  for (const { p } of running) if (p.exitCode === null) p.kill('SIGTERM')
  await wait(3000)
  for (const { p } of running) if (p.exitCode === null) p.kill('SIGKILL')
  console.log('data', dir)
  process.exit()
}
