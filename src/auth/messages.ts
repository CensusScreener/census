// What a wallet signs. The text is written here once, shown to the person, signed, and written again here to compare.
// It says what happens in plain words, names the token and the site, and carries a fingerprint of everything that belongs to it.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { recoverMessageAddress } from 'viem'
import { chainById, config, normalAddress, SOLANA } from '../config.ts'
import { db } from '../db.ts'
import { decode58 } from '../util/base58.ts'
import { clean, cleanText } from '../util/text.ts'
import { now } from '../util/num.ts'

export const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')

export type Action = 'edit' | 'propose' | 'judge' | 'stand' | 'vote' | 'recall' | 'reopen' | 'answer' | 'report' | 'link' | 'accept' | 'pay'

export interface Act {
  action: Action
  chain: number
  token: string
  wallet: string
  time: number
  data: Record<string, unknown>
}

/** What each action does, in one sentence. */
function sentence(a: Act): string {
  const d = a.data as any
  switch (a.action) {
    case 'edit': return "Change what this token's page shows."
    case 'propose': return "Propose what this token's page should show. The holders decide."
    case 'judge': return d.yes ? 'Vote for this proposal for the page.' : 'Vote against this proposal for the page.'
    case 'stand': return 'Stand for running this page.'
    case 'vote': return `Vote for ${d.choice} to run this page.`
    case 'recall': return 'Ask for a new vote on who runs this page.'
    case 'reopen': return 'Open a vote on who runs this page.'
    case 'answer': return 'Answer a question on this page.'
    case 'report': return 'Report something on this page.'
    case 'link': return `Say that ${d.other} is also a wallet of mine.`
    case 'accept': return `Confirm that I am the same developer as ${d.other}.`
    case 'pay': return 'Pay from this wallet on another chain and be named as the one who paid.'
  }
}

/** Words of the person, shown in full. Everything else is covered by the fingerprint. */
function words(a: Act): string[] {
  const d = a.data as any, out: string[] = []
  if (a.action === 'edit' || a.action === 'propose') {
    if (d.name) out.push('Name: ' + clean(d.name, 60))
    if (d.text) out.push('Text: ' + cleanText(d.text, config.content.textMax))
    for (const l of d.links ?? []) out.push('Link: ' + l.url)
    if (d.logo) out.push('Logo: ' + String(d.logo).slice(0, 16))
    if (d.banner) out.push('Banner: ' + String(d.banner).slice(0, 16))
  }
  if (a.action === 'stand') out.push('Why: ' + cleanText(d.words, 280))
  if (a.action === 'answer') out.push('Question: ' + d.question, 'Answer: ' + cleanText(d.text, config.ask.maxAnswerLength))
  if (a.action === 'report') out.push('What: ' + d.what, 'Why: ' + clean(d.reason, 40))
  if (a.action === 'judge') out.push('Proposal: ' + d.id)
  return out
}

/** The same object always gives the same text, whatever the order its fields came in. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => (v as any)[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable((v as any)[k])).join(',') + '}'
  return JSON.stringify(v ?? null)
}

export function messageFor(a: Act): string {
  const c = chainById.get(a.chain)!
  const w = words(a)
  return [
    'Census',
    '',
    sentence(a),
    '',
    `Token: ${a.token}`,
    `Chain: ${c.name}`,
    `Wallet: ${a.wallet}`,
    ...w,
    '',
    `Time: ${new Date(a.time * 1000).toISOString()}`,
    ...(config.site.origin ? [`Site: ${new URL(config.site.origin).host}`] : []),
    `Fingerprint: ${sha(stable(a.data)).slice(0, 32)}`,
    '',
    'This is a signature, not a transaction. It moves nothing and costs nothing.',
  ].join('\n')
}

const PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
export function verifySolana(message: Uint8Array, signature: Uint8Array, wallet: string): boolean {
  const key = decode58(wallet)
  if (!key || key.length !== 32 || signature.length !== 64) return false
  try {
    return verify(null, message, createPublicKey({ key: Buffer.concat([PREFIX, key]), format: 'der', type: 'spki' }), signature)
  } catch { return false }
}

export async function checkSignature(message: string, signature: string, wallet: string): Promise<boolean> {
  if (wallet.startsWith('0x')) {
    if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return false
    try { return (await recoverMessageAddress({ message, signature: signature as `0x${string}` })).toLowerCase() === wallet } catch { return false }
  }
  const sig = /^0x/.test(signature) ? Buffer.from(signature.slice(2), 'hex') : decode58(signature)
  return !!sig && verifySolana(Buffer.from(message, 'utf8'), sig, wallet)
}

export class Refused extends Error {
  status: number
  constructor(message: string, status = 400) { super(message); this.status = status }
}

/** Which kind of wallet may act: the chain of the token, or for paying any wallet. */
export function walletFor(chain: number, wallet: string): string {
  const w = wallet.startsWith('0x') ? normalAddress(1, wallet) : normalAddress(SOLANA, wallet)
  if (!w) throw new Refused('That is not a wallet address.')
  if (chain === SOLANA && w.startsWith('0x')) throw new Refused('This token lives on Solana, so a Solana wallet has to sign.')
  if (chain !== SOLANA && !w.startsWith('0x')) throw new Refused('This token lives on an EVM chain, so an EVM wallet has to sign.')
  return w
}

/** Checks time, signature and that the same signed text was not used before. */
export async function accept(a: Act, signature: string): Promise<string> {
  const t = now()
  if (!Number.isInteger(a.time) || Math.abs(t - a.time) > 600) throw new Refused('This signature is too old. Please sign again.')
  const message = messageFor(a)
  if (!(await checkSignature(message, signature, a.wallet))) throw new Refused('The signature does not belong to this wallet. Wallets that are contracts cannot sign here.', 401)
  const id = sha(a.wallet + '\n' + message)
  if (db.get('SELECT 1 FROM nonces WHERE sig=?', id)) throw new Refused('This was already sent.', 409)
  db.run('INSERT INTO nonces VALUES(?,?)', id, t)
  return message
}
