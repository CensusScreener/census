// Questions. Read by the filter before anything is paid, shown as soon as the burn is on the chain, answered by one signature.
import { db } from '../db.ts'
import { config } from '../config.ts'
import type { Token } from '../market/store.ts'
import { Refused, type Act } from '../auth/messages.ts'
import { roleOf } from './pages.ts'
import { readText } from './filter.ts'
import { changed } from './history.ts'
import { cleanText } from '../util/text.ts'
import { now } from '../util/num.ts'

export interface Question { id: number; chain: number; token: string; ref: string; asker: string; body: string; tx: string; at: number; removed: string | null; answer: string | null; answer_by: string | null; answer_role: string | null; answer_sig: string | null; answer_message: string | null; answered_at: number | null }

export function readQuestion(text: unknown): string {
  const s = cleanText(text, 2000).replace(/\n+/g, ' '), n = [...s].length
  if (n < config.ask.minLength) throw new Refused(`A question needs at least ${config.ask.minLength} letters.`)
  if (n > config.ask.maxLength) throw new Refused(`A question can have ${config.ask.maxLength} letters at most. This one has ${n}.`)
  const r = readText(s)
  if (!r.ok) throw new Refused(r.why)
  return s
}
export const questions = (chain: number, token: string, n = 50) => db.all<Question>('SELECT * FROM questions WHERE chain=? AND token=? ORDER BY id DESC LIMIT ?', chain, token, n)

export function answer(t: Token, a: Act, sig: string, message: string) {
  const d = a.data as any
  const q = db.get<Question>('SELECT * FROM questions WHERE id=? AND chain=? AND token=?', Number(d.id), t.chain, t.address)
  if (!q || q.removed) throw new Refused('This question is not here.', 404)
  if (d.question !== q.body) throw new Refused('The signed question is not the one on the page.')
  const role = roleOf(t, a.wallet)
  if (!role) throw new Refused("Only the developer's own wallet, or the runner the holders chose, can answer.", 403)
  const text = cleanText(d.text, config.ask.maxAnswerLength)
  const r = readText(text)
  if (!r.ok && r.kind !== 'link' && r.kind !== 'noise') throw new Refused(r.why)
  if (!r.ok && r.kind === 'link') throw new Refused('Please leave out links. The links of the project belong on its page.')
  if (!text) throw new Refused('The answer is empty.')
  if (q.answer && q.answered_at && now() - q.answered_at > 900) throw new Refused('This question is answered. An answer can be corrected for fifteen minutes.', 409)
  db.run('UPDATE questions SET answer=?,answer_by=?,answer_role=?,answer_sig=?,answer_message=?,answered_at=? WHERE id=?', text, a.wallet, role, sig, message, now(), q.id)
  changed(t.chain, t.address)
}
