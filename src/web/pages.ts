// The other pages: burns and receipts, calls and callers, takeovers, watchlist, search, and the page that explains burning.
import { burner, burnReady, chainById, chainBySlug, config, normalAddress, SOLANA } from '../config.ts'
import { db } from '../db.ts'
import { byAddress, search } from '../market/lists.ts'
import { getToken, tokenById, type Token } from '../market/store.ts'
import { searchPools } from '../source/gecko.ts'
import { meetToken, burnByTx, burns, totals, type Burn } from '../burn/indexer.ts'
import { callsBy, latestCalls, ranking, recordOf } from '../page/calls.ts'
import { questions } from '../page/ask.ts'
import { Refused } from '../auth/messages.ts'
import { ago, count, exact, parseUnits, percent, short, span, when } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { errorPage, go, json, route } from './http.ts'
import { buyHref, html, outside, shell } from './layout.ts'
import { chainChips } from './board.ts'
import { burnFigure } from './home.ts'
import { boardHead, chainName, coin, dollars, nameOf, pct, person, pic, receipt, row, searchBox, spark, time, wallet } from './parts.ts'
import { coinText, explorerAddress, explorerTx, KINDS, okbText, pathOf } from './data.ts'
import { callItem, left } from './token.ts'
import { okbUsd } from './pay.ts'
import { rulesList } from './act.ts'

// ---------------------------------------------------------------- burns

const what = (b: Burn) => (b.kind === 1 ? (BigInt(b.okb) >= pageWhole() ? 'A page' : 'Part of a page') : KINDS[b.kind]!)
const pageWhole = () => parseUnits(config.prices.pageOkb, 18)
const tokenCell = (b: Burn) => { const t = getToken(b.chain, b.token); return t ? `<a class="tk" href="${pathOf(t)}">${pic(t, 'tpic', 30)}<b>${esc(nameOf(t))}</b></a>` : `<span class="adr">${short(b.token)}</span>` }
export const burnRow = (b: Burn) => html`<li><b>${what(b)}</b>${tokenCell(b)}<span class="c-by">${person(b.payer)}</span><span class="r">${okbText(b.okb)}</span><span class="r">${coinText(b.burned)}</span><span class="r">${time(b.ts)}</span><span class="r">${receipt(b.tx, 'Receipt')}</span></li>`

route('GET', '/burns', 'page', a => {
  const t = totals(), before = /^(\d+)-(\d+)$/.exec(a.query.get('before') ?? ''), list = burns(50, before ? { ts: Number(before[1]), n: Number(before[2]) } : undefined), last = list[list.length - 1]
  const c = burnReady() ? config.coin : null
  return shell({
    title: `Burned ${coin()} | Census`, path: '/burns', scripts: ['burns'], about: `Every burn of ${coin()}, what it was for, who paid, and its public receipt.`,
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>Every burn, with its receipt</h1><p>Pages, questions and calls are paid by buying ${coin()} and burning it in the same transaction. Census never holds the money.</p></header>
    ${t.n ? html`<div class="fig nums nums--big"><div><small>${coin()} gone forever</small><b data-total="burned">${exact(t.burned, 18, 0)}</b></div><div><small>OKB spent on it</small><b data-total="okb">${exact(t.okb, 18, 3)}</b></div><div><small>Burns</small><b data-total="n">${count(t.n)}</b></div><div><small>Wallets</small><b>${count(t.wallets)}</b></div></div>
    <div class="fig"><ul class="burnrows" id="burnrows"><li class="h"><span>Burned for</span><span>Token</span><span class="c-by">Paid by</span><span class="r">Paid</span><span class="r">Burned</span><span class="r">Time</span><span></span></li>${list.map(burnRow).join('')}</ul></div>
    ${list.length === 50 ? `<div class="turn"><span></span><a class="btn btn--line btn--sm" href="/burns?before=${last!.ts}-${last!.n}">Older</a></div>` : ''}` : burnFigure()}
    <p class="src">${c ? `Check it yourself: the <a href="${esc(explorerAddress(c.chain, burner().address))}" target="_blank" rel="noopener noreferrer">burn contract</a>, and the <a href="${esc(explorerAddress(c.chain, config.flap.dead))}" target="_blank" rel="noopener noreferrer">wallet where burned tokens lie</a>, which nobody has a key to.` : `${coin()} has not been launched yet, so nothing has been burned. The figure shows how it works. <a href="/census">More about it</a>`}</p></div></section>`,
  })
})

route('GET', '/burns/:tx', 'page', a => {
  const list = /^0x[0-9a-fA-F]{64}$/.test(a.params[0]!) ? burnByTx(a.params[0]!.toLowerCase()) : []
  if (!list.length) throw new Refused('There is no burn with this transaction.', 404)
  return shell({
    title: `Burn receipt ${short(list[0]!.tx)} | Census`, path: `/burns/${list[0]!.tx}`, about: `${okbText(list[0]!.okb)} bought and burned ${coinText(list[0]!.burned)}.`,
    body: html`<section class="page"><div class="wrap wrap--text receipts">${list.map(b => { const t = getToken(b.chain, b.token), name = t ? esc(nameOf(t)) : short(b.token), q = b.kind === 2 ? questions(b.chain, b.token, 500).find(x => x.ref === b.ref) : undefined
      return html`<article class="fig rcpt rcpt--real"><div class="ttl"><h1>Burn receipt</h1><small>public</small></div><ul>
      <li><span>For</span><b>${what(b)} ${b.kind === 1 ? 'for' : b.kind === 2 ? 'about' : 'on'} ${t ? `<a href="${pathOf(t)}">${name}</a>` : name} on ${chainName(b.chain)}</b></li>${q && !q.removed ? `<li><span>Question</span><b class="long">${esc(q.body)}</b></li>` : ''}
      <li><span>Paid by</span><b>${person(b.payer)}</b></li>${b.proven ? '' : `<li><span>Sent by</span><b>${wallet(config.coin.chain, b.sender)}</b></li>`}
      <li><span>Paid</span><b>${okbText(b.okb)}${b.usd ? ` <small>about $${b.usd.toFixed(2)} then</small>` : ''}</b></li><li class="tot"><span>Bought and burned</span><b>${coinText(b.burned)}</b></li>
      <li><span>Transaction</span><b><a class="adr" href="${esc(explorerTx(config.coin.chain, b.tx))}" target="_blank" rel="noopener noreferrer">${short(b.tx)}</a></b></li><li><span>Block</span><b>${count(b.block)}</b></li><li><span>Time</span><b>${when(b.ts)}</b></li></ul>
      <p>${b.proven ? 'Bought and burned in the same transaction. The burned tokens are gone forever.' : 'The sender wrote this payer into the order. The payer has not signed it, so it counts as a payment of nobody in particular.'}</p></article>` }).join('')}<p class="turn"><a class="btn btn--line btn--sm" href="/burns">All burns</a></p></div></section>`,
  })
})

// ---------------------------------------------------------------- calls

function callRules(): string {
  const k = config.calls, [a, b] = k.measureHours as [number, number]
  return html`<ul class="rules"><li>The price is taken at the block of the burn. If the average of the half hour before was higher, that one counts.</li><li>It is measured after ${span(a * 3600)} and after ${span(b * 3600)}, each on the average of half an hour. The result is the middle of the two.</li><li>If half the liquidity has left by then, a gain counts as nothing. If the pool is empty, it is a full loss.</li><li>One result counts at most plus ${k.capResultPct}%. All calls count, the bad ones too.</li><li>The list needs ${k.rankMinCalls} measured calls on ${k.rankMinTokens} different tokens. Few calls pull a score towards zero.</li><li>Calls on a token's own developer page by its developer are shown, but do not count.</li></ul>`
}
route('GET', '/calls', 'page', () => {
  const list = ranking(60), latest = latestCalls(30), usd = dollars(config.prices.callOkb, okbUsd())
  const table = html`<div class="fig"><ul class="callers"><li class="h"><span></span><span>Caller</span><span class="r">Average result</span><span class="r c-good">Above entry</span><span class="r c-best">Best</span><span class="r c-best">Worst</span><span class="r">Calls</span></li>${list.map((c, i) => html`<li${c.ranked ? '' : ' class="is-new"'}><span class="n">${c.ranked ? i + 1 : ''}</span>${person(c.caller)}<b class="r">${c.average === null ? '<span class="mute">Not measured yet</span>' : pct(c.average)}</b><span class="r c-good">${c.settled ? `${c.good} of ${c.settled}` : ''}</span><span class="r c-best">${c.best === null ? '' : pct(c.best)}</span><span class="r c-best">${c.worst === null ? '' : pct(c.worst)}</span><span class="r">${c.calls}</span></li>`).join('')}</ul></div>`
  return shell({
    title: 'Calls and callers | Census', path: '/calls', about: 'Every call costs a burn, saves its price from the chain and cannot be deleted. The track record of everyone who calls tokens on Census.',
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>Who calls well, and who does not</h1><p>A call burns ${config.prices.callOkb} OKB worth of ${coin()}${usd}. Its price is saved at that block, and it cannot be deleted. Every wallet keeps its whole record.</p></header>
    ${list.length ? html`<div class="two-cols"><div>${table}</div><aside><section class="fig side"><h2>How it is measured</h2>${callRules()}</section></aside></div><h2 class="h2">Latest calls</h2><div class="fig"><ul class="callrows">${latest.map(c => callItem(c, getToken(c.chain, c.token), true)).join('')}</ul></div>` : html`<div class="two-cols two-cols--even"><section class="fig side"><h2>How to make one</h2><p>${burnReady() ? 'Nobody has made a call yet.' : `${coin()} has not been launched yet, so no call can be made today.`} Open a token that has at least $${(config.calls.minLiquidityUsd / 1000).toFixed(0)}k of liquidity, ${config.calls.minHolders} holders and ${span(config.calls.minAgeMinutes * 60)} of age, go to Calls, and burn. The call appears here with its price as soon as the transaction is on the chain.</p><a class="btn btn--lamp btn--sm" href="/board?tab=top">Find a token</a></section><section class="fig side"><h2>How it is measured</h2>${callRules()}</section></div>`}</div></section>`,
  })
})
route('GET', '/callers/:wallet', 'page', a => {
  const w = normalAddress(a.params[0]!.startsWith('0x') ? 1 : SOLANA, a.params[0]!)
  if (!w) throw new Refused('That is not a wallet address.', 404)
  const r = recordOf(w), list = callsBy(w), paid = db.all<Burn>('SELECT * FROM burns WHERE payer=? AND proven=1 ORDER BY ts DESC LIMIT 50', w)
  return shell({
    title: `${short(w)} | Census`, path: `/callers/${w}`, about: `Calls and burns of ${short(w)}.`, quiet: !paid.length,
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1 class="adr">${short(w)}</h1><p><button class="copy" type="button" data-copy="${w}">Copy the address</button> <a href="${esc(explorerAddress(w.startsWith('0x') ? config.coin.chain : SOLANA, w))}" target="_blank" rel="noopener noreferrer">Explorer</a></p></header>
    ${r.calls ? html`<div class="fig nums nums--big"><div><small>Average result</small><b>${r.average === null ? 'Not yet' : pct(r.average)}</b></div><div><small>Above entry</small><b>${r.settled ? `${r.good} of ${r.settled}` : 'Not yet'}</b></div><div><small>Worst</small><b>${r.worst === null ? 'Not yet' : pct(r.worst)}</b></div><div><small>Calls</small><b>${r.calls}</b></div></div><h2 class="h2">Every call of this wallet</h2><div class="fig"><ul class="callrows">${list.map(c => callItem(c, getToken(c.chain, c.token), true)).join('')}</ul></div>` : ''}
    <h2 class="h2">What it burned for</h2>${paid.length ? `<div class="fig"><ul class="burnrows"><li class="h"><span>Burned for</span><span>Token</span><span class="c-by">Paid by</span><span class="r">Paid</span><span class="r">Burned</span><span class="r">Time</span><span></span></li>${paid.map(burnRow).join('')}</ul></div>` : '<p class="none">This wallet has not burned anything here.</p>'}</div></section>`,
  })
})

// ---------------------------------------------------------------- takeovers

route('GET', '/takeover', 'page', () => {
  const at = Math.floor(Date.now() / 1000), pagesOf = (sql: string, ...x: any[]) => db.all<{ chain: number; token: string }>(sql, ...x).map(p => getToken(p.chain, p.token)).filter((t): t is Token => !!t)
  const votes = db.all<{ chain: number; token: string; closes: number; id: number }>("SELECT chain,token,closes,id FROM rounds WHERE state='open' ORDER BY closes LIMIT 30"), run = pagesOf("SELECT chain,token FROM pages WHERE run_by='holder' ORDER BY released_at DESC LIMIT 30")
  // Developers who sold out lately, on tokens that still trade. This list needs nobody to have paid for anything.
  const sold = db.all<{ token: number; since: number; peak: string; sold: string }>(`SELECT d.token,d.since,d.peak,d.sold FROM devs d JOIN tokens t ON t.id=d.token WHERE d.state='sold' AND d.since>? AND t.last_trade>? AND t.liquidity>=? AND (t.traders24h>=20 OR t.traders24h=0) ORDER BY t.liquidity DESC LIMIT 40`, at - 3 * 86400, at - 21600, 500)
  const share = (t: Token, v: string) => { const s = BigInt(t.supply); return percent(s > 0n ? Number((BigInt(v) * 1000000n) / s) / 10000 : 0) }
  return shell({
    title: 'Takeovers | Census', path: '/takeover', about: 'Tokens whose developer has sold everything, pages the holders vote on right now, and pages run by holders.',
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>When the developer sells out</h1><p>Census follows the wallets behind a token. When they have sold practically everything, the page passes to the people who still hold it.</p></header>
    ${votes.length ? `<h2 class="h2">Holders are voting</h2><div class="fig"><ul class="soldrows">${votes.map(v => { const t = getToken(v.chain, v.token); return t ? `<li><a class="tk" href="${pathOf(t)}/vote">${pic(t)}<span><b>${esc(nameOf(t))}</b><small>${esc(t.symbol)} on ${chainName(t.chain)}</small></span></a><span>${db.get<{ n: number }>('SELECT count(*) n FROM ballots WHERE round=?', v.id)!.n} wallets voted</span><span class="r">${left(v.closes)} left</span><a class="btn btn--line btn--sm" href="${pathOf(t)}/vote">Vote</a></li>` : '' }).join('')}</ul></div>` : ''}
    ${run.length ? `<h2 class="h2">Run by holders</h2><div class="fig board">${boardHead('normal')}<div class="rows">${run.map((t, i) => row(t, i + 1)).join('')}</div></div>` : ''}
    <div class="two-cols"><div><h2 class="h2">Sold out in the last three days</h2>${sold.length ? html`<div class="fig"><ul class="soldrows">${sold.map(s => { const t = tokenById(s.token)!; return html`<li><a class="tk" href="${pathOf(t)}">${pic(t)}<span><b>${esc(nameOf(t))}</b><small>${esc(t.symbol)} on ${chainName(t.chain)}</small></span></a><span>Held ${share(t, s.peak)}, sold it ${ago(s.since)}</span><span class="r">${pct(t.ch24h)}</span>${spark(t.spark, t.ch24h, 90, 30)}<a class="btn btn--line btn--sm" href="${pathOf(t)}/vote">Evidence</a></li>` }).join('')}</ul></div><p class="src">Tokens that still trade, with at least $500 of liquidity, by liquidity. Read from the chain by Census.</p>` : '<p class="none">No developer of a token that still trades has sold everything in the last three days, as far as we have read. Open a token to see what its developer holds.</p>'}</div>
    <aside><section class="fig side"><h2>How a vote works</h2>${rulesList()}</section><section class="fig side"><h2>What does not count as selling</h2><p>Moving tokens to a fresh wallet: that wallet is followed. Burning them. Putting them into a contract, a locker for example. Giving small amounts away. A developer who never held anything is shown as exactly that.</p></section></aside></div></div></section>`,
  })
})

// ---------------------------------------------------------------- watchlist and search

route('GET', '/watchlist', 'page', () => shell({
  title: 'Watchlist | Census', path: '/watchlist', quiet: true, scripts: ['watch'],
  body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>Your watchlist</h1><p>Kept in this browser only. No account, and nobody else sees it.</p></header>
  <div class="fig board" id="watched" hidden>${boardHead('normal')}<div class="rows" id="rows"></div></div>
  <div class="fig empty" id="nowatch"><h2 class="h3">Nothing here yet</h2><p>Open a token and press Watch. It shows up here with its price, live.</p><a class="btn btn--lamp btn--sm" href="/board">Open the screener</a></div>
  <section class="alertbox" id="alertbox" hidden><h2 class="h2">Price alerts</h2><div class="fig"><ul class="alerts" id="alerts"></ul></div><p class="src">Alerts work while Census is open in a tab.</p></section></div></section>`,
}))
/** The browser remembers tokens by chain and address, `xlayer:0x...`, which stay the same for ever. */
const named = (q: URLSearchParams) => (q.get('t') ?? '').split(',').slice(0, 100).map(x => { const [s, a] = x.split(':'), c = chainBySlug.get(s ?? ''), n = c && normalAddress(c.id, a ?? ''); return n ? getToken(c.id, n) : undefined }).filter((t): t is Token => !!t)
route('GET', '/watchlist/rows', 'page', a => ({ cache: 'no-store', body: named(a.query).map((t, i) => row(t, i + 1)).join('') }))
route('GET', '/watchlist/now', 'api', a => json(named(a.query).map(t => ({ k: chainById.get(t.chain)!.slug + ':' + t.address, id: t.id, raw: t.price }))))

const isAddress = (q: string) => /^0x[0-9a-fA-F]{40}$/.test(q) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)
/** An address nobody has asked for yet is looked up on every chain it can live on. */
async function lookUp(q: string): Promise<Token[]> {
  const have = byAddress(q)
  if (have.length) return have
  const on = config.chains.filter(c => normalAddress(c.id, q))
  return (await Promise.all(on.map(c => meetToken(c.id, normalAddress(c.id, q)!).catch(() => null)))).filter((t): t is Token => !!t && (!!t.name || !!t.symbol))
}
route('GET', '/search', 'page', async a => {
  const q = (a.query.get('q') ?? '').trim().slice(0, 100), c = chainBySlug.get(a.query.get('chain') ?? '')
  let list: Token[] = []
  if (isAddress(q)) {
    list = await lookUp(q)
    if (list.length === 1) return go(pathOf(list[0]!))
  } else if (q) {
    list = search(q, c?.id, 60)
    // a second look outside when our own books know little about it, for as long as somebody is willing to wait
    if (list.length < 5) { await Promise.race([searchPools(q, c).catch(() => []), new Promise(r => setTimeout(r, list.length ? 1500 : 5000))]); list = search(q, c?.id, 60) }
  }
  return shell({
    title: q ? `${q} | Census` : 'Search | Census', path: '/search', quiet: true,
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>${q ? `Tokens for ${esc(q)}` : 'Search'}</h1><p>${q && list.length ? 'The best known first. Anybody can copy a name, so compare the address before you trust one.' : 'By name, ticker or address, on all six chains.'}</p></header>${searchBox(q, true)}
    ${q ? `<div class="searchchips">${chainChips(c?.slug, s => `/search?q=${encodeURIComponent(q)}${s ? '&chain=' + s : ''}`)}</div>` : ''}
    ${list.length ? `<div class="fig board">${boardHead('normal')}<div class="rows" id="rows">${list.map((t, i) => row(t, i + 1)).join('')}</div></div>` : q ? `<p class="none">${isAddress(q) ? 'There is no token at this address on our six chains.' : 'Nothing found with this name. The address of a token always works.'}</p>` : ''}</div></section>`,
  })
})

// ---------------------------------------------------------------- the coin, explained

route('GET', '/census', 'page', () => {
  const p = config.prices, native = okbUsd(), ready = burnReady(), usd = (o: string) => (native ? `about $${(Number(o) * native).toFixed(Number(o) * native < 10 ? 2 : 0)}` : '')
  const line = (name: string, o: string, text: string) => `<li><div><b>${name}</b><p>${text}</p></div><span><b>${o} OKB</b><small>${usd(o)}</small></span></li>`
  return shell({
    title: `How burning ${coin()} works | Census`, path: '/census',
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h page__h--big"><h1>One coin, burned for three things.</h1><p>${ready ? `${coin()} trades on X Layer.` : `${coin()} has not been launched yet, so nothing can be burned today. Everything else on Census works.`} Looking at tokens is free. ${coin()} is burned when somebody wants to say something on a page.</p>${ready ? `<p class="page__cta"><a class="btn btn--lamp" href="${esc(buyHref())}"${outside(buyHref())}>Buy ${coin()}</a><a class="btn btn--line" href="/burns">See every burn</a></p>` : '<p class="page__cta"><a class="btn btn--lamp" href="/board">Open the screener</a><a class="btn btn--line" href="/docs">Read the rules</a></p>'}</header>
    <ul class="fig prices">${line('A full page', p.pageOkb, "Switches on a token's logo, banner, text and links. One wallet can pay it all, or many can add parts of at least " + p.minPartOkb + ' OKB.')}${line('A question', p.questionOkb, "Puts a question on a token's page. It stays there, with or without an answer.")}${line('A call', p.callOkb, 'Saves the price of a token at that block under your wallet, and follows it for a week.')}</ul>
    ${burnFigure()}
    <div class="thirds"><section><h2 class="h3">What happens when you press burn</h2><ol class="num"><li>Your wallet shows one transaction to the burn contract, with the OKB you chose.</li><li>The contract buys ${coin()} with it, on Flap's curve or in the pool, wherever it trades.</li><li>What was bought goes to a wallet nobody has a key to, in that same transaction.</li><li>If anything is left over, it goes back to you, also in that transaction.</li></ol></section>
    <section><h2 class="h3">What protects your payment</h2><p>Before you sign, the whole transaction is tried out and you see how much would be burned. If the price moves by more than ${p.slippageBps / 100}% before it arrives, it does not go through and you keep your OKB.</p><p>The contract keeps no balance. It has no owner and no function to change its prices or where the money goes.</p></section>
    <section><h2 class="h3">Paying from another chain</h2><p>You can pay with the coin of Solana, Robinhood Chain, Ethereum, Base or BNB Chain. Relay, a payment service, carries it to X Layer and hands it to the burn contract there. You sign once so the burn carries your name, and once for the payment.</p><p>Relay takes a fee of its own, which is part of the amount you see.</p></section></div>
    ${ready ? `<p class="src">${coin()} <button class="copy" type="button" data-copy="${config.coin.address}"><span class="adr">${config.coin.address}</span></button> Burn contract <a class="adr" href="${esc(explorerAddress(config.coin.chain, burner().address))}" target="_blank" rel="noopener noreferrer">${burner().address}</a></p>` : ''}</div></section>`,
  })
})

errorPage((_a, status, text) => shell({ title: `${status === 404 ? 'Not found' : 'Not now'} | Census`, path: '/error', quiet: true, body: html`<section class="page"><div class="wrap wrap--text"><header class="page__h"><h1>${status === 404 ? 'Nobody lives here.' : 'That did not work.'}</h1><p>${esc(text)}</p></header>${searchBox('', true)}<p class="turn"><a class="btn btn--line btn--sm" href="/board">Open the screener</a></p></div></section>` }))
