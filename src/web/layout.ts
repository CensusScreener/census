// The frame every page sits in.
import { burnReady, chainById, config, keyReady } from '../config.ts'
import { esc } from '../util/text.ts'
import { asset } from './http.ts'
import { tokenPath } from './data.ts'

export const html = String.raw
export const ICON = {
  github: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1.8a10.2 10.2 0 0 0-3.2 19.9c.5.1.7-.2.7-.5v-1.900c-2.800.6-3.400-1.200-3.400-1.200-.5-1.200-1.100-1.500-1.100-1.500-.9-.6.1-.6.1-.6 1 .1 1.600 1.100 1.600 1.100.9 1.600 2.400 1.100 3 .9.1-.7.4-1.100.7-1.400-2.300-.3-4.600-1.100-4.600-5a3.900 3.900 0 0 1 1-2.700c-.1-.3-.5-1.300.1-2.700 0 0 .8-.3 2.800 1a9.600 9.600 0 0 1 5 0c1.900-1.300 2.800-1 2.800-1 .6 1.400.2 2.400.1 2.700a3.900 3.900 0 0 1 1 2.700c0 3.900-2.400 4.700-4.600 5 .4.3.7.9.7 1.900v2.800c0 .3.2.6.7.5A10.200 10.200 0 0 0 12 1.800z"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.700 3h3.100l-6.800 7.700L22 21h-6.300l-4.900-6.400L5.200 21H2.100l7.200-8.300L1.700 3h6.400l4.400 5.900L17.700 3zm-1.100 16.200h1.700L7.200 4.700H5.400l11.200 14.500z"/></svg>',
  sun: '<svg class="sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2.500v2.200M12 19.300v2.200M2.500 12h2.200M19.300 12h2.200M5.300 5.300l1.500 1.500M17.200 17.200l1.500 1.500M5.300 18.700l1.500-1.500M17.200 6.800l1.500-1.500"/></svg>',
  moon: '<svg class="moon" viewBox="0 0 24 24"><path d="M20.500 14.200A8.500 8.500 0 0 1 9.800 3.500a8.500 8.500 0 1 0 10.700 10.700z"/></svg>',
  search: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.600"/><path d="M10.500 10.500 14 14"/></svg>',
  star: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.200h10v13.300l-5-3.700-5 3.700z"/></svg>',
  bell: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 13.800V9a5 5 0 0 1 10 0v4.800l1.300 1.500H3.700zM8.400 17.300h3.200"/></svg>',
  share: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 12.500V3.200M6.800 6 10 3l3.200 3M4.500 10.500v6h11v-6"/></svg>',
  key: '<svg class="keyi" viewBox="0 0 20 20" aria-hidden="true"><circle cx="6.700" cy="13.300" r="3.400"/><path d="M9.200 10.800 16.500 3.500M13.300 6.700l2.300 2.300M15.400 4.600l1.700 1.700"/></svg>',
  copy: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 7h9.500v9.500H7zM13 7V3.500H3.500V13H7"/></svg>',
  out: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4.500H4.500v11h11V12M11.500 4.500h4v4M15.300 4.700 9 11"/></svg>',
}
/** The letter of the logo, without its dark ground: the light parts take the colour of the text, so it reads in both themes. The logo with its ground is public/logo.svg and the icons. */
export const logo = (size: number) => `<svg class="mark" viewBox="262 232 714 790" height="${size}" width="${Math.round(size * 0.904)}" aria-hidden="true"><path fill="currentColor" d="M825.1 733.7A202.8 202.8 0 0 1 653.5 847.0L653.5 1018.6A359.8 359.8 0 0 0 969.3 819.4L825.1 733.7ZM463.9 730.7L316.0 815.6A382.4 382.4 0 0 0 634.5 1017.8L634.5 846.2A215.5 215.5 0 0 1 463.9 730.7ZM307.2 800.0L455.6 715.0A221.0 221.0 0 0 1 468.6 517.0L324.5 432.0A361.9 361.9 0 0 0 307.2 800.0ZM335.8 417.4L478.3 501.7A221.2 221.2 0 0 1 652.9 400.6L652.5 235.0A376.4 376.4 0 0 0 335.8 417.4Z"/><path fill="#ea9945" d="M673.5 235.7L673.5 400.7A188.9 188.9 0 0 1 836.9 506.6L971.9 414.1A339.6 339.6 0 0 0 673.5 235.7Z"/></svg>`
const link = (href: string, text: string, now: string) => `<a href="${href}"${now === href ? ' aria-current="page"' : ''}>${text}</a>`

/** Where the coin can be bought. Before it exists the button leads to the page that explains it. */
export const buyHref = () => (config.coin.buyUrl || (config.coin.address && chainById.has(config.coin.chain) ? tokenPath(config.coin.chain, config.coin.address) : '/census'))
export const outside = (href: string) => (/^https:/.test(href) ? ' target="_blank" rel="noopener noreferrer"' : '')
export const burnHref = (path: string) => (burnReady() ? path : '/census')

function header(now: string, home: boolean) {
  const gh = config.site.github || '/developers'
  return html`<header class="head${home ? '' : ' head--in'}">
  <div class="head__l"><a class="brand" href="/" aria-label="Census">${logo(38)}</a>
    <nav class="nav" aria-label="Main">${link('/board', 'Screener', now)}${link('/#pages', 'Pages', now)}${link('/takeover', 'Takeover', now)}${link('/burns', 'Burns', now)}${link('/#questions', 'Questions', now)}</nav></div>
  <div class="head__r"><a class="ico" href="${esc(gh)}" aria-label="GitHub"${outside(gh)}>${ICON.github}</a>${config.site.x ? `<a class="ico" href="${esc(config.site.x)}" aria-label="X"${outside(config.site.x)}>${ICON.x}</a>` : ''}
    <button class="ico toggle" id="theme" type="button" aria-label="Change theme">${ICON.sun}${ICON.moon}</button><a class="btn btn--lamp btn--sm" href="${esc(buyHref())}"${outside(buyHref())}>Buy $${config.coin.symbol}</a>
    <button class="burger" id="burger" type="button" aria-label="Menu" aria-expanded="false" aria-controls="menu"><i></i><i></i><i></i></button></div>
</header>
<nav class="menu" id="menu" aria-label="Menu" hidden>${[['/board', 'Screener'], ['/#pages', 'Pages'], ['/takeover', 'Takeover'], ['/burns', 'Burns'], ['/#questions', 'Questions'], ['/calls', 'Calls'], ['/watchlist', 'Watchlist'], ...(keyReady() ? [['/keys', 'Second key']] : []), ['/docs', 'Docs']].map(([h, n]) => link(h!, n!, now)).join('')}</nav>${home ? '' : `<nav class="strip" aria-label="Pages">${link('/board', 'Screener', now)}${link('/takeover', 'Takeover', now)}${link('/burns', 'Burns', now)}${link('/calls', 'Calls', now)}${link('/watchlist', 'Watchlist', now)}</nav>`}`
}
const footer = () => html`<footer class="foot"><div class="wrap">
  <a class="brand" href="/">${logo(24)}Census</a>
  <nav aria-label="All pages"><a href="/board">Screener</a><a href="/watchlist">Watchlist</a><a href="/takeover">Takeover</a><a href="/burns">Burns</a><a href="/calls">Calls</a>${keyReady() ? '<a href="/keys">Second key</a>' : ''}<a href="/docs">Docs</a><a href="/developers">Developers</a><a href="/embed">Embed</a><a href="/terms">Terms</a>${config.site.github ? `<a href="${esc(config.site.github)}"${outside(config.site.github)}>GitHub</a>` : ''}${config.site.x ? `<a href="${esc(config.site.x)}"${outside(config.site.x)}>X</a>` : ''}</nav>
  <p>Tokens can lose all their value. You trade at your own risk.</p></div></footer>`

export interface Shell { title: string; about?: string; path: string; body: string; scripts?: string[]; home?: boolean; data?: unknown; card?: string; quiet?: boolean }
export function shell(s: Shell): string {
  const about = s.about ?? 'Price, trades, holders and checks for tokens on X Layer, Solana, Robinhood Chain, Ethereum, Base and BNB Chain, and who runs each token\'s page.'
  const card = s.card ?? '/card/census.jpg', at = config.site.origin
  return html`<!DOCTYPE html>
<html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.title)}</title><meta name="description" content="${esc(about)}">
<meta name="theme-color" content="#171012"><meta name="color-scheme" content="dark light">
${at ? `<link rel="canonical" href="${esc(at + s.path)}">` : ''}${s.quiet ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:title" content="${esc(s.title)}"><meta property="og:description" content="${esc(about)}"><meta property="og:type" content="website"><meta property="og:site_name" content="Census"><meta property="og:image" content="${esc(at + card)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${asset('logo.svg')}" type="image/svg+xml"><link rel="apple-touch-icon" href="${asset('icon-180.png')}"><link rel="manifest" href="/manifest.webmanifest">
<link rel="preload" href="/fonts/OverusedGrotesk-Book.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/OverusedGrotesk-Bold.woff2" as="font" type="font/woff2" crossorigin>
<script src="${asset('js/theme.js')}"></script><link rel="stylesheet" href="${asset('css/site.css')}">${s.home ? '' : `<link rel="stylesheet" href="${asset('css/pages.css')}">`}
</head><body${s.home ? ' class="home"' : ''}>
<a class="skip" href="#main">To the content</a>
${header(s.path, !!s.home)}
<main id="main">${s.body}</main>
${footer()}
<script type="application/json" id="data">${JSON.stringify({ ...(s.data as object), coin: config.coin.symbol, ready: burnReady() }).replace(/</g, '\\u003c')}</script>
<script type="module" src="${asset('js/site.js')}"></script>${(s.scripts ?? []).map(x => `<script type="module" src="${asset('js/' + x + '.js')}"></script>`).join('')}
</body></html>`
}
