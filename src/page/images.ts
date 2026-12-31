// Pictures for pages. Whatever comes in is taken apart to bare pixels and written again, so nothing hidden in a file survives.
// Then a small model looks for nudity. Both happen here in a worker, no picture is sent anywhere.
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { Refused, sha } from '../auth/messages.ts'
import { now } from '../util/num.ts'

interface Done { bytes: Uint8Array; mime: string; scores: Record<string, number>; skin: number }
let worker: Worker | null = null
let turn = 0
const waiting = new Map<number, { done: (v: Done) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>()
function drop(e: Error) {
  for (const w of waiting.values()) { clearTimeout(w.timer); w.fail(e) }
  waiting.clear()
  void worker?.terminate()
  worker = null
}
function work(bytes: Uint8Array, w: number, h: number): Promise<Done> {
  if (!worker) {
    const mine = (worker = new Worker(join(import.meta.dirname, 'look-worker.ts'), { resourceLimits: { maxOldGenerationSizeMb: 512 } }))
    mine.unref()
    mine.on('message', m => {
      const x = waiting.get(m.id)
      if (!x) return
      waiting.delete(m.id)
      clearTimeout(x.timer)
      if (m.said) x.fail(new Refused(m.said))
      else if (m.error) x.fail(new Error(m.error))
      else x.done(m)
    })
    mine.on('error', () => { if (worker === mine) drop(new Refused('This picture cannot be read.')) })
    mine.on('exit', () => { if (worker === mine) worker = null })
  }
  const id = ++turn
  return new Promise((done, fail) => {
    waiting.set(id, { done, fail, timer: setTimeout(() => drop(new Refused('This picture took too long to read. A smaller one works better.')), 45_000) })
    worker!.postMessage({ id, bytes, w, h })
  })
}
export const stopLooking = async () => { await worker?.terminate(); worker = null }

/** Reads, looks at and keeps a picture. Gives back the name it is kept under, the fingerprint of what is shown. */
export async function takePicture(raw: Uint8Array, kind: 'logo' | 'banner'): Promise<{ hash: string; mime: string; w: number; h: number }> {
  const c = config.content, [w, h] = kind === 'logo' ? [c.logoPx, c.logoPx] : [c.bannerWidth, c.bannerHeight]
  if (raw.length > c.uploadMaxBytes) throw new Refused('This picture is too large. Three megabytes is the most.')
  const r = await work(raw, w, h), hash = sha(r.bytes)
  db.run('INSERT OR IGNORE INTO images(hash,mime,w,h,bytes,at) VALUES(?,?,?,?,?,?)', hash, r.mime, w, h, r.bytes, now())
  return { hash, mime: r.mime, w, h }
}
export const picture = (hash: string) => db.get<{ mime: string; bytes: Uint8Array; hidden: number }>('SELECT mime,bytes,hidden FROM images WHERE hash=?', hash)
