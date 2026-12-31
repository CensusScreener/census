// The homepage. The board shows real tokens. The figures below it explain with invented ones.
import { burnReady, config } from '../config.ts'
import type { Token } from '../market/store.ts'
import { exact, parseUnits, span } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { asset, route } from './http.ts'
import { board, firstTab } from './board.ts'
import { burnHref, buyHref, html, outside, shell } from './layout.ts'
import { photo } from './photos.ts'
import { coin, searchBox } from './parts.ts'

const t = (n: string) => asset(`tokens/t${n}.jpg`)
/** A share of the page price, written in OKB, for the figure of holders paying together. */
const share = (percent: bigint) => exact((parseUnits(config.prices.pageOkb, 18) * percent) / 100n, 18, 4) + ' OKB'

function boardSection(): string {
  const b = board(firstTab(), 10)
  return html`<section class="floor" id="screener"><div class="wrap">
    <div class="board-top rv"><h2>Price, trades and holders for every token.</h2>
      <p class="lede">Census gives every token a page of its own. New, trending and top lists, search and filters. Looking is free, and nobody pays to be on the board. X Layer comes first, then Solana, Robinhood Chain, Ethereum, Base and BNB Chain.</p></div>
    <div class="rv">${b}</div>
    <p class="board-more rv"><a class="btn btn--line" href="/board">All tokens <span class="arr">&rarr;</span></a></p>
  </div></section>`
}

function pages(): string {
  return html`<section class="floor floor--2" id="pages"><div class="wrap">
    <div class="unlock-head rv"><h2>Burn ${coin()} to switch on the full page.</h2>
      <p class="lede">Price, chart and checks are on every page from the start. The logo, banner, text and links come on when ${coin()} is burned for them. The money buys ${coin()} and burns it in the same transaction.</p></div>
    <ol class="steps4 rv" id="steps4">
      <li data-s="1" class="on"><b><em>1</em>Find the token</b><p>Every token already has a page. Search the name, ticker or address.</p></li>
      <li data-s="2" class="on"><b><em>2</em>Pay alone or together</b><p>One wallet can pay for it all, or holders can each add a part.</p></li>
      <li data-s="3" class="on"><b><em>3</em>Buy and burn at once</b><p>Each payment buys ${coin()} and burns it in one transaction.</p></li>
      <li data-s="4" class="on"><b><em>4</em>The page comes on</b><p>Logo, banner, text and links appear, with who paid for them.</p></li></ol>
    <figure class="fig tpage rv" id="tpage" data-s="4">
      <div class="tpage__main">
        <div class="tpage__banner"><div class="tpage__bare">This page has no logo, banner, text or links yet.</div>${photo('second', 'tpage__ph')}</div>
        <div class="tpage__id"><img class="lit4" src="${t('05')}" alt=""><div><b>Quillmoth</b><small>QMTH on X Layer</small></div><span class="who lit4"><i class="glyph lit"></i>Dev paid</span></div>
        <p class="tpage__about lit4">A reading club that funds small print runs of books by its holders. Each run is voted on, printed and posted to the people who backed it.</p>
        <div class="tpage__links lit4"><span class="chip">Website</span><span class="chip">X</span><span class="chip">Docs</span><span class="chip">Contract 0x9d21...b6f0</span></div>
        <div class="tpage__chart"><svg viewBox="0 0 800 150" preserveAspectRatio="none" id="tchart" aria-hidden="true"></svg></div>
        <div class="tpage__stats"><div><small>Price</small><b>$0.04127</b></div><div><small>Volume</small><b>$1.84M</b></div><div><small>Liquidity</small><b>$612k</b></div><div><small>Market cap</small><b>$41.2M</b></div><div><small>Holders</small><b>18,204</b></div></div>
      </div>
      <div class="tpage__side"><h3>Turn on the full page</h3>
        <div class="opt sel"><b>Pay for it all</b><span>One wallet, one transaction.</span></div>
        <div class="opt"><b>Pay together</b><span>Holders each burn a part until it is full.</span></div>
        <div class="txline">Wallet <b class="adr">0x7c4e...19ab</b> bought ${coin()} and burned it in one transaction. <b>Receipt <span class="adr">0x5be1...c9a4</span></b></div>
        <div class="onlist"><span><i class="glyph lit"></i>Logo</span><span><i class="glyph lit"></i>Banner</span><span><i class="glyph lit"></i>Text</span><span><i class="glyph lit"></i>Links</span></div>
        <div class="done"><i></i>Full page on. Dev paid.</div></div>
    </figure>
  </div></section>`
}

function together(): string {
  const parts: [string, string, bigint][] = [['0x91b2...e07c', '0x18ac...02d1', 30n], ['0x3fa9...d210', '0xc4f0...7b3e', 25n], ['0xa90e...41f6', '0x77d3...e9a0', 20n], ['0x52c1...7d03', '0x0be6...5c18', 15n], ['0xd6e8...30bb', '0x9a41...f2c7', 10n]]
  return html`<section class="floor" id="together"><div class="wrap split">
    <figure class="fig pool rv" id="pool">
      <div class="pool__top"><div class="tk"><img class="tpic" src="${t('02')}" alt=""><div><b>Tallowbrook</b><small>TLWB on Ethereum</small></div></div><span class="pool__state" id="poolState"><i class="glyph lit"></i>Holders paid</span></div>
      <div class="cells" id="cells"></div>
      <ul class="pool__list" id="poolList">${parts.map(([w, r, p]) => `<li><span class="adr">${w}</span><small>Receipt ${r}</small><b>${share(p)}</b></li>`).join('')}</ul>
      <p class="pool__foot">Every part was bought and burned the moment it was paid.</p></figure>
    <div class="rv"><h2>No developer around? The holders can pay.</h2>
      <p class="lede">One person can pay for the whole page, or many holders can each burn a little until it is paid in full. Every part burns at once, so nothing sits and waits. The page then says who paid.</p>
      <ul class="facts"><li>The page reads "Dev paid" or "Holders paid"</li><li>The list of who chipped in stays on the page</li><li>Each part has its own public receipt</li></ul></div>
  </div></section>`
}

function takeover(): string {
  const hour = span(config.takeover.confirmSeconds), days = span(config.vote.hours * 3600)
  return html`<section class="take slab" id="takeover">
  <div class="take__intro"><div class="wrap rv"><h2>If the developer sells everything, the holders take the page.</h2>
    <p class="lede">Census follows the developer's wallet. When it has sold the last of what it held, the page passes to the holders, and they vote on who runs it. Nobody has to report anything.</p></div></div>
  <div class="take__track" id="track"><div class="take__pin">
    <div class="take__copy"><div class="take__steps">
      <div class="tstep"><h3>Somebody is home.</h3><p>Quillmoth's page is run by the wallet that launched it. That wallet still holds 4.1% of the token.</p></div>
      <div class="tstep"><h3>The developer sells the last of it.</h3><p>Three sales and the wallet is empty. When it is still empty ${hour} later, the page is released.</p></div>
      <div class="tstep"><h3>The holders switch it back on.</h3><p>For ${days} the people who held the token vote on who runs the page. Every vote is a wallet you can see.</p></div>
      <div class="tstep on"><h3>Run by holders.</h3><p>The page is lit again and says who runs it now. The history stays visible, the developer's exit included.</p></div></div>
      <ul class="tlog" id="tlog"><li class="on"><i class="glyph lit"></i>The developer runs the page</li><li class="on"><i class="glyph lit"></i>The developer's wallet sells</li><li class="on"><i class="glyph lit"></i>The balance is zero and the page is released</li><li class="on"><i class="glyph lit"></i>Holders vote, wallet by wallet</li><li class="on"><i class="glyph lit"></i>The page is run by holders</li></ul></div>
    <figure class="wall" id="wall" aria-label="A wall of token pages. One goes dark when its developer sells, the ones around it light up as holders vote."></figure>
  </div></div></section>`
}

function said(): string {
  const p = config.prices
  return html`<section class="band" id="band">${photo('second')}
  <div class="band__text rv"><h2>What is said on a page stays on the page.</h2><p class="lede">Questions and calls cost a burn. A call is never taken down. A question only goes when it breaks the rules, and then the reason stays in its place.</p></div></section>
<section class="floor" id="ask"><div class="wrap split split--r">
  <div class="rv"><h2>Burn a little to ask the developer.</h2>
    <p class="lede">Your question goes on the token's page where every visitor reads it. The answer is signed by the developer's own wallet, so you know who wrote it. A question without an answer stays visible too.</p>
    <ul class="facts"><li>A question burns ${p.questionOkb} OKB worth of ${coin()}</li><li>Answers are signed by the developer's wallet</li><li>Silence shows as clearly as an answer</li></ul></div>
  <figure class="fig ask rv" id="askFig">
    <div class="ask__h"><b>Questions to the developer of Quillmoth</b><small>1 of 2 answered</small></div>
    <div class="q"><div class="q__m"><span>Asked by <span class="adr">0x52c1...7d03</span></span><span>Burn receipt 0x2f90...a1c4</span></div><p class="q__t">Will the liquidity stay locked after March?</p><div class="q__a">Yes. We extend it by a year before it ends and post the transaction on this page.<small><i class="glyph lit"></i>Signed by the developer's wallet <span class="adr">0x7c4e...19ab</span></small></div></div>
    <div class="q"><div class="q__m"><span>Asked by <span class="adr">0xa90e...41f6</span></span><span>Burn receipt 0xe07b...33d9</span></div><p class="q__t">Why did the team wallet move 2% of the tokens last week?</p><p class="q__none"><i class="glyph"></i>No answer yet. Asked 6 days ago.</p></div>
    <div class="compose"><div id="typed">When does the next print run open?</div><span class="btn btn--lamp btn--sm">Burn and ask</span></div></figure>
</div></section>`
}

function calls(): string {
  return html`<section class="floor floor--2" id="calls"><div class="wrap">
    <div class="calls-head rv"><h2>A call costs a burn and cannot be deleted.</h2><p class="lede">When somebody calls a token, Census saves the price at that moment and measures it a day and a week later. Good calls and bad calls stay on the record, so every caller has a real track record.</p></div>
    <figure class="fig calls rv"><div class="calls__chart">
      <div class="hd"><img class="tpic" src="${t('09')}" alt=""><div><b>Dovetail Yard</b> <small>DVTY on Base</small></div><div class="now">$0.0689</div></div>
      <div class="plot" id="plot"><svg viewBox="0 0 800 300" preserveAspectRatio="none" id="callSvg" aria-hidden="true"></svg><div class="plot__mask"></div><div class="tag tag--call">Called at <b>$0.0412</b> by <span class="adr">0x3fa9...d210</span></div><div class="tag tag--now">Up 67.2% since the call</div></div></div>
      <div class="calls__rec"><span class="ttl">Calls by <span class="adr">0x3fa9...d210</span></span><small>Every call this wallet has burned for</small>
        <ul><li><span>Dovetail Yard <small>12 days ago</small></span><small>at $0.0412</small><b class="up">+67.2%</b></li><li><span>Saltgrass <small>19 days ago</small></span><small>at $1.208</small><b class="dn">-31.0%</b></li><li><span>Loomwick <small>26 days ago</small></span><small>at $0.00271</small><b class="up">+8.4%</b></li><li><span>Brassnap <small>41 days ago</small></span><small>at $0.118</small><b class="dn">-54.5%</b></li><li><span>Glasshour <small>58 days ago</small></span><small>at $0.0093</small><b class="up">+112.6%</b></li></ul>
        <p class="calls__sum">3 of 5 calls are above their call price today.</p></div></figure>
  </div></section>`
}

function checks(): string {
  return html`<section class="floor" id="checks"><div class="wrap checks">
    <div class="rv"><h2>Six checks on every page.</h2><p class="lede gap">When you open a token, Census reads its contract and the wallets behind it and writes down what it found, in plain words. What cannot be read is called not known.</p></div>
    <figure class="phone rv" id="phone"><div class="phone__in">
      <div class="phone__top"><img class="tpic" src="${t('13')}" alt=""><div><b>Saltgrass</b><small>SLTG on X Layer</small></div><div class="pr">$0.8335<small class="dn">-2.9%</small></div></div>
      <div class="chk"><i></i><div><b>Can it be sold</b><span>Yes. A test sale went through.</span></div></div>
      <div class="chk"><i></i><div><b>Tax</b><span>0% when you buy, 1% when you sell.</span></div></div>
      <div class="chk"><i></i><div><b>Liquidity locked</b><span>99.8% is locked for good.</span></div></div>
      <div class="chk"><i class="half"></i><div><b>The developer</b><span>Holds 3.2%. Has sold 1.9% so far.</span></div></div>
      <div class="chk"><i class="half"></i><div><b>Biggest holders</b><span>The ten biggest hold 23.4%.</span><div class="hold"><u style="width:7%"></u><u style="width:4.5%"></u><u style="width:3.2%"></u><u style="width:2.6%"></u><u style="width:2%"></u><u style="width:4.1%"></u><u></u></div></div></div>
      <div class="chk"><i></i><div><b>The contract</b><span>Nobody owns it.</span></div></div>
      <div class="phone__act"><span>Watch</span><span>Alert</span><span>Trade</span></div></div></figure>
    <div class="col-r rv"><ul class="facts"><li>The same six checks on every token, full page or not</li><li>Written in plain words, with the numbers next to them</li><li>Watchlist, price alerts and a trade button, on the phone too</li></ul></div>
  </div></section>`
}

function burns(): string {
  return html`<section class="floor floor--3" id="burns"><div class="wrap">
    <div class="burn-head rv"><h2>The money buys ${coin()} and burns it. Census never holds it.</h2><p class="lede">Pages, questions and calls are all paid the same way. The payment buys ${coin()} on the market and burns it in the same transaction. Burned tokens are gone forever, and every burn leaves a public receipt.</p></div>
    ${burnFigure(' rv')}</div></section>`
}
/** On the homepage it comes in while scrolling, on other pages it is simply there. */
export function burnFigure(how = ''): string {
  return html`<figure class="fig burn${how}"><div class="flow">
      <div class="flow__line"><div class="flow__dot"></div></div>
      <div class="flow__nodes"><div><b>A wallet pays</b><span>For a page, a question or a call</span></div><div><b>It buys ${coin()}</b><span>On the open market</span></div><div><b>${coin()} is burned</b><span>Gone forever</span></div></div>
      <div class="flow__one"><span>One transaction</span></div>
      <ul class="blist"><li><span>Burned for</span><span>Token</span><span>Paid by</span><span>Receipt</span></li><li><b>Part of a page</b><span>Tallowbrook</span><span class="adr">0x91b2...e07c</span><span class="adr">0x18ac...02d1</span></li><li><b>A question</b><span>Quillmoth</span><span class="adr">0x52c1...7d03</span><span class="adr">0x2f90...a1c4</span></li><li><b>A call</b><span>Dovetail Yard</span><span class="adr">0x3fa9...d210</span><span class="adr">0x6d05...be72</span></li></ul>
      <div class="flow__note"><div><b>No stop in between</b>The payment never rests in a wallet of ours.</div><div><b>Parts burn at once</b>When holders pay together, each part burns as it arrives.</div><div><b>Anyone can check</b>The receipt links to the transaction itself.</div></div></div>
    <div class="rcpt" id="rcpt"><div class="ttl">Burn receipt <small>public</small></div>
      <ul><li><span>For</span><b>Part of Tallowbrook's page</b></li><li><span>Paid by</span><b class="adr">0x91b2...e07c</b></li><li><span>Paid</span><b>${share(30n)}</b></li><li><span>Bought</span><b>3,912.44 ${coin()}</b></li><li class="tot"><span>Burned</span><b>3,912.44 ${coin()}</b></li><li><span>Transaction</span><b class="adr">0x18ac...02d1</b></li><li><span>Time</span><b>31 Dec 2026, 14:02 UTC</b></li></ul>
      <p>Bought and burned in the same transaction.</p></div></figure>`
}

function rest(): string {
  const gh = config.site.github || '/developers'
  const faq: [string, string][] = [
    ['Is the screener free?', 'Yes. Every token has a page with price, chart, trades, volume, liquidity, market cap and holders. Nobody pays to be listed and nobody pays to look.'],
    ['Which chains does Census cover?', 'X Layer first. Then Solana, Robinhood Chain, Ethereum, Base and BNB Chain.'],
    [`What does burning ${coin()} turn on?`, "The token's logo, banner, text and links. The price, the chart and the checks are on every page either way."],
    ['Where does the money go?', `It buys ${coin()} and burns it in the same transaction. Census never holds it. Burned tokens are gone forever, and every burn has a public receipt.`],
    ['Can holders pay instead of the developer?', 'Yes. One person can pay for it all, or many holders can each burn a little until the page is paid in full. The page shows who paid and lists everybody who chipped in.'],
    ['What happens when a developer sells everything?', `Census follows the developer's wallet. If it has sold everything and stays empty for ${span(config.takeover.confirmSeconds)}, the page passes to the holders, who vote on who runs it. The history of who ran the page stays visible.`],
    ['Can a call or a question be removed?', 'A call, no. It keeps the price it was made at and its result is followed from there. A question is only taken down when it breaks the rules, and the reason stays in its place. A question without an answer stays on the page.'],
    ['Does a full page mean the token is a good buy?', 'No. A page shows facts and who stands behind them. Any token can lose all its value, and the decision to trade is yours.'],
  ]
  return html`<section class="dev slab" id="developers"><div class="wrap rv"><h2>Open source, and open to developers.</h2>
    <p>The code that counts the tokens, follows the wallets and burns the ${coin()} can be read by anyone. If you launched a token, its page is already there for you to fill in and answer on.</p>
    <div class="dev__cta"><a class="btn btn--line" href="${esc(gh)}"${outside(gh)}>${config.site.github ? 'Read the code on GitHub' : 'API and tools'} <span class="arr">&rarr;</span></a><a class="btn btn--line" href="${burnReady() ? '/search' : '/census'}">Turn on your token's page <span class="arr">&rarr;</span></a></div></div></section>
<section class="floor floor--2" id="questions"><div class="wrap faq"><div class="rv"><h2>Short answers.</h2><p class="lede gap">What people ask first about Census, answered plainly.</p></div>
    <div class="faq__list rv">${faq.map(([q, a], i) => `<details${i ? '' : ' open'}><summary>${q}<i></i></summary><p>${a}</p></details>`).join('')}</div></div></section>
<section class="close"><div class="close__photo">${photo('hero')}</div>
  <div class="close__text rv"><h2>Look up a token. See who is home.</h2><p>The board is free, and each page tells you who runs it today.</p>
    <div class="hero__cta"><a class="btn btn--lamp" href="/board">Open the screener</a><a class="btn btn--line" href="${esc(buyHref())}"${outside(buyHref())}>Buy ${coin()}</a></div></div></section>`
}

route('GET', '/', 'page', () => shell({
  title: 'Census. Every token, and who still runs it.', path: '/', home: true, scripts: ['home'],
  body: html`<section class="hero"><div class="hero__photo" id="heroPhoto">${photo('hero')}</div>
  <div class="hero__text"><h1><span>Every token.</span><span>And who still runs it.</span></h1>
    <p class="hero__sub">A free screener for six chains, where holders take over a token's page once its developer has sold out.</p>
    <div class="hero__cta"><a class="btn btn--lamp" href="/board">Open the screener</a><a class="btn btn--line" href="#takeover">How takeover works <span class="arr">&rarr;</span></a></div></div></section>
${boardSection()}${pages()}${together()}${takeover()}${said()}${calls()}${checks()}${burns()}${rest()}`,
}))
export type { Token }
void burnHref; void searchBox
