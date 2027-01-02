// Everything done by signature: writing on a page, proposing, voting, answering, reporting. Two steps: ask for the text, send it signed.
import { chainById, config, isSolana, keyReady } from '../config.ts'
import type { Token } from '../market/store.ts'
import { accept, messageFor, Refused, walletFor, type Act, type Action } from '../auth/messages.ts'
import { acceptLink, contentOf, edit, judge, link, liveRow, maySuggest, openProposal, ownWallets, pageOf, propose, readContent, report, roleOf, tally } from '../page/pages.ts'
import { answer, readQuestion } from '../page/ask.ts'
import { candidates, mayReopen, recall, recalls, reopen, roundOf, rounds, stand, standings, voice, vote, type Round } from '../page/takeover.ts'
import { devMoves, devOf, devWallets } from '../token/dev.ts'
import { devFresh } from '../token/devscan.ts'
import { db } from '../db.ts'
import { amount, bps, count, now, percent, span, units, when } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { guard, guardOf, needs } from '../key/second.ts'
import { json, readJson, route } from './http.ts'
import { html, ICON, shell } from './layout.ts'
import { cells, glyph, nameOf, time, tx, wallet, windowOf } from './parts.ts'
import { pathOf } from './data.ts'
import { findToken } from './find.ts'
import { historyList, identity, left, MOVE } from './token.ts'

const ACTIONS: Action[] = ['edit', 'propose', 'judge', 'stand', 'vote', 'recall', 'reopen', 'answer', 'report', 'link', 'accept', 'pay']
export function readAct(d: any, t: Token): Act {
  if (!ACTIONS.includes(d.action)) throw new Refused('That cannot be done here.')
  const w = String(d.wallet ?? '')
  // naming a wallet and paying work with wallets of any chain, everything else with one of the token's own
  const free = d.action === 'pay' || d.action === 'accept', wallet = walletFor(free ? (w.startsWith('0x') ? 1 : config.relay.solana) : t.chain, w)
  if (!d.data || typeof d.data !== 'object' || Array.isArray(d.data) || JSON.stringify(d.data).length > 20_000) throw new Refused('That cannot be read.')
  return { action: d.action, chain: t.chain, token: t.address, wallet, time: Number(d.time) || now(), data: d.data }
}
/** Says no before anybody signs, where that is already clear. */
async function early(t: Token, a: Act) {
  const d = a.data as any
  if (a.action === 'edit') { if (!roleOf(t, a.wallet)) throw new Refused(pageOf(t.chain, t.address).released_at ? 'The developer has sold everything, so only the runner the holders voted for can change this page.' : "Only the wallet that made this token can change its page.", 403); readContent(d) }
  if (a.action === 'propose') { const no = maySuggest(t, a.wallet); if (no) throw new Refused(no, 403); readContent(d) }
  if (a.action === 'answer' && !roleOf(t, a.wallet)) throw new Refused("Only the developer's own wallet, or the runner the holders chose, can answer.", 403)
  if (a.action === 'stand' || a.action === 'vote') { const r = roundOf(t.chain, t.address); if (!r || r.state !== 'open') throw new Refused('There is no vote open for this page.', 409); await voice(t, r, a.wallet) }
  if (a.action === 'reopen') { const no = mayReopen(t); if (no) throw new Refused(no, 409) }
  if (a.action === 'pay') d.text = d.kind === 'question' ? readQuestion(d.text) : ''
}
route('POST', '/act/message', 'write', async a => {
  const d = await readJson(a), t = await findToken(String(d.chain), String(d.token)), act = { ...readAct(d, t), time: now() }
  await early(t, act)
  return json({ act: { ...act, chain: chainById.get(t.chain)!.slug }, message: messageFor(act), second: await needs(t, act) })
})
route('POST', '/act/send', 'write', async a => {
  const d = await readJson(a), t = await findToken(String(d.act?.chain), String(d.act?.token)), act = readAct(d.act, t), sig = String(d.signature ?? '').slice(0, 400)
  if (act.action === 'pay') throw new Refused('That belongs to a payment.')
  await guard(t, act)
  const message = await accept(act, sig)
  switch (act.action) {
    case 'edit': edit(t, act, sig, message); break
    case 'propose': await propose(t, act, sig, message); break
    case 'judge': await judge(t, act, sig); break
    case 'stand': await stand(t, act, sig); break
    case 'vote': await vote(t, act, sig); break
    case 'recall': await recall(t, act, sig); break
    case 'reopen': await reopen(t, act); break
    case 'answer': answer(t, act, sig, message); break
    case 'report': await report(t, act, sig); break
    case 'link': link(t, act); break
    case 'accept': acceptLink(t, act); break
  }
  return json({ ok: true })
})
/** What a connected wallet may do on this page. */
route('GET', '/act/role', 'api', async a => {
  const t = await findToken(a.query.get('chain') ?? '', a.query.get('token') ?? ''), w = String(a.query.get('wallet') ?? '')
  await devFresh(t).catch(() => {})
  const wallet = walletFor(w.startsWith('0x') ? 1 : config.relay.solana, w), role = roleOf(t, wallet)
  return json({ role, propose: maySuggest(t, wallet), own: ownWallets(t).includes(wallet) })
})

// ---------------------------------------------------------------- writing on a page

route('GET', '/t/:chain/:address/edit', 'page', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!), p = pageOf(t.chain, t.address), c = contentOf(liveRow(t.chain, t.address)), base = pathOf(t), open = openProposal(t.chain, t.address), k = config.content
  const kinds = ['Website', 'X', 'Docs', 'GitHub', 'Community', 'Other']
  const who = p.runner ? 'the runner the holders chose' : p.released_at ? 'the holders, by a proposal and a vote' : "the wallet that made the token"
  const slots = Array.from({ length: k.linksMax }, (_, i) => c.links[i])
  return shell({
    title: `Edit the page of ${nameOf(t)} | Census`, path: base + '/edit', quiet: true, scripts: ['sign', 'edit'],
    data: { token: { id: t.id, chain: chainById.get(t.chain)!.slug, chainId: t.chain, address: t.address, name: nameOf(t), symbol: t.symbol, solana: isSolana(t.chain), path: base }, content: { logo: c.logo, banner: c.banner }, on: !!p.on_at },
    body: html`<section class="page"><div class="wrap wrap--wide">${identity(t, 'Back to the token')}
  <div class="edit"><form class="fig edit__f" id="edit"><h1 class="h3">What the page shows</h1>
    <p>Written by ${who}. ${p.on_at ? 'It is live as soon as it is signed.' : `The page is not paid yet, so nobody sees this until it is. <a href="${base}/unlock">Turn it on</a>.`} Every version stays in the public history.</p>
    <div class="edit__p"><label class="drop drop--logo"><b>Logo</b><small>Square, ${k.logoPx} px or larger</small><input type="file" name="logo" accept="image/png,image/jpeg"></label><label class="drop drop--banner"><b>Banner</b><small>${k.bannerWidth} by ${k.bannerHeight} px</small><input type="file" name="banner" accept="image/png,image/jpeg"></label></div>
    <label>Text<textarea name="text" rows="5" maxlength="${k.textMax}" placeholder="What is this token, in a few sentences?">${esc(c.text)}</textarea></label>
    <fieldset><legend>Links</legend>${slots.map(l => `<div class="linkrow"><select name="kind" aria-label="Kind of link">${kinds.map(x => `<option${(l?.kind ?? '') === x ? ' selected' : ''}>${x}</option>`).join('')}</select><input name="url" inputmode="url" autocomplete="off" placeholder="https://" value="${esc(l?.url ?? '')}" aria-label="Address"></div>`).join('')}</fieldset>
    <div class="act"><button class="btn btn--lamp" type="submit">Sign and save</button></div><p class="say" role="status"></p></form>
  <aside class="edit__s"><figure class="fig look"><div class="look__b">${c.banner ? `<img src="/img/${c.banner}" alt="">` : ''}</div><div class="look__i"><img src="${c.logo ? '/img/' + c.logo : windowOf(t.address)}" alt=""><div><b>${esc(nameOf(t))}</b><small>${esc(t.symbol)} on ${chainById.get(t.chain)!.name}</small></div></div><p class="look__t">${esc(c.text) || 'Your text appears here.'}</p><div class="look__l"></div></figure>
  ${open ? proposal(t, open) : ''}
  <section class="fig side"><h2>Who may write here</h2><p>The developer's wallet, until it has sold everything. Then the runner the holders vote for. If the developer never writes anything, somebody who paid a part can propose a page, and it goes live when at least ${config.proposal.minWallets} holders accept it within ${span(config.proposal.hours * 3600)} and more votes are for it than against.</p></section>
  ${!keyReady() || isSolana(t.chain) ? '' : guardOf(t) ? `<section class="fig side"><h2>${ICON.key}Second key on</h2><p>When you save, your wallet signs first and then your second key. Have the file ready. <a href="/keys/${guardOf(t)!.wallet}">What it signed</a></p></section>` : `<section class="fig side"><h2>${ICON.key}Add a second key</h2><p>So that nobody who gets hold of the wallet can change this page. It is quantum-safe and costs nothing.</p><a class="btn btn--line btn--sm" href="/keys">Add one</a></section>`}
  <section class="fig side"><h2>Another wallet of the developer</h2><p>The developer can name a second wallet. Both have to sign, then it can write, answer and count as "Dev paid".</p><form id="link" class="inline"><input name="other" placeholder="Wallet address" autocomplete="off" aria-label="Wallet address"><button class="btn btn--line btn--sm">Name it</button></form><button class="quiet" type="button" id="accept">I am the named wallet</button><p class="say" role="status"></p></section></aside></div>
</div></section>`,
  })
})
function proposal(t: Token, r: any): string {
  const d = contentOf(r), v = tally(r.id), all = v.yes + v.no
  return html`<section class="fig side" id="proposal"><h2>A proposal is open</h2><p class="mute">Made by ${wallet(t.chain, r.by)}, who paid a part. ${left(r.ends)} left.</p>${d.logo || d.banner ? `<div class="prop__p">${d.logo ? `<img src="/img/${d.logo}" alt="Proposed logo" width="64" height="64">` : ''}${d.banner ? `<img src="/img/${d.banner}" alt="Proposed banner">` : ''}</div>` : ''}${d.text ? `<p>${esc(d.text).replace(/\n/g, '<br>')}</p>` : ''}${d.links.length ? `<ul class="plain">${d.links.map((l: any) => `<li>${esc(l.kind)}: ${esc(l.url)}</li>`).join('')}</ul>` : ''}
  <div class="two"><span>For it <b>${v.yesWallets} wallets</b></span><span>Against <b>${v.noWallets} wallets</b></span></div><div class="bar"><i style="transform:scaleX(${all > 0n ? Number((v.yes * 1000n) / all) / 1000 : 0})"></i></div>
  <div class="act"><button type="button" class="btn btn--line btn--sm" data-judge="${r.id}" data-yes="0">Against</button><button type="button" class="btn btn--lamp btn--sm" data-judge="${r.id}" data-yes="1">For it</button></div><p class="say" role="status"></p></section>`
}

// ---------------------------------------------------------------- the vote

route('GET', '/t/:chain/:address/vote', 'page', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!), p = pageOf(t.chain, t.address), r = roundOf(t.chain, t.address), base = pathOf(t), supply = BigInt(t.supply)
  const past = rounds(t.chain, t.address).slice(r?.state === 'open' ? 1 : 0), prop = openProposal(t.chain, t.address)
  const head = p.runner ? 'Run by holders' : r?.state === 'open' ? 'The holders are voting' : p.released_at ? 'Nobody runs this page' : 'Run by the developer'
  return shell({
    title: `Who runs the page of ${nameOf(t)} | Census`, path: base + '/vote', card: `/card${base.slice(2)}.jpg`, scripts: ['sign', 'vote'],
    data: { token: { id: t.id, chain: chainById.get(t.chain)!.slug, chainId: t.chain, address: t.address, name: nameOf(t), symbol: t.symbol, solana: isSolana(t.chain), path: base } },
    body: html`<section class="page"><div class="wrap wrap--wide">${identity(t, 'Back to the token')}
  <div class="vote"><div class="vote__m"><header class="vote__h"><h1>${glyph(!!p.runner || !p.released_at)}${head}</h1><p>${sentence(t, p, r)}</p></header>
    ${r?.state === 'open' ? ballot(t, r) : p.runner && r ? result(t, r) : ''}
    ${!p.runner && r?.state !== 'open' && (p.released_at || devOf(t.id)?.state === 'sold') ? `<div class="fig side"><h2>Open a vote</h2><p>${mayReopen(t) ?? `Any wallet that holds at least ${percent(config.vote.minWeightBps / 100)} of the token can open it. It is a free signature.`}</p>${mayReopen(t) ? '' : '<button type="button" class="btn btn--lamp btn--sm" data-act="reopen">Sign and open the vote</button><p class="say" role="status"></p>'}</div>` : ''}
    ${p.runner && r && r.state !== 'open' ? `<div class="fig side"><h2>Not happy with the runner?</h2><p>${now() - r.closes < config.vote.recallDays * 86400 ? `Holders can ask for a new vote from ${when(r.closes + config.vote.recallDays * 86400).split(',')[0]} on.` : `When ${config.vote.recallWallets} holders ask for it, a new vote opens. ${recalls(t.chain, t.address)} have asked so far.`}</p>${now() - r.closes < config.vote.recallDays * 86400 ? '' : '<button type="button" class="btn btn--line btn--sm" data-act="recall">Ask for a new vote</button><p class="say" role="status"></p>'}</div>` : ''}
    ${prop ? proposal(t, prop) : ''}
    ${evidence(t, supply)}
    <section class="fig side"><h2>History</h2>${historyList(t)}</section>
  </div><aside class="vote__s"><section class="fig side"><h2>How a vote works</h2>${rulesList()}</section>${past.length ? `<section class="fig side"><h2>Votes before</h2><ul class="plain">${past.map(x => `<li><b>${when(x.opened).split(',')[0]}</b> ${x.state === 'won' ? `${wallet(t.chain, x.winner!)} was chosen` : esc(x.note ?? 'Still open')}</li>`).join('')}</ul></section>` : ''}</aside></div>
</div></section>`,
  })
})
export function rulesList(): string {
  const v = config.vote, k = config.takeover
  return html`<ul class="rules"><li>It opens when the developer has sold practically everything and it has stayed that way for ${span(k.confirmSeconds)}.</li><li>What counts is what a wallet held at the block of the release and ${span(v.heldHoursBefore * 3600)} before it, whichever is less. Moving tokens gives no second vote.</li><li>No wallet counts for more than ${percent(v.capSupplyBps / 100)} of the supply.</li><li>Standing is open for ${span(v.standHours * 3600)}, voting for ${span(v.hours * 3600)}. Both are free signatures, no token leaves a wallet.</li><li>The winner needs more than half of the counted votes, ${v.minWalletsForWinner} wallets behind it, and ${v.minWallets} wallets have to vote in all.</li><li>Pools, contracts and the developer's wallets have no vote.</li><li>If nobody wins, the page stays readable without a runner, and holders can open the next vote after ${span(v.retryDays * 86400)}.</li></ul>`
}
function sentence(t: Token, p: ReturnType<typeof pageOf>, r?: Round): string {
  const d = devOf(t.id)
  if (p.runner) return `${wallet(t.chain, p.runner)} was chosen by the holders. The developer sold everything before that.`
  if (r?.state === 'open') return `Its developer sold everything. ${left(r.closes)} left to vote${now() < r.stand_until ? `, ${left(r.stand_until)} left to stand` : ', standing is closed'}.`
  if (p.released_at) return `Its developer sold everything ${time(p.released_at)}. ${esc(r?.note ?? '')}`
  if (d?.state === 'sold') return 'The developer has sold everything it held. A holder can open the vote.'
  if (d?.state === 'never') return 'The developer never held a meaningful part of this token, so there is nothing it could sell out of. The page stays with the wallet that made the token.'
  if (d?.state === 'left') return 'The developer holds nothing now, but it did not sell most of it. Burned, locked or given away is not selling, so the page is not released.'
  return d?.creator ? `The developer's wallet ${wallet(t.chain, d.creator)} still holds the token. If it sells everything, the holders vote here.` : 'The wallet that made this token is not known yet.'
}
function ballot(t: Token, r: Round): string {
  const s = standings(r.id), supply = BigInt(r.supply), voters = db.all<{ wallet: string; choice: string; weight: string }>('SELECT wallet,choice,weight FROM ballots WHERE round=? ORDER BY at DESC LIMIT 60', r.id), standing = now() < r.stand_until
  return html`<section class="fig ballot"><div class="ballot__t"><span><b>${count(s.wallets)}</b> ${s.wallets === 1 ? 'wallet' : 'wallets'} voted, ${config.vote.minWallets} are needed</span><span><b>${left(r.closes)}</b> left</span></div>
  ${s.list.length ? `<ol class="stand">${s.list.map(c => { const share = s.weight > 0n ? Number((c.weight * 1000n) / s.weight) / 10 : 0; return `<li><div class="ln">${wallet(t.chain, c.wallet)}<span>${c.wallets} ${c.wallets === 1 ? 'wallet' : 'wallets'}</span><b>${percent(share)}</b></div><div class="bar"><i style="transform:scaleX(${share / 100})"></i></div><p>${esc(c.words)}</p><button type="button" class="btn btn--line btn--sm" data-vote="${c.wallet}">Vote for this wallet</button></li>` }).join('')}</ol><p class="say" role="status" id="votesay"></p>` : '<p class="none">Nobody stands yet. If you held the token, it can be you.</p>'}
  ${voters.length ? `<div class="lights">${voters.map(v => `<span class="light" title="${percent(bps(BigInt(v.weight), supply) / 100)} of the supply counted">${v.wallet.slice(0, 6)}...${v.wallet.slice(-4)}</span>`).join('')}</div>` : ''}
  ${standing ? html`<form class="standform" id="stand"><h2>Stand for running the page</h2><label>Why you, in one or two sentences<textarea name="words" rows="2" maxlength="280" required></textarea></label><button class="btn btn--lamp btn--sm">Sign and stand</button><p class="say" role="status"></p></form>` : ''}</section>`
}
function result(t: Token, r: Round): string {
  const s = standings(r.id)
  return html`<section class="fig ballot"><div class="ballot__t"><span><b>${count(s.wallets)}</b> ${s.wallets === 1 ? 'wallet' : 'wallets'} voted</span><span>Ended ${when(r.closes)}</span></div><ol class="stand">${s.list.map(c => { const share = s.weight > 0n ? Number((c.weight * 1000n) / s.weight) / 10 : 0; return `<li${c.wallet === r.winner ? ' class="won"' : ''}><div class="ln">${wallet(t.chain, c.wallet)}<span>${c.wallets} wallets</span><b>${percent(share)}</b></div><div class="bar"><i style="transform:scaleX(${share / 100})"></i></div><p>${esc(c.words)}</p></li>` }).join('')}</ol></section>`
}
function evidence(t: Token, supply: bigint): string {
  const d = devOf(t.id), moves = devMoves(t.id, 40)
  if (!d) return ''
  const pct = (v: string) => percent(supply > 0n ? bps(BigInt(v), supply) / 100 : 0), n = devWallets(t.id)
  return html`<section class="fig side"><h2>What the developer did</h2><div class="nums"><div><small>Held at most</small><b>${pct(d.peak)}</b></div><div><small>Sold</small><b>${pct(d.sold)}</b></div><div><small>Burned</small><b>${pct(d.burned)}</b></div><div><small>In contracts</small><b>${pct(d.locked)}</b></div><div><small>Holds now</small><b>${pct(d.held)}</b></div></div>
  <p class="mute">Wallets followed: ${n.map(w => wallet(t.chain, w)).join(', ') || 'none yet'}. ${d.whole ? '' : 'Its history was only read in part. '}Tokens moved to a fresh wallet are followed there and do not count as sold.</p>
  ${moves.length ? `<ul class="moves moves--big">${moves.map(m => `<li><span>${MOVE[m.kind]} ${amount(units(BigInt(m.amount), t.decimals))} ${esc(t.symbol)}</span>${wallet(t.chain, m.wallet)}${m.ts ? time(m.ts) : ''}${tx(t.chain, m.tx, 'Proof')}</li>`).join('')}</ul>` : '<p class="none">No sales, burns or transfers out of its wallets were seen.</p>'}</section>`
}
void candidates; void cells
