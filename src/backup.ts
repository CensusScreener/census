// Everything a chain cannot give back: what people wrote, voted, asked and paid for. Prices and trades are read again after a loss.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dataDir } from './config.ts'
import { db } from './db.ts'

export const KEPT = ['pages', 'contents', 'judges', 'links', 'images', 'history', 'rounds', 'candidates', 'ballots', 'recalls', 'intents', 'burns', 'questions', 'calls', 'reports', 'sealed']
const folder = join(dataDir, 'backups')

/** A small file a day, the last fourteen are kept. */
export function backup(day = new Date().toISOString().slice(0, 10)): string {
  mkdirSync(folder, { recursive: true })
  const to = join(folder, `census-${day}.db`), half = to + '.new'
  if (existsSync(half)) rmSync(half)
  db.raw.prepare('ATTACH ? AS b').run(half)
  try {
    db.raw.exec('BEGIN')
    for (const t of KEPT) db.raw.exec(`CREATE TABLE b.${t} AS SELECT * FROM main.${t}`)
    db.raw.exec('COMMIT')
  } catch (e) { try { db.raw.exec('ROLLBACK') } catch { /* nothing open */ } throw e } finally { db.raw.exec('DETACH b') }
  renameSync(half, to)
  const all = readdirSync(folder).filter(f => /^census-\d{4}-\d\d-\d\d\.db$/.test(f)).sort()
  for (const f of all.slice(0, -14)) rmSync(join(folder, f))
  return to
}
/** Puts a backup into an empty database. Refuses when there is already something in it. */
export function restore(from: string): Record<string, number> {
  if (!existsSync(from)) throw new Error('There is no such file')
  new DatabaseSync(from, { readOnly: true }).close()
  for (const t of KEPT) if (db.get(`SELECT 1 FROM ${t} LIMIT 1`)) throw new Error(`The database already has ${t} in it`)
  const n: Record<string, number> = {}
  db.raw.prepare('ATTACH ? AS b').run(from)
  try {
    db.raw.exec('BEGIN')
    for (const t of KEPT) {
      const cols = db.raw.prepare(`SELECT name FROM pragma_table_info('${t}', 'b')`).all().map((c: any) => c.name).join(',')
      if (!cols) { n[t] = 0; continue } // a copy from before this table was there
      n[t] = Number(db.raw.prepare(`INSERT INTO main.${t}(${cols}) SELECT ${cols} FROM b.${t}`).run().changes)
    }
    db.raw.exec('COMMIT')
  } catch (e) { db.raw.exec('ROLLBACK'); throw e } finally { db.raw.exec('DETACH b') }
  return n
}
