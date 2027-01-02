// Docs, developers, terms, and the small files machines ask for. Every number comes from the config, so the words and the rules cannot drift apart.
import { burnReady, config, notYet, taxNote } from '../config.ts'
import { db } from '../db.ts'
import { percent, span } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { geckoHealth } from '../source/gecko.ts'
import { json, route, served } from './http.ts'
import { html, outside, shell } from './layout.ts'
import { coin } from './parts.ts'
import { listening } from './live.ts'
import { rulesList } from './act.ts'
import { chainBySlug } from '../config.ts'

const k = config.takeover, b = config.board, c = config.calls, p = config.prices, r = config.reports, pr = config.proposal
const usd = (n: number) => '$' + n.toLocaleString('en-US')
const node = config.chains.filter(x => x.mode === 'node').map(x => x.name), api = config.chains.filter(x => x.mode === 'api').map(x => x.name)
const and = (l: string[]) => (l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0] ?? '')

const docs: [string, string, string][] = [
  ['numbers', 'Where the numbers come from', html`<p>${and(node)} are read block by block: every new pool, every trade on the known exchanges, and the launch curves. Solana comes from <a href="https://jup.ag" target="_blank" rel="noopener noreferrer">Jupiter</a>, and coins on Pump.fun's curve from Solana itself. ${and(api.filter(x => x !== 'Solana'))} comes from the public lists of <a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">GeckoTerminal</a>, with volume, trades and charts. The prices of the tokens that lead those lists, and of every token somebody has open, are read by Census from their trading pools every few seconds. A pool Census cannot read keeps the price of the list. When our own reading of a chain falls more than ten minutes behind, the lists stand in until it has caught up.</p><p>Holders are counted by Census for every token it has seen from the first transfer. For older tokens the number comes from Jupiter, GoPlus or GeckoTerminal. The chart of a token that stands only in the public lists is fetched from GeckoTerminal by your own browser.</p>
    <ul class="rules"><li><b>Price.</b> From the pool with the most liquidity. A pool only counts when the exchange that made it confirms it.</li><li><b>Liquidity.</b> Twice what lies on the money side of the pool. A pile of the token itself is not liquidity.</li><li><b>Volume.</b> A trade counts at most as large as its pool. Buying and selling back in one transaction counts as nothing.</li><li><b>Holders.</b> Wallets with a balance above zero, without pools, launch contracts and burn wallets. Where it says n/a, it is not counted for that token.</li><li><b>Market cap.</b> Price times the supply that has not been burned.</li></ul>`],
  ['lists', 'How the lists are made', html`<p>Paying for a page changes nothing in any list.</p><ul class="rules"><li><b>Trending</b> weighs how many different wallets trade a token, how much, on how much liquidity, and how lately. It needs ${usd(b.minLiquidityTrendingUsd)} of liquidity and ${b.minTradersTrending} different wallets in a day.</li><li><b>New</b> shows the newest tokens that have a price.</li><li><b>Filling up</b> shows tokens still on a launch curve, the fullest first.</li><li><b>Top</b> goes by volume in 24 hours. It needs ${usd(b.minLiquidityTopUsd)} of liquidity and ${b.minTradersTrending * 2} different wallets, and volume counts only up to ${b.maxVolumeToLiquidity} times the liquidity.</li></ul>`],
  ['checks', 'The six checks', html`<ul class="rules"><li><b>Can it be sold.</b> A sale is tried out from wallets that hold the token. It is a read-only call, nothing is sent.</li><li><b>Tax.</b> Measured with the same try, on the way in and on the way out.</li><li><b>Liquidity locked.</b> Who holds the shares of the pool: a wallet nobody uses, a contract, or a person.</li><li><b>The developer.</b> What the wallets behind the token hold and what they sold.</li><li><b>Biggest holders.</b> What the ten biggest wallets hold together.</li><li><b>The contract.</b> Whether its code can be replaced, whether more tokens can be made, and who owns it.</li></ul><p>A check says what was found at that moment. What cannot be read is called not known. No check says that a token is good.</p>`],
  ['page', 'The full page', html`<p>The logo, banner, text and links of a token come on when ${p.pageOkb} OKB worth of ${coin()} is burned for its page. One wallet can pay all of it, or many can add parts of at least ${p.minPartOkb} OKB. Every part buys ${coin()} and burns it in the same transaction, so it cannot be given back, also not when the page never gets full.</p>
    <p>The page says who paid. "Dev paid" when the developer's wallet burned all of it, "Holders paid" when the payers held the token at that time, and "Community paid" in every other case. Paying gives nobody the right to write.</p>
    <h3>Who writes</h3><p>The developer's wallet, by signature. After the developer has sold out, the runner the holders voted for. If the developer never writes, somebody who paid a part can propose a page. It goes live when at least ${pr.minWallets} holders accept it within ${span(pr.hours * 3600)} and more votes are for it than against. If a token came with a text and a picture from its launch, those are shown until somebody writes. Every version stays readable.</p>`],
  ['takeover', 'When the developer sells out', html`<p>Census finds the wallet that made the token and follows it, and follows tokens it moves to fresh wallets. The page passes to the holders when all of this is true:</p>
    <ul class="rules"><li>The developer once held at least ${percent(k.meaningfulBps / 100)} of the supply.</li><li>It holds less than ${percent(k.emptyShareOfPeakBps / 100)} of what it held at most, and less than ${percent(k.emptySupplyBps / 100)} of the supply.</li><li>At least ${percent(k.soldShareBps / 100)} of what left its wallets was sold. Burning, locking and giving away are not selling.</li><li>All of that stays true for ${span(k.confirmSeconds)}.</li></ul><h3>The vote</h3>${rulesList()}`],
  ['questions', 'Questions', html`<p>A question burns ${p.questionOkb} OKB worth of ${coin()} and is shown at once. Only the developer's wallet, or the runner the holders chose, can answer, by signature. Anybody can read the signed text. A question is taken down only when it breaks the rules below, and then the reason stays in its place.</p>`],
  ['calls', 'Calls', html`<p>A call burns ${p.callOkb} OKB worth of ${coin()} and saves the price of a token under a wallet. The token needs ${usd(c.minLiquidityUsd)} of liquidity, ${c.minHolders} holders and ${span(c.minAgeMinutes * 60)} of age, and one wallet can call the same token once in ${span(c.sameTokenHours * 3600)}.</p><ul class="rules"><li>The entry is the price at the block of the burn, or the average of the half hour before if that was higher.</li><li>The result is the middle of two measurements, after ${span(c.measureHours[0]! * 3600)} and after ${span(c.measureHours[1]! * 3600)}. Each uses the average of half an hour.</li><li>If less than half of the liquidity is left, a gain counts as nothing. An empty pool is a full loss.</li><li>A single result counts at most plus ${c.capResultPct}%.</li><li>The list needs ${c.rankMinCalls} measured calls on ${c.rankMinTokens} different tokens.</li></ul><p>A call is never deleted.</p>`],
  ['reports', 'Reports', html`<p>Holders of a token, and wallets that have burned here, can report a picture, a link or a question: when a picture belongs to somebody else, a link leads to a trap, a page pretends to be another project, for nudity or worse, and for insults and threats. After ${r.hideAfterWallets} reports from different wallets a picture or a link is hidden for ${span(r.reviewHours * 3600)} while it is looked at. Pictures are also checked by a program before they are taken in. Prices, checks and the history cannot be reported away.</p>`],
  ['burning', 'Burning', html`<p>Every payment goes to one contract on X Layer. It buys ${coin()}, sends what it bought to a wallet nobody has a key to, and returns what is left over, all in one transaction. The contract has no owner and keeps no balance.${taxNote()} Each burn has a public receipt under <a href="/burns">Burns</a>. Payments from other chains are carried to X Layer by Relay, which takes a fee of its own.</p>${burnReady() ? '' : `<p>${notYet()} Everything else works.</p>`}`],
]
route('GET', '/docs', 'page', () => shell({
  title: 'Docs | Census', path: '/docs', about: 'How Census counts, ranks and checks tokens, and the rules for pages, votes, questions and calls.',
  body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>How Census works</h1><p>The rules behind every number and every vote. They are the same for every token.</p></header>
  <div class="docs"><nav class="docs__n" aria-label="Contents">${docs.map(([id, t]) => `<a href="#${id}">${t}</a>`).join('')}</nav><div class="docs__t">${docs.map(([id, t, x]) => `<section id="${id}"><h2 class="h2">${t}</h2>${x}</section>`).join('')}</div></div></div></section>`,
}))

const calls: [string, string][] = [
  ['/chains', 'The chains Census covers.'], ['/tokens?list=trending&chain=xlayer', 'A list: trending, new, curve or top. Filters: chain, min_liquidity, min_volume, min_holders, max_age in seconds, launchpad, full_page. sort, order, limit up to 100, page.'],
  ['/search?q=', 'Tokens by name, ticker or address.'], ['/tokens/:chain/:address', 'One token.'], ['/tokens/:chain/:address/trades', 'The last trades, up to 300.'],
  ['/tokens/:chain/:address/candles?step=300', 'Candles as [time, open, high, low, close, volume]. step is 60, 300, 900, 3600, 14400 or 86400.'], ['/tokens/:chain/:address/holders', 'How many holders, and the biggest ones.'],
  ['/tokens/:chain/:address/checks', 'The six checks with their words and marks.'], ['/tokens/:chain/:address/developer', "The developer's wallets, what they hold, and every move they made."], ['/tokens/:chain/:address/page', 'Who paid, what the page shows, who runs it, and the last vote.'],
  ['/tokens/:chain/:address/questions', 'Questions and signed answers.'], ['/tokens/:chain/:address/calls', 'Calls on this token.'], ['/tokens/:chain/:address/history', 'Everything that happened on the page.'],
  ['/burns', 'Totals and the last burns.'], ['/burns/:tx', 'One receipt.'], ['/callers', 'The ranking of callers.'], ['/callers/:wallet', 'Every call of one wallet.'], ['/calls', 'The latest calls.'],
]
route('GET', '/developers', 'page', a => {
  const h = a.req.headers.host ?? '', at = config.site.origin || (/^[a-z0-9.:-]{3,100}$/i.test(h) ? (/^(localhost|127\.)/.test(h) ? 'http://' : 'https://') + h : ''), npm = !!config.site.npm
  return shell({
    title: 'Developers | Census', path: '/developers', about: 'The public API of Census: tokens, trades, candles, checks, developer wallets, pages and burns.',
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>Build with Census</h1><p>Everything the site shows can be read over a public API. No account and no sign-up. ${config.limits.apiPerMinute} requests a minute for each address.</p></header>
    <div class="devs"><section class="fig side"><h2>Ask for a token</h2><pre>curl '${esc(at)}/api/v1/tokens?chain=xlayer&amp;limit=5'</pre><p>Answers are JSON. Exact amounts are text in the smallest unit, dollars are numbers, times are Unix seconds. An error has an <code>error</code> field that says what is wrong. When it says 429, wait the seconds in <code>retry-after</code>.</p></section>
    <section class="fig side"><h2>Live updates</h2><p>One stream of server-sent events for up to 100 tokens, by the <code>id</code> the API gives, and for burns.</p><pre>curl -N '${esc(at)}/live?burns'</pre></section>
    <section class="fig side"><h2>A live chart on your website</h2><p>One line of HTML shows the chart of any token, live. Add <code>theme=dark</code>, <code>light</code> or <code>auto</code>, and <code>view=bar</code> for a slim price bar.</p><pre>&lt;iframe src="${esc(at)}/embed/xlayer/0xToken?theme=dark" width="100%" height="520" style="border:0;border-radius:8px"&gt;&lt;/iframe&gt;</pre><a class="btn btn--line btn--sm" href="/embed">Make yours</a></section>
    ${npm ? html`<section class="fig side"><h2>In TypeScript or JavaScript</h2><pre>npm install census-client</pre><pre>import { Census } from 'census-client'

const census = new Census()
const [first] = await census.tokens({ list: 'trending', chain: 'xlayer' })
const checks = await census.checks(first.chain, first.address)</pre></section>
    <section class="fig side"><h2>In your AI assistant</h2><p>The MCP server lets an assistant look tokens up, read the checks and see what a developer did. It only reads.</p><pre>npx census-client-mcp</pre></section>` : ''}
    <section class="fig side devs__all"><h2>All addresses</h2><p>Each one starts with <code>${esc(at)}/api/v1</code>. Chains are ${[...chainBySlug.keys()].map(x => `<code>${x}</code>`).join(', ')}.</p><dl class="paths">${calls.map(([a, t]) => `<div><dt><code>${esc(a)}</code></dt><dd>${t}</dd></div>`).join('')}</dl></section>
    ${config.site.github ? `<section class="fig side"><h2>The code</h2><p>Site, readers and burn contract are open source under the MIT licence.</p><a class="btn btn--line btn--sm" href="${esc(config.site.github)}"${outside(config.site.github)}>Open GitHub</a></section>` : ''}</div></div></section>`,
  })
})

route('GET', '/terms', 'page', () => shell({
  title: 'Terms | Census', path: '/terms',
  body: html`<section class="page"><div class="wrap wrap--text"><header class="page__h"><h1>Terms</h1><p>Short, and in plain words.</p></header><div class="prose">
  <h2 class="h3">Your decision, your risk</h2><p>Census shows what is written on public chains. It is not advice, and nothing here is an offer to buy or sell. Tokens can lose all their value, often within minutes. Checks can miss things and numbers can be late or wrong. You decide what you do with your money, and you carry the loss.</p>
  <h2 class="h3">What people write here</h2><p>Pages, links, questions, answers and calls are written by the people whose wallets signed them, not by Census. Being on the board, having a full page or passing the checks is not a recommendation.</p>
  <h2 class="h3">Burning is final</h2><p>A payment buys ${coin()} and burns it at once. It cannot be returned, also not when a page is never paid in full, a question is not answered, or a page or a picture is taken down because it breaks the rules. ${coin()} gives no share, no income and no claim against anybody.</p>
  <h2 class="h3">What is not allowed on a page</h2><p>Pictures or names that belong to somebody else, links that lead to traps, pretending to be another project, nudity, insults, threats, private details of people, and anything against the law. Such things are hidden or removed, and the page's history says so.</p>
  <h2 class="h3">What Census keeps</h2><p>There are no accounts, no cookies and no trackers. Your watchlist, alerts and theme stay in your browser. When you sign or burn, your wallet address, the signed text and the signature are kept and are public. Network addresses are only held in memory for a few minutes, to limit how much one visitor can ask for.</p>
  <h2 class="h3">Services in between</h2><p>Your wallet, the exchange a trade button opens, and Relay, when you pay from another chain, are services of others with rules of their own.</p>
  <h2 class="h3">No promise of service</h2><p>Census is offered as it is. It can change, pause or stop. The burn contract on X Layer works on its own and has no owner.</p></div></div></section>`,
}))

// ---------------------------------------------------------------- for machines

interface Health { chains: { chain: string; seconds_behind: number | null; read_at: number | null; ok: boolean }[]; burns: { read_at: number | null; ok: boolean } | null }
let health: () => Health = () => ({ chains: [], burns: null })
export const setHealth = (f: () => Health) => { health = f }
const started = Date.now()
/** Answers 200 as long as the site itself works. A slow chain is shown here and does not make the host restart anything. */
route('GET', '/health', 'api', () => {
  const h = health(), g = geckoHealth()
  db.get('SELECT 1')
  return json({ ok: true, up_seconds: Math.round((Date.now() - started) / 1000), ...h, lists: { answered: g.answered, failed: g.failed, waiting: g.waiting, last_ok: g.lastOk || null }, open_streams: listening(), memory_mb: Math.round(process.memoryUsage().rss / 1048576), ...served() })
})
route('GET', '/robots.txt', 'file', () => ({ type: 'text/plain; charset=utf-8', cache: 'public, max-age=3600', body: `User-agent: *\nDisallow: /api/\nDisallow: /act/\nDisallow: /burn/\nDisallow: /live\nDisallow: /part/\nDisallow: /search\n${config.site.origin ? `Sitemap: ${config.site.origin}/sitemap.xml\n` : ''}` }))
route('GET', '/sitemap.xml', 'file', () => {
  const at = config.site.origin, l = ['/', '/board', '/takeover', '/burns', '/calls', '/census', '/docs', '/developers', '/embed', '/terms', ...config.chains.map(x => '/board?chain=' + x.slug)]
  const slug = new Map(config.chains.map(x => [x.id, x.slug])), t = db.all<{ chain: number; address: string }>('SELECT chain,address FROM tokens WHERE score>0 OR page=1 ORDER BY page DESC, score DESC LIMIT 5000').filter(x => slug.has(x.chain))
  return { type: 'application/xml; charset=utf-8', cache: 'public, max-age=3600', body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[...l, ...t.map(x => `/t/${slug.get(x.chain)}/${x.address}`)].map(x => `<url><loc>${esc(at + x)}</loc></url>`).join('')}</urlset>` }
})
route('GET', '/manifest.webmanifest', 'file', () => ({ type: 'application/manifest+json', cache: 'public, max-age=3600', body: JSON.stringify({ name: 'Census', short_name: 'Census', description: 'Every token, and who still runs it.', start_url: '/board', scope: '/', display: 'standalone', background_color: '#171012', theme_color: '#171012', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/logo.svg', sizes: 'any', type: 'image/svg+xml' }] }) }))
