// The takeover: when the developer has sold everything, the page is released and the holders vote on who runs it.
import { db } from '../db.ts'
import { chainById, config } from '../config.ts'
import { getToken, setToken, type Token } from '../market/store.ts'
import { devMoves, devOf, devWallets, ledgerHeld, recount, stateOf, type Move } from '../token/dev.ts'
import { scanDev } from '../token/devscan.ts'
import { plumbing } from '../token/ledger.ts'
import { blockAt, holds, isPerson, supplyOf } from '../chain/balance.ts'
import { Refused, type Act } from '../auth/messages.ts'
import { pageOf, weigh, type Page } from './pages.ts'
import { readText } from './filter.ts'
import { note } from './history.ts'
import { bps, now, percent, short, span } from '../util/num.ts'
import { cleanText } from '../util/text.ts'

export interface Round { id: number; chain: number; token: string; why: string; block: number | null; block_before: number | null; snap_at: number; opened: number; stand_until: number; closes: number; supply: string; state: 'open' | 'won' | 'none'; winner: string | null; note: string | null }
export interface Candidate { round: number; wallet: string; words: string; at: number }
export const roundOf = (chain: number, token: string) => db.get<Round>('SELECT * FROM rounds WHERE chain=? AND token=? ORDER BY id DESC LIMIT 1', chain, token)
export const rounds = (chain: number, token: string) => db.all<Round>('SELECT * FROM rounds WHERE chain=? AND token=? ORDER BY id DESC', chain, token)
export const candidates = (round: number) => db.all<Candidate>('SELECT round,wallet,words,at FROM candidates WHERE round=? ORDER BY at', round)

export interface Standing { wallet: string; words: string; weight: bigint; wallets: number }
export function standings(round: number): { list: Standing[]; wallets: number; weight: bigint } {
  const list = candidates(round).map(c => ({ wallet: c.wallet, words: c.words, weight: 0n, wallets: 0 }))
  let wallets = 0, weight = 0n
  for (const b of db.all<{ choice: string; weight: string }>('SELECT choice,weight FROM ballots WHERE round=?', round)) {
    const s = list.find(c => c.wallet === b.choice)
    if (!s) continue
    s.weight += BigInt(b.weight)
    s.wallets++
    wallets++
    weight += BigInt(b.weight)
  }
  return { list: list.sort((a, b) => (b.weight > a.weight ? 1 : b.weight < a.weight ? -1 : 0)), wallets, weight }
}

// ---------------------------------------------------------------- watching and releasing

/** Brings the developer's record up to now, and asks the chain itself for the balances that decide. */
async function devNow(t: Token): Promise<ReturnType<typeof devOf>> {
  if (!t.ledger) await scanDev(t)
  else {
    const list = devWallets(t.id)
    if (list.length) {
      const real = (await Promise.all(list.map(w => holds(t, w)))).reduce((a, b) => a + b, 0n), ours = ledgerHeld(t.id)
      // the chain's own answer wins when the two differ
      if (real !== ours) recount(t, real)
    }
  }
  return devOf(t.id)
}

/** Every page that is on and still the developer's. `confirmSeconds` have to pass with nothing left before it is released. */
export async function watchPages(t0 = now()): Promise<void> {
  const rows = db.all<Page>('SELECT * FROM pages WHERE on_at IS NOT NULL')
  for (const p of rows) {
    const t = getToken(p.chain, p.token)
    if (!t) continue
    try {
      if (!p.released_at) await maybeRelease(t, t0)
      else if (p.runner) await runnerStill(t, p, t0)
    } catch { /* the next look tries again */ }
  }
}

export async function maybeRelease(t: Token, at = now()): Promise<boolean> {
  const p = pageOf(t.chain, t.address)
  if (p.released_at) return false
  const d = await devNow(t)
  if (!d || d.state !== 'sold') return false
  if (at - (d.since ?? at) < config.takeover.confirmSeconds) return false
  const sales = devMoves(t.id, 200).filter(m => m.kind === 'sold')
  if (!sales.length) return false
  await release(t, 'The developer sold everything', sales, at)
  return true
}

async function release(t: Token, why: string, sales: Move[], at: number) {
  const d = devOf(t.id)!, supply = BigInt(t.supply)
  db.tx(() => {
    db.run("INSERT INTO pages(chain,token,released_at,run_by) VALUES(?,?,?,'none') ON CONFLICT DO UPDATE SET released_at=excluded.released_at, run_by='none', runner=NULL", t.chain, t.address, at)
    db.run("UPDATE links SET state='over' WHERE chain=? AND token=?", t.chain, t.address)
    note(t.chain, t.address, 'released', `${why}. It held ${percent(Number((BigInt(d.peak) * 1000000n) / supply) / 10000)} of the token at most and sold in ${sales.length} ${sales.length === 1 ? 'sale' : 'sales'} we saw. The page passes to the holders.`, {
      who: d.creator, tx: sales[0]?.tx, ts: at, data: { peak: d.peak, held: d.held, sold: d.sold, wallets: devWallets(t.id), sales: sales.slice(0, 40).map(m => ({ tx: m.tx, amount: m.amount, wallet: m.wallet, ts: m.ts })) },
    })
  })
  await openRound(t, 'sold', at)
}

/** An elected runner who sells out loses the page the same way the developer did. */
async function runnerStill(t: Token, p: Page, at: number) {
  const r = db.get<Round>("SELECT * FROM rounds WHERE chain=? AND token=? AND state='won' ORDER BY id DESC LIMIT 1", t.chain, t.address)
  if (!r || r.winner !== p.runner) return
  const then = BigInt(r.note ?? '0')
  if (then === 0n) return
  const held = await holds(t, p.runner!)
  if (bps(held, then) > config.takeover.emptyShareOfPeakBps) { db.run('DELETE FROM meta WHERE k=?', `runner:${t.id}`); return }
  // the same waiting time as for a developer
  const since = Number(db.meta(`runner:${t.id}`) ?? 0)
  if (!since) { db.setMeta(`runner:${t.id}`, at); return }
  if (at - since < config.takeover.confirmSeconds) return
  db.tx(() => {
    db.run('DELETE FROM meta WHERE k=?', `runner:${t.id}`)
    db.run("UPDATE pages SET runner=NULL, run_by='none' WHERE chain=? AND token=?", t.chain, t.address)
    note(t.chain, t.address, 'left', 'The runner no longer holds the token, so the holders vote again.', { who: p.runner })
  })
  await openRound(t, 'runner', at)
}

export async function openRound(t: Token, why: string, at = now()): Promise<Round> {
  const c = chainById.get(t.chain)!, v = config.vote
  let block: number | null = null, before: number | null = null
  if (c.archive) {
    block = await blockAt(t.chain, at)
    // Held then and a while before: tokens bought or handed out just for the vote do not count. Young tokens get half their age.
    const back = Math.min(v.heldHoursBefore * 3600, t.created_at ? Math.max(0, (at - t.created_at) / 2) : v.heldHoursBefore * 3600)
    before = back > 60 ? await blockAt(t.chain, Math.floor(at - back)) : block
  }
  const supply = await supplyOf(t)
  setToken(t, t.ledger ? {} : { supply: supply.toString() })
  const id = db.id('INSERT INTO rounds(chain,token,why,block,block_before,snap_at,opened,stand_until,closes,supply) VALUES(?,?,?,?,?,?,?,?,?,?)', t.chain, t.address, why, block, before, at, at, at + v.standHours * 3600, at + v.hours * 3600, supply.toString())
  note(t.chain, t.address, 'vote', `The holders vote for ${span(v.hours * 3600)}. Anyone who held the token can stand in the first ${span(v.standHours * 3600)}.`, { ts: at })
  return db.get<Round>('SELECT * FROM rounds WHERE id=?', id)!
}

// ---------------------------------------------------------------- standing and voting

/** What a wallet can bring to a round. Refuses the ones that have no vote. */
export async function voice(t: Token, r: Round, wallet: string): Promise<{ held: bigint; weight: bigint }> {
  if (devWallets(t.id).includes(wallet)) throw new Refused("The developer's wallets have no vote here.", 403)
  if (plumbing(t).has(wallet) || !(await isPerson(t.chain, wallet))) throw new Refused('Pools and contracts do not vote.', 403)
  let held: bigint
  if (r.block !== null) {
    const [a, b] = await Promise.all([holds(t, wallet, r.block), holds(t, wallet, r.block_before ?? r.block)])
    held = a < b ? a : b
  } else held = await holds(t, wallet)
  const supply = BigInt(r.supply)
  if (bps(held, supply) < config.vote.minWeightBps) throw new Refused(r.block !== null ? `This wallet did not hold at least ${percent(config.vote.minWeightBps / 100)} of the token when the page was released and before that.` : `This wallet holds less than ${percent(config.vote.minWeightBps / 100)} of the token.`, 403)
  return { held, weight: weigh(held, supply) }
}

function openNow(t: Token): Round {
  const r = roundOf(t.chain, t.address)
  if (!r || r.state !== 'open' || now() >= r.closes) throw new Refused('There is no vote open for this page.', 409)
  return r
}

export async function stand(t: Token, a: Act, sig: string) {
  const r = openNow(t)
  if (now() >= r.stand_until) throw new Refused('The time to stand is over. Holders are choosing among the ones who did.', 409)
  const words = cleanText((a.data as any).words, 280), ok = readText(words)
  if (!ok.ok) throw new Refused(ok.why)
  await voice(t, r, a.wallet)
  if (candidates(r.id).length >= 50 && !candidates(r.id).some(c => c.wallet === a.wallet)) throw new Refused('Fifty people are standing already.')
  db.run('INSERT INTO candidates VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET words=excluded.words,sig=excluded.sig', r.id, a.wallet, words, sig, now())
}

export async function vote(t: Token, a: Act, sig: string) {
  const r = openNow(t), choice = String((a.data as any).choice)
  if (!candidates(r.id).some(c => c.wallet === choice)) throw new Refused('That wallet is not standing.')
  const v = await voice(t, r, a.wallet)
  db.run('INSERT INTO ballots VALUES(?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET choice=excluded.choice,held=excluded.held,weight=excluded.weight,sig=excluded.sig,at=excluded.at', r.id, a.wallet, choice, v.held.toString(), v.weight.toString(), sig, now())
}

/** Ends the rounds whose time is over. Without enough voices the page stays without a runner and stays readable. */
export async function closeRounds(at = now()): Promise<void> {
  for (const r of db.all<Round>("SELECT * FROM rounds WHERE state='open' AND closes<=?", at)) {
    const t = getToken(r.chain, r.token)
    if (!t) continue
    if (r.block === null) {
      // No old state on this chain: the lower of then and now counts, so handing tokens on after voting takes the vote along.
      let failed = false
      for (const b of db.all<{ wallet: string; held: string }>('SELECT wallet,held FROM ballots WHERE round=?', r.id)) {
        try {
          const h = await holds(t, b.wallet), held = h < BigInt(b.held) ? h : BigInt(b.held)
          db.run('UPDATE ballots SET held=?, weight=? WHERE round=? AND wallet=?', held.toString(), weigh(held, BigInt(r.supply)).toString(), r.id, b.wallet)
        } catch { failed = true }
      }
      if (failed && at - r.closes < 86400) continue
    }
    const s = standings(r.id), first = s.list[0], v = config.vote
    const why = !s.list.length ? 'Nobody stood for running the page.' : s.wallets < v.minWallets ? `${s.wallets} wallets voted, ${v.minWallets} are needed.` : first!.wallets < v.minWalletsForWinner ? `The first one had ${first!.wallets} wallets behind it, ${v.minWalletsForWinner} are needed.` : first!.weight * 2n <= s.weight ? 'Nobody got more than half of the counted votes.' : null
    if (why) {
      db.tx(() => {
        db.run("UPDATE rounds SET state='none', note=? WHERE id=?", why, r.id)
        note(r.chain, r.token, 'vote', `The vote ended without a runner. ${why} The page stays as it is and stays readable.`, { ts: at })
      })
      continue
    }
    const held = await holds(t, first!.wallet).catch(() => 0n)
    db.tx(() => {
      db.run("UPDATE rounds SET state='won', winner=?, note=? WHERE id=?", first!.wallet, held.toString(), r.id)
      db.run("INSERT INTO pages(chain,token,runner,run_by,released_at) VALUES(?,?,?,'holder',?) ON CONFLICT DO UPDATE SET runner=excluded.runner, run_by='holder'", r.chain, r.token, first!.wallet, r.opened)
      db.run('DELETE FROM recalls WHERE chain=? AND token=?', r.chain, r.token)
      db.run("UPDATE contents SET state='over',decided=? WHERE chain=? AND token=? AND state='open'", at, r.chain, r.token)
      note(r.chain, r.token, 'runner', `${short(first!.wallet)} runs the page now, chosen by ${first!.wallets} of ${s.wallets} wallets that voted.`, { who: first!.wallet, ts: at })
    })
  }
}

/** Opens a vote by hand: for a token without a paid page whose developer is gone, or again after one that found nobody. */
export function mayReopen(t: Token): string | null {
  const p = pageOf(t.chain, t.address), r = roundOf(t.chain, t.address), d = devOf(t.id)
  if (r?.state === 'open') return 'A vote is open already.'
  if (p.runner) return 'This page has a runner.'
  if (!p.released_at && !(d?.state === 'sold' && now() - (d.since ?? now()) >= config.takeover.confirmSeconds)) return 'The developer still runs this page.'
  if (r && now() - r.closes < config.vote.retryDays * 86400) return `The next vote can be opened ${config.vote.retryDays} days after the last one.`
  return null
}
export async function reopen(t: Token, a: Act) {
  const no = mayReopen(t)
  if (no) throw new Refused(no, 409)
  if (devWallets(t.id).includes(a.wallet)) throw new Refused("The developer's wallets have no vote here.", 403)
  if (bps(await holds(t, a.wallet), BigInt(t.supply)) < config.vote.minWeightBps) throw new Refused(`Only wallets that hold at least ${percent(config.vote.minWeightBps / 100)} of the token can open a vote.`, 403)
  if (!pageOf(t.chain, t.address).released_at) { if (!(await maybeRelease(t))) throw new Refused('The developer still runs this page.', 409) }
  else await openRound(t, 'again')
}

/** Holders can ask for a new vote when they are not happy with the runner. */
export async function recall(t: Token, a: Act, sig: string) {
  const p = pageOf(t.chain, t.address), r = roundOf(t.chain, t.address), v = config.vote
  if (!p.runner || !r) throw new Refused('This page has no runner to replace.', 409)
  if (now() - r.closes < v.recallDays * 86400) throw new Refused(`A new vote can be asked for ${v.recallDays} days after the last one.`, 409)
  if (!(await isPerson(t.chain, a.wallet)) || devWallets(t.id).includes(a.wallet)) throw new Refused('This wallet has no vote here.', 403)
  const held = await holds(t, a.wallet)
  if (bps(held, BigInt(t.supply)) < v.minWeightBps) throw new Refused(`This wallet holds less than ${percent(v.minWeightBps / 100)} of the token.`, 403)
  db.run('INSERT OR IGNORE INTO recalls VALUES(?,?,?,?,?,?)', t.chain, t.address, a.wallet, held.toString(), sig, now())
  db.run('DELETE FROM recalls WHERE chain=? AND token=? AND at<?', t.chain, t.address, now() - 30 * 86400)
  const n = db.get<{ n: number }>('SELECT count(*) n FROM recalls WHERE chain=? AND token=?', t.chain, t.address)!.n
  if (n < v.recallWallets) return
  note(t.chain, t.address, 'recall', `${n} holders asked for a new vote. The runner stays until it is decided and can stand again.`)
  db.run('DELETE FROM recalls WHERE chain=? AND token=?', t.chain, t.address)
  await openRound(t, 'recall')
}
export const recalls = (chain: number, token: string) => db.get<{ n: number }>('SELECT count(*) n FROM recalls WHERE chain=? AND token=?', chain, token)!.n
export { stateOf }
