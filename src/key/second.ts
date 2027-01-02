// A second key for the wallet that runs a page, made to hold up against quantum computers. It is made in the browser and never
// comes here. Once a wallet has one, what it writes on its pages counts only when X Layer has checked that the key signed it too.
import { decodeErrorResult, decodeEventLog, encodeAbiParameters, encodeFunctionData, keccak256, type Abi, type Hex } from 'viem'
import { chainById, config, keyReady } from '../config.ts'
import { db } from '../db.ts'
import { checkSignature, messageFor, Refused, sha, stable, type Act, type Action } from '../auth/messages.ts'
import { hex, num, rpcFor, type Rpc } from '../chain/rpc.ts'
import type { Log } from '../chain/logs.ts'
import { sendFor, type Sent } from '../chain/purse.ts'
import { devOf } from '../token/dev.ts'
import { getToken, type Token } from '../market/store.ts'
import { pageOf, roleOf } from '../page/pages.ts'
import { changed, note } from '../page/history.ts'
import { toWord } from '../burn/ids.ts'
import { now, short } from '../util/num.ts'
import contract from './second-key.json' with { type: 'json' }

export const abi = contract.abi as Abi
const at = () => config.secondKey.address as Hex
const home = () => rpcFor(chainById.get(config.coin.chain)!)
const NONE = '0x' + '0'.repeat(64)
const E32 = /^0x[0-9a-f]{64}$/
/** 7,856 bytes, the length of every signature of this kind. */
const KEYSIG = /^0x[0-9a-fA-F]{15712}$/

export interface Key { wallet: string; key: string; since: number; lost_at: number }
export interface Seal { tx: string; idx: number; block: number; ts: number; wallet: string; page: string; content: string; key: string }
export interface Sealed { content: string; chain: number; token: string; page: string; action: string; body: string; at: number }

export const keyOf = (wallet: string | null | undefined) => (wallet ? db.get<Key>('SELECT * FROM keys WHERE wallet=?', wallet) : undefined)
export const keys = (n = 50) => db.all<Key>('SELECT wallet,key,since,lost_at FROM keys ORDER BY since DESC LIMIT ?', n)
export const sealedFor = (chain: number, token: string, n = 20) => db.all<Seal & { action: string }>('SELECT s.*,d.action FROM sealed d JOIN seals s ON s.content=d.content AND s.page=d.page WHERE d.chain=? AND d.token=? ORDER BY s.ts DESC LIMIT ?', chain, token, n)
export const latestSeals = (n = 30, wallet?: string) => db.all<Seal & Partial<Sealed>>(`SELECT s.*,d.chain,d.token,d.action FROM seals s LEFT JOIN sealed d ON d.content=s.content AND d.page=s.page ${wallet ? 'WHERE s.wallet=?' : ''} ORDER BY s.ts DESC,s.idx DESC LIMIT ?`, ...(wallet ? [wallet, n] : [n]))
export const keyTotals = () => ({ keys: db.get<{ n: number }>('SELECT count(*) n FROM keys')!.n, seals: db.get<{ n: number }>('SELECT count(*) n FROM seals s WHERE EXISTS(SELECT 1 FROM sealed d WHERE d.content=s.content AND d.page=s.page)')!.n })

/** The wallet whose key guards a page: the runner the holders chose, else the wallet that made the token. Wallets the developer named act under that same key. */
export function headOf(t: Token): string | null {
  const p = pageOf(t.chain, t.address), w = p.runner ?? (p.released_at ? null : devOf(t.id)?.creator ?? null)
  return w?.startsWith('0x') ? w.toLowerCase() : null
}
export const guardOf = (t: Token) => (keyReady() ? keyOf(headOf(t)) : undefined)

export interface Live { key: string; since: number; lost_at: number; count: number }
/** What the contract says this moment. Throws when X Layer does not answer: better no change than one without the key. */
export async function live(wallet: string): Promise<Live> {
  const [r] = await home().read([{ address: at(), abi, functionName: 'keyOf', args: [wallet] }])
  if (!r) throw new Refused('X Layer does not answer right now, so the second key cannot be checked. Please try again in a moment.', 503)
  return { key: String(r[0]), since: Number(r[1]), lost_at: Number(r[2]), count: Number(r[3]) }
}

// ---------------------------------------------------------------- what a page change has to carry

/** Everything that changes what a page says, or who may change it. */
const GUARDED: Action[] = ['edit', 'answer', 'link']
export const pageId = (chain: number, token: string) => keccak256(encodeAbiParameters([{ type: 'uint64' }, { type: 'bytes32' }], [BigInt(chain), toWord(token)]))
/** The signed text and the whole content behind it, in 32 bytes. Anybody can make it again from what the API gives. */
export const bodyOf = (a: Act) => messageFor(a) + '\n\n' + stable(a.data)
export const contentId = (a: Act) => ('0x' + sha(bodyOf(a))) as Hex

export interface Need { wallet: string; key: string; page: Hex; content: Hex; digest: Hex }
/** What the second key has to sign for this, or null when the page has none. */
export async function needs(t: Token, a: Act): Promise<Need | null> {
  if (!keyReady() || !GUARDED.includes(a.action)) return null
  const wallet = headOf(t)
  if (!wallet) return null
  const k = await live(wallet)
  if (k.key === NONE) return null
  const page = pageId(t.chain, t.address), content = contentId(a)
  const [digest] = await home().read([{ address: at(), abi, functionName: 'sealDigest', args: [wallet, page, content] }])
  if (!digest) throw new Refused('X Layer does not answer right now. Please try again in a moment.', 503)
  return { wallet, key: k.key, page, content, digest }
}
const sealId = (n: { wallet: string; key: string; page: string; content: string }) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }], [n.wallet as Hex, n.key as Hex, n.page as Hex, n.content as Hex]))

/** Called before anything is written. Lets it pass only when there is no second key, or the contract has the seal of exactly this. */
export async function guard(t: Token, a: Act): Promise<void> {
  const n = await needs(t, a)
  if (!n) return
  let ts: unknown = null
  // the node that answers may be a block behind the one that took it
  for (let i = 0; i < 5 && !Number(ts ?? 0); i++) { if (i) await new Promise(r => setTimeout(r, 700)); [ts] = await home().read([{ address: at(), abi, functionName: 'sealedAt', args: [sealId(n)] }]) }
  if (ts === null) throw new Refused('X Layer does not answer right now. Please try again in a moment.', 503)
  if (!Number(ts)) throw new Refused('This page has a second key, and it has not signed this change.', 403)
  db.run('INSERT OR IGNORE INTO sealed VALUES(?,?,?,?,?,?,?)', n.content, t.chain, t.address, n.page, a.action, bodyOf(a), now())
}

/** Hands the key's signature for one change to the contract. The wallet has to have signed the same change. */
export async function seal(t: Token, a: Act, signature: string, keySig: string): Promise<Sent & { to: Hex; data: Hex }> {
  if (Math.abs(now() - a.time) > 600) throw new Refused('This signature is too old. Please sign again.')
  if (!(await checkSignature(messageFor(a), signature, a.wallet))) throw new Refused('The signature does not belong to this wallet.', 401)
  if (!roleOf(t, a.wallet)) throw new Refused('This wallet does not run the page.', 403)
  const n = await needs(t, a)
  if (!n) throw new Refused('This page has no second key.', 409)
  return deliver('seal', [n.wallet, n.page, n.content, pqSig(keySig)], true)
}

// ---------------------------------------------------------------- the key itself

export const STEPS = ['add', 'remove', 'lost', 'stop', 'finish'] as const
export type Step = (typeof STEPS)[number]
const TEXT = { add: 'addText', remove: 'removeText', lost: 'lossText' } as const, DIGEST = { add: 'addDigest', remove: 'removeDigest', stop: 'stopDigest' } as const

const pqSig = (s: unknown): Hex => { if (typeof s !== 'string' || !KEYSIG.test(s)) throw new Refused('The signature of the second key cannot be read.'); return s as Hex }
const ecSig = (s: unknown): Hex => { if (typeof s !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(s)) throw new Refused('Wallets that are contracts cannot sign here.', 401); return s as Hex }

/** The text for the wallet and the number for the key, both straight from the contract. */
export async function ask(step: Step, wallet: string, key?: string): Promise<{ text: string | null; digest: string | null; key: string; lost_at: number }> {
  const k = await live(wallet), has = k.key !== NONE
  if (step === 'add') {
    if (has) throw new Refused('This wallet already has a second key.', 409)
    if (!key || !E32.test(key) || key === NONE) throw new Refused('The second key cannot be read.')
  } else if (!has) throw new Refused('This wallet has no second key.', 409)
  if (step === 'lost' && k.lost_at) throw new Refused('This was already asked for.', 409)
  if ((step === 'stop' || step === 'finish') && !k.lost_at) throw new Refused('Nobody has asked to remove this key.', 409)
  const mine = step === 'add' ? key! : k.key
  const [text, digest] = await home().read([
    step in TEXT ? { address: at(), abi, functionName: TEXT[step as keyof typeof TEXT], args: [mine, BigInt(k.count)] } : { address: at(), abi, functionName: 'WAIT' },
    step in DIGEST ? { address: at(), abi, functionName: DIGEST[step as keyof typeof DIGEST], args: step === 'add' ? [wallet, mine] : [wallet] } : { address: at(), abi, functionName: 'WAIT' },
  ])
  if (text === null || digest === null) throw new Refused('X Layer does not answer right now. Please try again in a moment.', 503)
  return { text: step in TEXT ? Buffer.from(String(text).slice(2), 'hex').toString('utf8') : null, digest: step in DIGEST ? String(digest) : null, key: mine, lost_at: k.lost_at }
}

/** Somebody who makes tokens, runs a page or has burned here. For everybody else the contract works the same, they pay the network fee themselves. */
const known = (w: string) => !!(db.get('SELECT 1 FROM devs WHERE creator=? LIMIT 1', w) ?? db.get('SELECT 1 FROM pages WHERE runner=? LIMIT 1', w) ?? db.get('SELECT 1 FROM burns WHERE payer=? AND proven=1 LIMIT 1', w))

export function act(step: Step, wallet: string, x: { key?: unknown; walletSig?: unknown; keySig?: unknown }) {
  const w = wallet as Hex
  switch (step) {
    case 'add': if (typeof x.key !== 'string' || !E32.test(x.key)) throw new Refused('The second key cannot be read.'); return deliver('add', [w, x.key, ecSig(x.walletSig), pqSig(x.keySig)], known(wallet))
    case 'remove': return deliver('remove', [w, ecSig(x.walletSig), pqSig(x.keySig)], true)
    case 'lost': return deliver('reportLoss', [w, ecSig(x.walletSig)], true)
    case 'stop': return deliver('stopLoss', [w, pqSig(x.keySig)], true)
    case 'finish': return deliver('finishLoss', [w], true)
  }
}

const SAYS: Record<string, string> = {
  HasKey: 'This wallet already has a second key.', NoKey: 'This wallet has no second key.', WrongWallet: 'The signature does not belong to this wallet.', WrongKey: 'This is not the second key of this wallet.',
  AlreadyReported: 'This was already asked for.', NotReported: 'Nobody has asked to remove this key.', TooEarly: 'The seven days are not over yet.', NoContent: 'There is nothing to sign.',
}
/** Tries it out first, so a wrong signature never costs anything, then sends it from the site's wallet when that one pays for it. */
async function deliver(functionName: string, args: unknown[], pay: boolean): Promise<Sent & { to: Hex; data: Hex }> {
  const to = at(), data = encodeFunctionData({ abi, functionName, args } as any)
  let gas: bigint
  try { gas = BigInt(await home().call<string>('eth_estimateGas', [{ from: '0x' + 'c'.repeat(40), to, data }])) } catch (e: any) {
    const raw = /0x[0-9a-f]{8}\b/i.exec(String(e?.data ?? e?.message ?? ''))?.[0]
    let name = ''
    try { name = decodeErrorResult({ abi, data: raw as Hex }).errorName } catch { /* not one of ours */ }
    if (SAYS[name]) throw new Refused(SAYS[name]!, 409)
    throw new Refused('X Layer does not answer right now. Please try again in a moment.', 503)
  }
  return { ...(pay ? await sendFor(to, data, gas) : { self: true as const }), to, data }
}

// ---------------------------------------------------------------- reading the contract

export class KeyReader {
  lastOkAt = 0
  private stop = false
  private busy: Promise<number> | null = null
  private rpc: Rpc
  constructor(rpc = home()) { this.rpc = rpc }
  end() { this.stop = true }
  async run() {
    while (!this.stop) {
      try { await this.step(); this.lastOkAt = now() } catch { /* the next look does it again */ }
      await new Promise(r => setTimeout(r, 6000))
    }
  }
  step(): Promise<number> { return (this.busy ??= this.look().finally(() => { this.busy = null })) }
  /** Reads on until the block of this transaction is in, so a page shows at once what somebody has just sent. */
  async until(tx: string): Promise<void> {
    for (let i = 0; i < 8; i++) {
      const r = await this.rpc.call<any>('eth_getTransactionReceipt', [tx]).catch(() => null)
      if (r) { await this.step().catch(() => 0); if (Number(db.meta(`keys:${at()}`) ?? 0) >= num(r.blockNumber)) return }
      await new Promise(x => setTimeout(x, 500))
    }
  }
  private async look(): Promise<number> {
    if (!keyReady()) return 0
    const c = chainById.get(config.coin.chain)!, name = `keys:${at()}`, head = (await this.rpc.blockNumber()) - c.lag
    let from = Number(db.meta(name) ?? config.secondKey.fromBlock - 1), n = 0
    while (from < head) {
      const spans: [number, number][] = []
      for (let a = from + 1; a <= head && spans.length < 8; a += c.span) spans.push([a, Math.min(a + c.span - 1, head)])
      const got = (await Promise.all(spans.map(([x, y]) => this.rpc.call<Log[]>('eth_getLogs', [{ address: at(), fromBlock: hex(x), toBlock: hex(y) }])))).flat()
      got.sort((x, y) => num(x.blockNumber) - num(y.blockNumber) || num(x.logIndex) - num(y.logIndex))
      for (const l of got) if (l.address.toLowerCase() === at() && (await this.take(l))) n++
      from = spans[spans.length - 1]![1]
      db.setMeta(name, from)
    }
    return n
  }
  async take(l: Log): Promise<boolean> {
    let e: any
    try { e = decodeEventLog({ abi, data: l.data as Hex, topics: l.topics as any }) } catch { return false }
    const wallet = String(e.args.wallet).toLowerCase(), tx = l.transactionHash, ts = l.blockTimestamp ? num(l.blockTimestamp) : num((await this.rpc.call<any>('eth_getBlockByNumber', [l.blockNumber, false])).timestamp)
    db.tx(() => {
      switch (e.eventName) {
        case 'KeyAdded':
          db.run('INSERT INTO keys VALUES(?,?,?,0,?) ON CONFLICT DO UPDATE SET key=excluded.key,since=excluded.since,lost_at=0,tx=excluded.tx', wallet, e.args.key, ts, tx)
          tellPages(wallet, `${short(wallet)} added a second key. This page changes only when it signs too.`, tx, ts); break
        case 'KeyRemoved':
          db.run('DELETE FROM keys WHERE wallet=?', wallet)
          tellPages(wallet, e.args.lost ? 'The second key was reported lost seven days ago and is removed.' : `${short(wallet)} removed its second key.`, tx, ts); break
        case 'LossReported':
          db.run('UPDATE keys SET lost_at=? WHERE wallet=?', Number(e.args.removableAt), wallet)
          tellPages(wallet, 'The wallet says its second key is lost. It is removed in seven days unless the key says stop.', tx, ts); break
        case 'LossStopped':
          db.run('UPDATE keys SET lost_at=0 WHERE wallet=?', wallet)
          tellPages(wallet, 'The second key stopped its own removal.', tx, ts); break
        case 'Sealed':
          db.run('INSERT OR IGNORE INTO seals VALUES(?,?,?,?,?,?,?,?)', tx, num(l.logIndex), num(l.blockNumber), ts, wallet, e.args.page, e.args.content, e.args.key)
          break
      }
    })
    const s = e.eventName === 'Sealed' ? db.get<Sealed>('SELECT * FROM sealed WHERE content=?', e.args.content) : undefined
    if (s) changed(s.chain, s.token)
    return true
  }
}
/** Writes a line into the history of the pages this wallet runs, as far as they are paid for or passed on. */
function tellPages(wallet: string, text: string, tx: string, ts: number) {
  const l = db.all<{ chain: number; address: string }>('SELECT t.chain,t.address FROM devs d JOIN tokens t ON t.id=d.token JOIN pages p ON p.chain=t.chain AND p.token=t.address WHERE d.creator=? UNION SELECT chain,token address FROM pages WHERE runner=? LIMIT 200', wallet, wallet)
  for (const x of l) { const t = getToken(x.chain, x.address); if (t && headOf(t) === wallet) note(x.chain, x.address, 'key', text, { who: wallet, tx, ts }) }
}
