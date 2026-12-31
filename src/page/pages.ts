// A token's page: how much is burned for it, who paid, who runs it, and what it shows.
import { db } from '../db.ts'
import { chainById, config, isSolana } from '../config.ts'
import { getToken, setToken, type Token } from '../market/store.ts'
import { devOf, devWallets } from '../token/dev.ts'
import { scanDev } from '../token/devscan.ts'
import { Refused, walletFor, type Act, sha, stable } from '../auth/messages.ts'
import { readLink, readText } from './filter.ts'
import { picture, takePicture } from './images.ts'
import { note } from './history.ts'
import { clean, cleanText } from '../util/text.ts'
import { bps, min, now, parseUnits, percent, span } from '../util/num.ts'
import { holds, isPerson } from '../chain/balance.ts'

export interface Page { chain: number; token: string; contract: string; okb: string; price: string; on_at: number | null; label: 'dev' | 'holders' | 'community' | null; runner: string | null; run_by: 'dev' | 'holder' | 'none'; released_at: number | null }
export interface Link { kind: string; url: string; host: string; hidden?: boolean }
export interface Content { name: string; text: string; links: Link[]; logo: string | null; banner: string | null }
export interface ContentRow { id: number; chain: number; token: string; state: 'live' | 'old' | 'open' | 'refused' | 'over'; role: 'dev' | 'runner' | 'payer' | 'launch'; by: string; data: string; sig: string | null; message: string | null; at: number; ends: number | null; decided: number | null; block: number | null }

export const LINK_KINDS = ['Website', 'X', 'Docs', 'GitHub', 'Community', 'Other']
export const pagePrice = () => parseUnits(config.prices.pageOkb, 18)

export function pageOf(chain: number, token: string): Page {
  return db.get<Page>('SELECT * FROM pages WHERE chain=? AND token=?', chain, token) ?? { chain, token, contract: '', okb: '0', price: '0', on_at: null, label: null, runner: null, run_by: 'dev', released_at: null }
}
export function ensurePage(chain: number, token: string): Page {
  db.run('INSERT OR IGNORE INTO pages(chain,token) VALUES(?,?)', chain, token)
  return pageOf(chain, token)
}

// ---------------------------------------------------------------- who is the developer, who may edit

/** The developer's own wallets: the one that made the token, and those it named and that agreed. Wallets that only received tokens are watched, but they do not speak for it. */
export function ownWallets(t: Token): string[] {
  const d = devOf(t.id)
  const linked = db.all<{ wallet: string }>("SELECT wallet FROM links WHERE chain=? AND token=? AND state='yes'", t.chain, t.address).map(r => r.wallet)
  return d?.creator ? [d.creator, ...linked] : linked
}

export type Role = 'dev' | 'runner'
export function roleOf(t: Token, wallet: string): Role | null {
  const p = pageOf(t.chain, t.address)
  if (p.runner && p.runner === wallet) return 'runner'
  if (!p.released_at && ownWallets(t).includes(wallet)) return 'dev'
  return null
}

// ---------------------------------------------------------------- content

const empty: Content = { name: '', text: '', links: [], logo: null, banner: null }
export const liveRow = (chain: number, token: string) => db.get<ContentRow>("SELECT * FROM contents WHERE chain=? AND token=? AND state='live' ORDER BY id DESC LIMIT 1", chain, token)
export const openProposal = (chain: number, token: string) => db.get<ContentRow>("SELECT * FROM contents WHERE chain=? AND token=? AND state='open' ORDER BY id DESC LIMIT 1", chain, token)
export const contentRows = (chain: number, token: string) => db.all<ContentRow>('SELECT * FROM contents WHERE chain=? AND token=? ORDER BY id DESC LIMIT 60', chain, token)
export const contentOf = (r: ContentRow | undefined): Content => (r ? { ...empty, ...JSON.parse(r.data) } : empty)

/** What visitors see: only when the page is paid, and without pictures and links that reports have hidden. */
export function shown(t: Token): { content: Content; row: ContentRow } | null {
  const p = pageOf(t.chain, t.address)
  if (!p.on_at) return null
  const row = liveRow(t.chain, t.address)
  if (!row) return null
  const c = contentOf(row), off = hiddenTargets(t.chain, t.address)
  return { row, content: { ...c, logo: c.logo && !off.has(c.logo) ? c.logo : null, banner: c.banner && !off.has(c.banner) ? c.banner : null, links: c.links.map(l => ({ ...l, hidden: off.has(l.url) })) } }
}

/** Makes what somebody sent into what can be stored, or says what is wrong with it. The signed data stays as it was sent. */
export function readContent(d: any): Content {
  const c = config.content
  const name = clean(d?.name, c.nameMax), text = cleanText(d?.text, c.textMax)
  for (const [what, v] of [['name', name], ['text', text]] as const) {
    if (!v) continue
    const r = readText(v)
    if (!r.ok && !(what === 'name' && r.kind === 'noise')) throw new Refused(`The ${what}: ${r.why}${r.kind === 'link' ? ' Links have their own fields below.' : ''}`)
  }
  if (!Array.isArray(d?.links ?? [])) throw new Refused('The links cannot be read.')
  const links: Link[] = []
  for (const l of (d.links ?? []).slice(0, c.linksMax)) {
    if (!l?.url) continue
    const r = readLink(String(l.url))
    if ('why' in r) throw new Refused(r.why)
    if (links.some(x => x.url === r.url)) continue
    links.push({ kind: LINK_KINDS.includes(l.kind) ? l.kind : 'Other', url: r.url, host: r.host })
  }
  const pic = (h: unknown) => {
    if (!h) return null
    const p = /^[0-9a-f]{64}$/.test(String(h)) ? picture(String(h)) : undefined
    if (!p) throw new Refused('The picture is not here any more. Please choose it again.')
    if (p.hidden) throw new Refused('This picture was taken down before and cannot be used again.')
    return String(h)
  }
  const r = { name, text, links, logo: pic(d.logo), banner: pic(d.banner) }
  if (!r.text && !r.logo && !r.banner && !r.links.length) throw new Refused('There is nothing to show yet.')
  return r
}

function makeLive(t: Token, row: { role: ContentRow['role']; by: string; data: Content; sig: string | null; message: string | null }) {
  db.run("UPDATE contents SET state='old' WHERE chain=? AND token=? AND state='live'", t.chain, t.address)
  db.run("INSERT INTO contents(chain,token,state,role,by,data,sig,message,at) VALUES(?,?,'live',?,?,?,?,?,?)", t.chain, t.address, row.role, row.by, JSON.stringify(row.data), row.sig, row.message, now())
  for (const h of [row.data.logo, row.data.banner]) if (h) db.run('UPDATE images SET used=1 WHERE hash=?', h)
}

const changes = (a: Content, b: Content) => [a.name !== b.name && 'name', a.text !== b.text && 'text', a.logo !== b.logo && 'logo', a.banner !== b.banner && 'banner', stable(a.links) !== stable(b.links) && 'links'].filter(Boolean).join(', ')

/** The developer or the elected runner changes the page. It is live at once and the old version stays in the history. */
export function edit(t: Token, a: Act, sig: string, message: string) {
  const role = roleOf(t, a.wallet)
  if (!role) {
    const p = pageOf(t.chain, t.address)
    throw new Refused(p.released_at ? 'The developer has sold everything, so only the runner the holders voted for can change this page.' : 'Only the wallet that made this token can change its page.', 403)
  }
  const last = db.get<{ n: number }>("SELECT count(*) n FROM contents WHERE chain=? AND token=? AND role=? AND at>?", t.chain, t.address, role, now() - 3600)!.n
  if (last >= 12) throw new Refused('This page was changed twelve times in the last hour. Please wait a little.', 429)
  const data = readContent(a.data), before = contentOf(liveRow(t.chain, t.address))
  db.tx(() => {
    makeLive(t, { role, by: a.wallet, data, sig, message })
    db.run("UPDATE contents SET state='over',decided=? WHERE chain=? AND token=? AND state='open'", now(), t.chain, t.address)
    note(t.chain, t.address, 'edit', `${role === 'dev' ? 'The developer' : 'The runner'} changed the page: ${changes(before, data) || 'nothing new'}.`, { who: a.wallet })
  })
}

// ---------------------------------------------------------------- holders decide when no developer shows up

/** Has the developer ever set this page? Then nobody else proposes anything. */
const devWasHere = (t: Token) => !!db.get("SELECT 1 FROM contents WHERE chain=? AND token=? AND role IN ('dev','runner') LIMIT 1", t.chain, t.address)

export function maySuggest(t: Token, wallet: string): string | null {
  const p = pageOf(t.chain, t.address)
  if (!p.on_at) return 'The page is not paid yet.'
  if (p.released_at && p.runner) return 'This page has a runner, who sets what it shows.'
  if (!p.released_at && devWasHere(t)) return 'The developer sets what this page shows.'
  if (!db.get('SELECT 1 FROM burns WHERE chain=? AND token=? AND kind=1 AND payer=? AND proven=1 LIMIT 1', t.chain, t.address, wallet)) return 'Only somebody who paid a part of this page can propose what it shows.'
  if (openProposal(t.chain, t.address)) return 'A proposal is already open. The next one can come when it is decided.'
  if (db.get<{ n: number }>("SELECT count(*) n FROM contents WHERE chain=? AND token=? AND role='payer' AND by=? AND at>?", t.chain, t.address, wallet, now() - 86400)!.n) return 'This wallet made a proposal in the last day.'
  return null
}

export async function propose(t: Token, a: Act, sig: string, message: string) {
  const no = maySuggest(t, a.wallet)
  if (no) throw new Refused(no, 403)
  const data = readContent(a.data)
  const block = chainById.get(t.chain)!.archive ? Number(db.meta(`cursor:${t.chain}`) ?? 0) || null : null
  db.tx(() => {
    db.run("INSERT INTO contents(chain,token,state,role,by,data,sig,message,at,ends,block) VALUES(?,?,'open','payer',?,?,?,?,?,?,?)", t.chain, t.address, a.wallet, JSON.stringify(data), sig, message, now(), now() + config.proposal.hours * 3600, block)
    for (const h of [data.logo, data.banner]) if (h) db.run('UPDATE images SET used=1 WHERE hash=?', h)
    note(t.chain, t.address, 'propose', `Somebody who paid for the page proposed what it should show. Holders have ${span(config.proposal.hours * 3600)} to decide.`, { who: a.wallet })
  })
}

export interface Weighed { held: bigint; weight: bigint }
/** What a wallet's voice weighs: its balance, capped at one share of the supply, so no single wallet decides alone. */
export function weigh(held: bigint, supply: bigint): bigint {
  const cap = (supply * BigInt(config.vote.capSupplyBps)) / 10_000n
  return min(held, cap)
}

export async function judge(t: Token, a: Act, sig: string) {
  const row = db.get<ContentRow>('SELECT * FROM contents WHERE id=? AND chain=? AND token=?', Number((a.data as any).id), t.chain, t.address)
  if (!row || row.state !== 'open' || now() >= row.ends!) throw new Refused('This proposal is already decided.', 409)
  if (devWallets(t.id).includes(a.wallet) && pageOf(t.chain, t.address).released_at) throw new Refused("The developer's wallets have no vote here.", 403)
  if (!(await isPerson(t.chain, a.wallet))) throw new Refused('Contracts do not vote.', 403)
  const held = await holds(t, a.wallet, row.block ?? undefined)
  const supply = BigInt(t.supply)
  if (bps(held, supply) < config.vote.minWeightBps) throw new Refused(row.block ? `This wallet held less than ${percent(config.vote.minWeightBps / 100)} of the token when the proposal was made.` : `This wallet holds less than ${percent(config.vote.minWeightBps / 100)} of the token.`, 403)
  db.run('INSERT INTO judges VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET yes=excluded.yes,weight=excluded.weight,sig=excluded.sig,at=excluded.at', row.id, a.wallet, (a.data as any).yes ? 1 : 0, weigh(held, supply).toString(), sig, now())
}

export interface Tally { yes: bigint; no: bigint; yesWallets: number; noWallets: number }
export function tally(content: number): Tally {
  const r: Tally = { yes: 0n, no: 0n, yesWallets: 0, noWallets: 0 }
  for (const j of db.all<{ yes: number; weight: string }>('SELECT yes,weight FROM judges WHERE content=?', content)) {
    if (j.yes) { r.yes += BigInt(j.weight); r.yesWallets++ } else { r.no += BigInt(j.weight); r.noWallets++ }
  }
  return r
}

export function closeProposals(at = now()) {
  for (const row of db.all<ContentRow>("SELECT * FROM contents WHERE state='open' AND ends<=?", at)) {
    const t = getToken(row.chain, row.token), r = tally(row.id)
    if (!t) continue
    const ok = r.yesWallets >= config.proposal.minWallets && r.yes > r.no
    db.tx(() => {
      db.run('UPDATE contents SET state=?, decided=? WHERE id=?', ok ? 'old' : 'refused', at, row.id)
      if (ok) makeLive(t, { role: 'payer', by: row.by, data: contentOf(row), sig: row.sig, message: row.message })
      note(row.chain, row.token, 'decided', ok ? `Holders accepted the proposal: ${r.yesWallets} wallets for it, ${r.noWallets} against.` : r.yesWallets < config.proposal.minWallets ? `The proposal was not accepted: ${r.yesWallets} wallets were for it, ${config.proposal.minWallets} are needed.` : `Holders refused the proposal: ${r.noWallets} wallets against it, ${r.yesWallets} for it.`, { who: row.by })
    })
  }
}

// ---------------------------------------------------------------- one developer, several wallets

export function link(t: Token, a: Act) {
  const other = walletForAny(String((a.data as any).other ?? ''))
  if (!ownWallets(t).includes(a.wallet) || pageOf(t.chain, t.address).released_at) throw new Refused('Only the wallet that made this token can name another one.', 403)
  if (other === a.wallet) throw new Refused('That is the same wallet.')
  if (db.get<{ n: number }>('SELECT count(*) n FROM links WHERE chain=? AND token=?', t.chain, t.address)!.n >= 10) throw new Refused('Ten wallets are the most.')
  db.run("INSERT INTO links VALUES(?,?,?,?,'asked',?) ON CONFLICT DO UPDATE SET by=excluded.by,state='asked',at=excluded.at", t.chain, t.address, other, a.wallet, now())
}
export function acceptLink(t: Token, a: Act) {
  const r = db.get<{ by: string; state: string }>('SELECT by,state FROM links WHERE chain=? AND token=? AND wallet=?', t.chain, t.address, a.wallet)
  if (!r || r.state !== 'asked' || r.by !== (a.data as any).other) throw new Refused('The developer has to name this wallet first.', 403)
  if (pageOf(t.chain, t.address).released_at) throw new Refused('This page has passed to the holders.', 403)
  db.run("UPDATE links SET state='yes',at=? WHERE chain=? AND token=? AND wallet=?", now(), t.chain, t.address, a.wallet)
  note(t.chain, t.address, 'link', 'The developer showed that a second wallet is theirs. Both signed it.', { who: a.wallet })
}
function walletForAny(w: string): string { return walletFor(w.startsWith('0x') ? 1 : config.relay.solana, w) }

// ---------------------------------------------------------------- who paid

export interface Paid { payer: string; okb: string; held: number | null; proven: number; tx: string; ts: number; n: number; contract: string }
export const paidBy = (chain: number, token: string) => db.all<Paid>('SELECT payer,okb,held,proven,tx,ts,n,contract FROM burns WHERE chain=? AND token=? AND kind=1 ORDER BY ts,n', chain, token)

/** "Dev paid" only when every part came from the developer's own wallets. "Holders paid" when two thirds came from wallets that held the token. */
export function labelFor(t: Token, parts = paidBy(t.chain, t.address)): Page['label'] {
  if (!parts.length) return null
  const own = new Set(ownWallets(t))
  if (parts.every(p => p.proven && own.has(p.payer))) return 'dev'
  let sum = 0n, holders = 0n
  for (const p of parts) { sum += BigInt(p.okb); if (p.proven && p.held && !own.has(p.payer)) holders += BigInt(p.okb) }
  return holders * 3n >= sum * 2n ? 'holders' : 'community'
}
export const LABEL = { dev: 'Dev paid', holders: 'Holders paid', community: 'Community paid' } as const

/** The page is paid in full: it comes on, and if nobody has set anything, the token's own launch text is shown. */
export async function turnOn(t: Token, ts: number, tx: string) {
  await scanDev(t).catch(() => {})
  const label = labelFor(t)
  db.tx(() => {
    db.run('UPDATE pages SET on_at=?, label=? WHERE chain=? AND token=? AND on_at IS NULL', ts, label, t.chain, t.address)
    setToken(t, { page: 1 })
    note(t.chain, t.address, 'paid', `The page is paid in full and is on. ${label ? LABEL[label] + '.' : ''}`.trim(), { tx, ts })
  })
  if (!liveRow(t.chain, t.address)) await fromLaunch(t).catch(() => {})
}

// ---------------------------------------------------------------- the token's own launch text

const GATEWAYS = ['https://flap.mypinata.cloud/ipfs/', 'https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/']
async function get(uri: string, max: number, types: RegExp): Promise<Buffer> {
  const cid = /^(?:ipfs:\/\/|https:\/\/[a-z0-9.-]+\/ipfs\/)?((?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,70})(?:\/[\w.-]+)?)$/.exec(uri.trim())?.[1]
  // Only content that is named by its own fingerprint is fetched. A free address could point anywhere, our own machine included.
  if (!cid) throw new Refused('not on IPFS')
  let last: unknown
  for (const g of GATEWAYS) {
    try {
      const r = await fetch(g + cid, { signal: AbortSignal.timeout(15_000), headers: { accept: '*/*' } })
      if (!r.ok || !types.test(r.headers.get('content-type') ?? '')) throw new Error('HTTP ' + r.status)
      if (Number(r.headers.get('content-length') ?? 0) > max) throw new Error('too large')
      const parts: Uint8Array[] = []
      let n = 0
      for await (const p of r.body as any) { n += p.length; if (n > max) throw new Error('too large'); parts.push(p) }
      return Buffer.concat(parts)
    } catch (e) { last = e }
  }
  throw last
}

export async function fromLaunch(t: Token): Promise<boolean> {
  if (!t.pad_meta) return false
  const j = JSON.parse((await get(t.pad_meta, 100_000, /json|text|octet/)).toString('utf8'))
  let logo: string | null = null
  if (j.image) logo = await get(String(j.image), config.content.uploadMaxBytes, /image|octet/).then(b => takePicture(b, 'logo')).then(p => p.hash, () => null)
  const links = [['Website', j.website], ['X', j.twitter ?? j.x], ['Community', null]].filter(l => l[1]).map(([kind, url]) => ({ kind, url: /^https?:/.test(String(url)) ? String(url).replace(/^http:/, 'https:') : 'https://' + url })).filter(l => !('why' in readLink(l.url as string)))
  let text = cleanText(j.description, config.content.textMax)
  if (text && !readText(text).ok) text = ''
  if (!text && !logo && !links.length) return false
  const data = readContent({ name: t.name, text, links, logo, banner: null })
  if (liveRow(t.chain, t.address)) return false
  db.tx(() => {
    makeLive(t, { role: 'launch', by: devOf(t.id)?.creator ?? '', data, sig: null, message: null })
    note(t.chain, t.address, 'edit', 'The page shows what the token was launched with, until its developer changes it.', {})
  })
  return true
}

// ---------------------------------------------------------------- reports: they hide a picture or a link, never the data

export const REASONS = { stolen: 'The picture belongs to somebody else', scam: 'The link leads to a trap', nude: 'Nudity or worse', false: 'It pretends to be another project', abuse: 'It insults or threatens people' } as const
export interface Report { id: number; target: string; what: string; reason: string; by: string; at: number; state: string }

export function hiddenTargets(chain: number, token: string): Set<string> {
  const s = new Set<string>()
  for (const r of db.all<{ target: string; n: number; since: number; state: string }>("SELECT target,count(*) n,max(at) since,max(state) state FROM reports WHERE chain=? AND token=? AND what IN ('logo','banner','link') GROUP BY target", chain, token)) {
    if (r.state === 'removed') s.add(r.target)
    // Enough reports hide it for a while. If nobody confirms them in that time, it comes back.
    else if (r.state === 'open' && r.n >= config.reports.hideAfterWallets && now() - r.since < config.reports.reviewHours * 3600) s.add(r.target)
  }
  return s
}

export async function report(t: Token, a: Act, sig: string) {
  const d = a.data as any
  if (!(d.reason in REASONS)) throw new Refused('Please choose a reason.')
  const words = clean(d.words, 200)
  if (words) { const r = readText(words); if (!r.ok && r.kind !== 'link' && r.kind !== 'noise') throw new Refused(r.why) }
  const c = contentOf(liveRow(t.chain, t.address))
  const ok = d.what === 'logo' ? c.logo === d.target : d.what === 'banner' ? c.banner === d.target : d.what === 'link' ? c.links.some(l => l.url === d.target) : d.what === 'question' ? !!db.get('SELECT 1 FROM questions WHERE id=? AND chain=? AND token=?', Number(d.target), t.chain, t.address) : false
  if (!ok) throw new Refused('That is not on the page any more.', 409)
  // A report costs nothing, so it counts only from wallets with something at stake: holders of the token, or people who have burned here.
  const burned = db.get('SELECT 1 FROM burns WHERE payer=? AND proven=1 LIMIT 1', a.wallet)
  if (!burned && bps(await holds(t, a.wallet), BigInt(t.supply)) < config.vote.minWeightBps) throw new Refused(`Only wallets that hold at least ${percent(config.vote.minWeightBps / 100)} of this token, or have burned here before, can report.`, 403)
  if (db.get("SELECT 1 FROM reports WHERE chain=? AND token=? AND target=? AND state='kept' LIMIT 1", t.chain, t.address, String(d.target))) throw new Refused('This was reported before, looked at, and kept.', 409)
  const before = hiddenTargets(t.chain, t.address).has(String(d.target))
  db.tx(() => {
    db.run('INSERT OR IGNORE INTO reports(chain,token,what,target,reason,words,by,sig,at) VALUES(?,?,?,?,?,?,?,?,?)', t.chain, t.address, d.what, String(d.target), d.reason, words, a.wallet, sig, now())
    if (!before && hiddenTargets(t.chain, t.address).has(String(d.target))) note(t.chain, t.address, 'report', `The ${d.what === 'link' ? 'link' : d.what} is hidden after ${config.reports.hideAfterWallets} reports. Reason given most: ${REASONS[d.reason as keyof typeof REASONS].toLowerCase()}.`, { data: { target: d.target } })
  })
}

/** Used by scripts/review.ts, by whoever runs the site. It can hide a picture, a link or a question. It has no way to touch numbers, calls or history. */
export function review(chain: number, token: string, target: string, verdict: 'removed' | 'kept', why: string) {
  const r = db.get<Report>('SELECT * FROM reports WHERE chain=? AND token=? AND target=? LIMIT 1', chain, token, target)
  if (!r) throw new Error('No report about that')
  db.tx(() => {
    db.run('UPDATE reports SET state=? WHERE chain=? AND token=? AND target=?', verdict, chain, token, target)
    if (r.what === 'question') db.run('UPDATE questions SET removed=? WHERE id=?', verdict === 'removed' ? why : null, Number(target))
    if (verdict === 'removed' && r.what !== 'link' && r.what !== 'question') db.run('UPDATE images SET hidden=1 WHERE hash=?', target)
    note(chain, token, verdict === 'removed' ? 'removed' : 'back', verdict === 'removed' ? `The ${r.what} was taken down after a report: ${why}` : `The ${r.what} was reported, looked at, and stays.`)
  })
}
export const contentHash = (c: Content) => sha(stable(c))
export { isSolana }
