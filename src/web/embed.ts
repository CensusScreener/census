// A live chart of any token, made to stand on somebody else's website, and the page where its one line of code is put together.
import { chainById, config } from '../config.ts'
import { db } from '../db.ts'
import { type Token } from '../market/store.ts'
import { Refused } from '../auth/messages.ts'
import { money, price } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { asset, route, type Ask, type Reply } from './http.ts'
import { html, logo, shell } from './layout.ts'
import { nameOf, pct, pic, spark } from './parts.ts'
import { pathOf, rowData } from './data.ts'
import { chartFigure, chartToken } from './token.ts'
import { findToken } from './find.ts'

const LOOKS = ['dark', 'light', 'auto'] as const, SHAPES = ['chart', 'bar'] as const
type Look = (typeof LOOKS)[number]
export type Form = (typeof SHAPES)[number]
const HEIGHT: Record<Form, number> = { chart: 520, bar: 76 }
const one = <T extends string>(v: string | null, of: readonly T[]): T => (of.includes(v as T) ? (v as T) : of[0]!)

/** The address of this site, for code that is pasted somewhere else. */
export function siteAt(a: Ask): string {
  const h = a.req.headers.host ?? ''
  return config.site.origin || (/^[a-z0-9.:-]{3,100}$/i.test(h) ? (/^(localhost|127\.)/.test(h) ? 'http://' : 'https://') + h : '')
}
const embedPath = (t: Token) => '/embed' + pathOf(t).slice(2)

/** What stands in the frame: no menu, no wallet, nothing that could be signed or paid. Links open Census in a tab of their own. */
function frame(look: Look, form: Form, title: string, body: string, data: unknown, scripts: string[], status = 200): Reply {
  return {
    status, framed: true, cache: 'no-cache', body: html`<!DOCTYPE html>
<html lang="en" data-theme="${look === 'light' ? 'light' : 'dark'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex"><meta name="theme-color" content="#171012">
${look === 'auto' ? `<script src="${asset('js/auto.js')}"></script>` : ''}<link rel="stylesheet" href="${asset('css/site.css')}"><link rel="stylesheet" href="${asset('css/pages.css')}"><link rel="stylesheet" href="${asset('css/embed.css')}">
</head><body class="frame frame--${form}">${body}
<script type="application/json" id="data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>${scripts.map(x => `<script type="module" src="${asset('js/' + x + '.js')}"></script>`).join('')}
</body></html>`,
  }
}

route('GET', '/embed/:chain/:address', 'page', async a => {
  const look = one(a.query.get('theme'), LOOKS), form = one(a.query.get('view'), SHAPES), at = siteAt(a)
  let t: Token
  try { t = await findToken(a.params[0]!, a.params[1]!) } catch (e) {
    if (!(e instanceof Refused)) throw e
    return frame(look, form, 'Census', html`<main class="fr fr--none"><p>${esc(e.message)}</p><a href="${esc(at)}/board" target="_blank" rel="noopener">Open Census</a></main>`, {}, [], e.status)
  }
  const d = rowData(t), to = esc(at + pathOf(t)), by = `<a class="fr__by" href="${to}" target="_blank" rel="noopener" title="Open this token on Census">${logo(17)}<span>Live on Census</span></a>`
  const who = html`<a class="fr__t" href="${to}" target="_blank" rel="noopener">${pic(t, 'fr__pic', 44)}<span><b>${esc(nameOf(t))}</b><small>${esc(t.symbol)} on ${chainById.get(t.chain)!.name}</small></span></a>`
  const now = html`<div class="fr__p"><b data-f="p">${price(t.price)}</b><span><em data-f="d">${pct(t.ch24h)}</em><small>24h</small></span></div>`
  const num = (name: string, v: string, f: string) => `<div><dt>${name}</dt><dd data-f="${f}">${v}</dd></div>`
  const body = form === 'bar'
    ? html`<main class="fr fr--bar">${who}${now}${spark(t.spark, t.ch24h, 130, 34)}<dl class="fr__n">${num('Market cap', d.c, 'c')}${num('Volume', d.v, 'v')}</dl>${by}</main>`
    : html`<main class="fr"><header class="fr__h">${who}${now}</header>${chartFigure()}<footer class="fr__f"><dl class="fr__n">${num('Market cap', d.c, 'c')}${num('Liquidity', d.l, 'l')}${num('Volume, 24h', d.v, 'v')}${num('Holders', d.n, 'n')}</dl>${by}</footer></main>`
  return frame(look, form, `${nameOf(t)} ${price(t.price)} | Census`, body, { embed: true, token: chartToken(t) }, form === 'bar' ? ['site', 'frame'] : ['site', 'frame', 'chart'])
})

/** The code somebody pastes. Only things Census made itself go into it, never a token's own name: a name could carry code of its own into their site. */
export const embedCode = (at: string, t: Token, look: Look, form: Form, height = HEIGHT[form]) =>
  `<iframe src="${at}${embedPath(t)}?theme=${look}${form === 'bar' ? '&view=bar' : ''}" title="Live price chart" width="100%" height="${height}" style="border:0;border-radius:8px" loading="lazy"></iframe>`

/** The token the page starts with: the one asked for, else our own coin, else the one that leads the list. */
async function first(q: string | null): Promise<Token | undefined> {
  const [chain, address] = (q ?? '').split(':')
  if (chain && address) return findToken(chain, address)
  const c = config.coin
  if (c.address) { const own = await findToken(chainById.get(c.chain)!.slug, c.address).catch(() => undefined); if (own) return own }
  const lead = db.get<{ chain: number; address: string }>('SELECT chain,address FROM tokens WHERE price IS NOT NULL ORDER BY score DESC LIMIT 1')
  return lead && findToken(chainById.get(lead.chain)!.slug, lead.address)
}
const pick = (name: string, title: string, list: [string, string][], on: string) => html`<fieldset><legend>${title}</legend><div class="pick">${list.map(([v, n]) => `<label><input type="radio" name="${name}" value="${v}"${v === on ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div></fieldset>`

route('GET', '/embed', 'page', async a => {
  const t = await first(a.query.get('token')), at = siteAt(a)
  return shell({
    title: 'A live chart for your website | Census', path: '/embed', scripts: ['maker'], about: 'Put the live price chart of any token on your own website with one line of code. Free, for X Layer, Solana, Robinhood Chain, Ethereum, Base and BNB Chain.',
    data: t ? { maker: { at, path: embedPath(t), height: HEIGHT, chains: Object.fromEntries(config.chains.map(c => [c.slug, c.name])) } } : {},
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>Your live chart, on your own website.</h1><p>Pick a token, copy one line, paste it into your site. The price moves there as it moves here. It is free and needs no account, for every token on all six chains.</p></header>
${t ? html`<div class="maker"><div class="maker__show" id="show"><iframe src="${embedPath(t)}?theme=dark" title="How it will look" height="${HEIGHT.chart}"></iframe></div>
  <aside class="fig side maker__f"><form id="maker" autocomplete="off"><label>Token<input name="q" type="search" value="${esc(nameOf(t))}" placeholder="A name, ticker or address" spellcheck="false" maxlength="100" role="combobox" aria-expanded="false" aria-controls="found"></label><ul class="maker__l" id="found" hidden></ul>
    ${pick('view', 'Shape', [['chart', 'Chart'], ['bar', 'Price bar']], 'chart')}${pick('theme', 'Look', [['dark', 'Dark'], ['light', 'Light'], ['auto', 'As the visitor has it']], 'dark')}${pick('height', 'Height', [['420', 'Low'], ['520', 'Normal'], ['680', 'Tall']], '520')}</form><p class="mute">It is as wide as the place you put it in, on phones too.</p></aside>
  <section class="fig side maker__c"><div><h2>The line to paste</h2><pre id="code">${esc(embedCode(at, t, 'dark', 'chart'))}</pre></div><button class="btn btn--lamp" type="button" id="copy">Copy the line</button></section></div>` : '<p class="none">There is no token to show yet. Please come back in a moment.</p>'}
<div class="thirds maker__x"><section><h2 class="h3">Where it works</h2><p>Anywhere you can paste HTML: your own site, or a builder with a block for code or embeds.</p></section><section><h2 class="h3">What visitors see</h2><p>The candles, the price, market cap, liquidity, volume and holders, live. A click opens the token on Census.</p></section><section><h2 class="h3">What it cannot do</h2><p>It cannot ask for a wallet, a signature or a payment, and it sets no cookies. It only shows numbers.</p></section></div></div></section>`,
  })
})
