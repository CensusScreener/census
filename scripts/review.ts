// Looking at reports. It can take down a picture, a link or a question, or keep it. Numbers, calls and history have no such switch.
//   DATA_DIR=/data node scripts/review.ts                                  lists what is open
//   DATA_DIR=/data node scripts/review.ts <number> removed "why"           takes it down, the reason is shown in the page's history
//   DATA_DIR=/data node scripts/review.ts <number> kept                    leaves it, and it cannot be hidden by reports again
import { chainById } from '../src/config.ts'
import { db } from '../src/db.ts'
import { REASONS, review, type Report } from '../src/page/pages.ts'

const [, , n, verdict, why = ''] = process.argv
if (!n) {
  const l = db.all<Report & { chain: number; token: string; n: number; words: string | null }>("SELECT min(id) id,chain,token,what,target,min(reason) reason,group_concat(words,' | ') words,count(*) n,min(at) at FROM reports WHERE state='open' GROUP BY chain,token,target ORDER BY n DESC, at LIMIT 200")
  if (!l.length) console.log('Nothing is open.')
  for (const r of l) {
    const body = r.what === 'question' ? db.get<{ body: string }>('SELECT body FROM questions WHERE id=?', Number(r.target))?.body : r.target
    console.log(`${r.id}  ${r.n} ${r.n === 1 ? 'report' : 'reports'}  ${r.what} on /t/${chainById.get(r.chain)?.slug}/${r.token}\n    ${body}\n    ${REASONS[r.reason as keyof typeof REASONS] ?? r.reason}. ${r.words ?? ''}`)
  }
} else {
  const r = db.get<Report & { chain: number; token: string }>('SELECT * FROM reports WHERE id=?', Number(n))
  if (!r || (verdict !== 'removed' && verdict !== 'kept') || (verdict === 'removed' && !why)) { console.error('Usage: node scripts/review.ts <number> removed "why", or <number> kept'); process.exit(1) }
  review(r.chain, r.token, r.target, verdict, why)
  console.log(verdict === 'removed' ? 'Taken down.' : 'It stays.')
}
db.close()
