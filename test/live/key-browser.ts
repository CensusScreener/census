// The second key from the first press to a changed page, in a real browser, on a desk and on two phones.
// The contract is the stand-in of the tests. Run: node test/live/key-browser.ts [folder for pictures]
import { makeToken, travel } from '../lib/setup.ts'
import { run } from '../lib/second.ts'
import { mkdtempSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { chromium } from 'playwright-core'
import { db } from '../../src/db.ts'
import { serve } from '../../src/web/http.ts'
import { KeyReader, keyOf } from '../../src/key/second.ts'
import { setKeys } from '../../src/web/keys.ts'
import { liveRow } from '../../src/page/pages.ts'
import '../../src/web/home.ts'
import '../../src/web/board.ts'
import '../../src/web/token.ts'
import '../../src/web/act.ts'
import '../../src/web/pages.ts'
import '../../src/web/about.ts'
import '../../src/web/images.ts'
import '../../src/web/api.ts'

const out = process.argv[2] ?? '', dir = mkdtempSync(join(tmpdir(), 'ck-')), reader = new KeyReader()
setKeys(reader)
const server = await serve(0, '127.0.0.1'), url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const b = await chromium.launch({ headless: true, executablePath: process.env.CHROME ?? homedir() + '/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-x64/chrome-headless-shell', args: ['--disable-gpu', '--use-mock-keychain', '--renderer-process-limit=3'] })
let bad = 0
const ok = (what: string, yes: unknown) => { if (!yes) bad++; console.log(yes ? 'ok  ' : 'BAD ', what) }
try {
  await Promise.all([[1280, 900], [393, 852], [360, 780]].map(async ([width, height]) => {
    const { t, dev } = await makeToken(), name = (s: string) => `${width} ${s}`, errs: string[] = []
    db.run('INSERT OR IGNORE INTO pages(chain,token,on_at) VALUES(?,?,?)', t.chain, t.address, 1)
    db.run('UPDATE tokens SET page=1 WHERE id=?', t.id)
    const c = await b.newContext({ viewport: { width: width!, height: height! }, acceptDownloads: true }), p = await c.newPage()
    p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()) })
    await p.exposeFunction('walletDoes', async (method: string, params: any[]) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [dev.address]
      if (method === 'personal_sign') return dev.sign(Buffer.from(params[0].slice(2), 'hex').toString('utf8'))
      if (method === 'eth_chainId') return '0xc4'
      if (method === 'eth_sendTransaction') { const h = await run(params[0], true); travel(3); return h }
      return null
    })
    await p.addInitScript(() => { (window as any).ethereum = { request: ({ method, params }: any) => (window as any).walletDoes(method, params ?? []) } })
    const look = async (s: string) => { ok(name(s + ', nothing wider than the screen'), (await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0); if (out) await p.screenshot({ path: join(out, `key-${width}-${s.replaceAll(' ', '-')}.png`), fullPage: true }) }
    await p.goto(url + '/keys'); await look('start')
    await p.click('#keygo')
    await p.waitForSelector('text=Save the key file', { timeout: 60000 }); await look('save')
    const [d] = await Promise.all([p.waitForEvent('download'), p.click('text=Save the key file')]), file = join(dir, width + '.txt')
    await d.saveAs(file)
    const text = readFileSync(file, 'utf8')
    ok(name('the file has the wallet and the key'), text.includes(dev.address) && /census-key-[0-9a-f]{104}/.test(text))
    await p.click('text=Open the saved key'); await look('ask')
    await p.fill('dialog input[type=password]', 'census-key-' + '0'.repeat(104)); await p.click('dialog .btn')
    await p.waitForSelector('dialog .is-bad'); ok(name('a wrong key is refused'), true)
    await p.setInputFiles('dialog input[type=file]', file)
    await p.click('text=Sign and add the key', { timeout: 60000 })
    await p.waitForSelector('text=Your second key is on', { timeout: 90000 }); await look('on')
    ok(name('the key is known'), keyOf(dev.address))
    await p.click('text=See it'); await p.waitForSelector('text=Second key on'); await look('key page')
    await p.goto(`${url}/t/xlayer/${t.address}/edit`); await look('edit')
    const area = p.locator('textarea').first()
    await area.fill('We draw maps of old cities.')
    await p.locator('form button[type=submit], form .btn--lamp').last().click()
    await p.waitForSelector('dialog.keyask', { timeout: 60000 })
    ok(name('nothing is written before the key has signed'), !liveRow(t.chain, t.address)?.data?.includes('old cities'))
    await p.setInputFiles('dialog input[type=file]', file)
    for (let i = 0; i < 120 && !liveRow(t.chain, t.address)?.data?.includes('old cities'); i++) await new Promise(r => setTimeout(r, 500))
    ok(name('after both, the page is changed'), liveRow(t.chain, t.address)?.data?.includes('old cities'))
    await reader.step()
    await p.goto(`${url}/t/xlayer/${t.address}`); ok(name('the page says it has a second key'), await p.locator('.is-key').count()); await look('token')
    await p.goto(url + '/keys'); await look('list')
    await p.goto(url + '/keys/' + dev.address); ok(name('the signed change is listed'), (await p.textContent('.sealrows'))?.includes('Changed the page')); await look('signed')
    await p.goto(url + '/docs#second-key'); await look('docs')
    await p.goto(url + '/keys'); await p.click('#keygo'); await p.click('text=I have lost it', { timeout: 30000 })
    await p.waitForSelector('text=This key was reported lost', { timeout: 30000 }).catch(() => {})
    await p.waitForTimeout(2500); await p.click('#keygo'); await p.waitForSelector('button:has-text("stop it")', { timeout: 30000 }); await look('lost')
    await p.click('button:has-text("stop it")'); await p.setInputFiles('dialog input[type=file]', file)
    for (let i = 0; i < 80 && keyOf(dev.address)?.lost_at !== 0; i++) await new Promise(r => setTimeout(r, 500))
    ok(name('the key stopped its removal'), keyOf(dev.address)?.lost_at === 0)
    ok(name('no errors in the browser' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : '')), !errs.length)
  }))
} catch (e: any) { bad++; console.log('BAD ', String(e.message).slice(0, 600)) }
await b.close(); server.closeAllConnections(); server.close()
console.log(bad ? `${bad} wrong` : 'all good')
process.exit(bad ? 1 : 0)
