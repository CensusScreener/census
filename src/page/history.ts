// The public history of a page. Lines are only ever added.
import { db } from '../db.ts'
import { now } from '../util/num.ts'

export type Kind = 'part' | 'paid' | 'edit' | 'propose' | 'decided' | 'released' | 'vote' | 'runner' | 'left' | 'recall' | 'report' | 'removed' | 'back' | 'link' | 'key'
export interface Line { id: number; ts: number; kind: Kind; text: string; who: string | null; tx: string | null; data: string | null }
export const listeners = new Set<(chain: number, token: string) => void>()

export function note(chain: number, token: string, kind: Kind, text: string, x: { who?: string | null; tx?: string | null; data?: unknown; ts?: number } = {}) {
  db.run('INSERT INTO history(chain,token,ts,kind,text,who,tx,data) VALUES(?,?,?,?,?,?,?,?)', chain, token, x.ts ?? now(), kind, text, x.who ?? null, x.tx ?? null, x.data === undefined ? null : JSON.stringify(x.data))
  changed(chain, token)
}
export const changed = (chain: number, token: string) => { for (const f of listeners) f(chain, token) }
export const historyOf = (chain: number, token: string, n = 100) => db.all<Line>('SELECT * FROM history WHERE chain=? AND token=? ORDER BY id DESC LIMIT ?', chain, token, n)
