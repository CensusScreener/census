// The second key: the page where a wallet gets one, the public list of what it signed, and the addresses behind both.
import { chainById, config, keyReady } from '../config.ts'
import { db } from '../db.ts'
import { getToken, type Token } from '../market/store.ts'
import { Refused, walletFor } from '../auth/messages.ts'
import { act, ask, guardOf, headOf, keyOf, keys, keyTotals, latestSeals, live, seal, STEPS, type KeyReader, type Step } from '../key/second.ts'
import { rpcFor } from '../chain/rpc.ts'
import { count, now, short, span, when } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { json, limits, readJson, route, type Ask } from './http.ts'
import { html, ICON, shell } from './layout.ts'
import { chainName, nameOf, pic, time, tx, wallet } from './parts.ts'
import { explorerAddress, pathOf } from './data.ts'
import { findToken } from './find.ts'
import { readAct } from './act.ts'

let reader: KeyReader | null = null
export const setKeys = (r: KeyReader | null) => { reader = r }
const home = () => chainById.get(config.coin.chain)!
const ready = () => { if (!keyReady()) throw new Refused('Not found.', 404) }
const walletOf = (v: unknown) => { const w = walletFor(1, String(v ?? '')); if (!w.startsWith('0x')) throw new Refused('The second key is for EVM wallets.'); return w }
const forWallet = () => { const c = home(); return { id: c.id, name: c.name, coin: c.native, rpc: c.rpc.find(r => !process.env[`RPC_${c.slug.toUpperCase()}`] && r.url)?.url ?? null, explorer: c.explorer } }

// ---------------------------------------------------------------- what the browser asks for

const stepOf = (v: unknown): Step => { if (!STEPS.includes(v as Step)) throw new Refused('That cannot be done here.'); return v as Step }
route('GET', '/key/state', 'api', async a => { ready(); const w = walletOf(a.query.get('wallet')), k = await live(w), has = BigInt(k.key) !== 0n; return json({ wallet: w, key: has ? k.key : null, since: k.since, lost_at: k.lost_at, now: now(), pages: has ? pagesOf(w).length : 0 }) })
route('POST', '/key/ask', 'write', async a => { ready(); const d = await readJson(a); return json(await ask(stepOf(d.step), walletOf(d.wallet), typeof d.key === 'string' ? d.key : undefined)) })
/** Our wallet pays the network fee for a few of them a minute for each visitor. The rest is sent by people themselves. */
const answer = async (a: Ask, job: () => Promise<any>) => {
  if (!limits.take(a.who, 'key', 12)) throw new Refused('That was a lot at once. Please wait a moment and try again.', 429)
  const r = await job()
  if (r.tx) await reader?.until(r.tx).catch(() => {})
  return json(r.self ? { self: { to: r.to, data: r.data }, chain: forWallet() } : { tx: r.tx })
}
route('POST', '/key/send', 'write', async a => { ready(); const d = await readJson(a), w = walletOf(d.wallet); return answer(a, () => act(stepOf(d.step), w, d)) })
route('POST', '/key/seal', 'write', async a => {
  ready()
  const d = await readJson(a, 80_000), t = await findToken(String(d.act?.chain), String(d.act?.token))
  return answer(a, () => seal(t, readAct(d.act, t), String(d.signature ?? '').slice(0, 400), d.keySig))
})
/** For those who sent it themselves: is it on the chain? */
route('GET', '/key/seen', 'api', async a => {
  ready()
  const h = a.query.get('tx') ?? ''
  if (!/^0x[0-9a-fA-F]{64}$/.test(h)) throw new Refused('That cannot be read.')
  const r = await rpcFor(home()).call<any>('eth_getTransactionReceipt', [h]).catch(() => null)
  if (r?.status === '0x1') await reader?.until(h).catch(() => {})
  return json({ state: !r ? 'waiting' : r.status === '0x1' ? 'done' : 'failed' })
})

// ---------------------------------------------------------------- pages

/** The pages this wallet's key guards right now. */
function pagesOf(w: string): Token[] {
  return db.all<{ chain: number; address: string }>('SELECT t.chain,t.address FROM devs d JOIN tokens t ON t.id=d.token WHERE d.creator=? UNION SELECT chain,token address FROM pages WHERE runner=? LIMIT 60', w, w).map(x => getToken(x.chain, x.address)).filter((t): t is Token => !!t && headOf(t) === w)
}
const DID: Record<string, string> = { edit: 'Changed the page', answer: 'Answered a question', link: 'Named another wallet' }
type Row = ReturnType<typeof latestSeals>[number]
const sealRow = (s: Row) => { const t = s.token ? getToken(s.chain!, s.token) : null
  return html`<li><b>${DID[s.action ?? ''] ?? 'Signed a change'}</b>${t ? `<a class="tk" href="${pathOf(t)}">${pic(t, 'tpic', 30)}<b>${esc(nameOf(t))}</b></a>` : `<span class="adr">${short(s.page)}</span>`}<span class="c-by"><a class="adr" href="/keys/${s.wallet}">${short(s.wallet)}</a></span><span class="r">${time(s.ts)}</span><span class="r">${tx(config.coin.chain, s.tx, 'Proof')}</span></li>` }
const sealList = (l: Row[]) => html`<div class="fig"><ul class="burnrows sealrows"><li class="h"><span>What</span><span>Token</span><span class="c-by">Wallet</span><span class="r">Time</span><span></span></li>${l.map(sealRow).join('')}</ul></div>`
const contractLink = (text: string) => `<a href="${esc(explorerAddress(config.coin.chain, config.secondKey.address))}" target="_blank" rel="noopener noreferrer">${text}</a>`

route('GET', '/keys', 'page', () => {
  ready()
  // anybody may use the contract for anything, so this shows only what belongs to a page here. The API has all of it
  const n = keyTotals(), list = keys(200).filter(k => pagesOf(k.wallet).length).slice(0, 12), seals = latestSeals(200).filter(s => s.token).slice(0, 20)
  return shell({
    title: 'Second key | Census', path: '/keys', scripts: ['sign', 'keys'], about: 'Add a quantum-safe second key to the wallet behind your Census page. Every change is signed by it and checked on X Layer.',
    data: { keys: true },
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>Your page, behind a second key</h1><p>A wallet can be stolen, and strong quantum computers could one day copy its key. Add a second key, and your Census page changes only when both have signed.</p></header>
    <div class="two-cols"><div><section class="fig side keybox" id="keybox"><h2>${ICON.key}Add your second key</h2><p>For the wallet that made the token, or the one the holders chose. One key covers every page of that wallet on X Layer, Ethereum, Base, BNB Chain and Robinhood Chain.</p>
      <ol class="keysteps"><li class="on"><b>Connect</b><span>Your wallet, on any EVM chain.</span></li><li><b>Save</b><span>Your browser makes the key. Keep the file away from your wallet.</span></li><li><b>Sign</b><span>Both sign once. Then it is on.</span></li></ol>
      <div class="keybox__do"><button type="button" class="btn btn--lamp" id="keygo">Connect your wallet</button></div><p class="say" role="status" id="keysay"></p></section>
      ${seals.length ? `<h2 class="h2">Signed changes</h2>${sealList(seals)}` : ''}
      ${list.length ? `<h2 class="h2">Wallets with a second key</h2><div class="fig"><ul class="keyrows">${list.map(k => { const p = pagesOf(k.wallet); return html`<li>${ICON.key}<a class="adr" href="/keys/${k.wallet}">${short(k.wallet)}</a><span>${p.length ? p.slice(0, 3).map(t => `<a href="${pathOf(t)}">${esc(nameOf(t))}</a>`).join(', ') + (p.length > 3 ? ` and ${p.length - 3} more` : '') : 'No page yet'}</span><span class="r">${time(k.since)}</span></li>` }).join('')}</ul></div>` : ''}</div>
    <aside><section class="fig side"><h2>What it protects</h2><ul class="rules"><li>Logo, banner, text and links of the page.</li><li>Answers to questions.</li><li>Naming another wallet as the developer's.</li></ul><p>A thief who has only the wallet can do none of that.</p></section>
    <section class="fig side"><h2>If you lose the key</h2><p>Your wallet can ask to remove it. That takes seven days and stands on the page for everybody to see. If it was not you, the key stops it.</p></section>
    <section class="fig side"><h2>How it is checked</h2><p>The key is SLH-DSA, a standard for signatures made to hold up against quantum computers. X Layer checks each one in ${contractLink('a contract')} that has no owner and cannot be changed.${n.seals ? ` ${count(n.seals)} ${n.seals === 1 ? 'change' : 'changes'} checked so far.` : ''}</p><p><a href="/docs#second-key">The details</a></p></section></aside></div></div></section>`,
  })
})

route('GET', '/keys/:wallet', 'page', a => {
  ready()
  const w = walletOf(a.params[0]), k = keyOf(w), p = pagesOf(w), seals = latestSeals(60, w)
  if (!k && !seals.length) throw new Refused('This wallet has no second key.', 404)
  return shell({
    title: `Second key of ${short(w)} | Census`, path: `/keys/${w}`, about: `The second key of ${short(w)} and every change it signed.`,
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>${k ? 'Second key on' : 'Second key removed'}</h1><p>${k ? `Every change ${wallet(config.coin.chain, w)} makes to its pages is signed with this key and checked on X Layer.` : `${wallet(config.coin.chain, w)} had a second key. What it signed stays here.`}</p></header>
    ${k?.lost_at ? `<p class="runs is-vote">${ICON.key}<span><b>Reported lost.</b> The wallet asked to remove this key. It can be removed in ${span(Math.max(60, k.lost_at - now()))}. Until then it still counts, and it can say stop.</span><a href="/keys">Stop it</a></p>` : ''}
    <div class="two-cols"><div>${seals.length ? sealList(seals) : '<p class="none">It has not signed a change yet.</p>'}</div><aside>${k ? html`<section class="fig side"><h2>The key</h2><p class="keyhex">${k.key}</p><p class="mute">The public half. Added ${when(k.since)}.</p><button class="copy" type="button" data-copy="${k.key}">Copy it</button></section>` : ''}
    ${p.length ? `<section class="fig side"><h2>Pages it covers</h2><ul class="plain keypages">${p.slice(0, 20).map(t => `<li><a class="tk" href="${pathOf(t)}">${pic(t, 'tpic', 30)}<span><b>${esc(nameOf(t))}</b><small>${esc(t.symbol)} on ${chainName(t.chain)}</small></span></a></li>`).join('')}</ul></section>` : ''}
    <section class="fig side"><h2>Check it yourself</h2><p>Every proof is a transaction on X Layer. ${contractLink('The contract')} says which key a wallet has and what it signed. The signed text of each change is in the <a href="/api/v1/keys/${w}">public API</a>.</p></section></aside></div></div></section>`,
  })
})
void guardOf
