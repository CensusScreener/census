// The big photos. One file per slot and theme lies in public/photos. Smaller versions for smaller screens are made here once and kept on the disk.
import { Worker } from 'node:worker_threads'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from '../config.ts'
import { Refused } from '../auth/messages.ts'
import { file, route } from './http.ts'

const SLOTS = ['hero-dark', 'hero-light', 'second-dark', 'second-light']
const WIDTHS = [1600, 2400]
const kept = join(dataDir, 'photos')
const making = new Map<string, Promise<void>>()

function make(name: string, width: number, to: string): Promise<void> {
  let p = making.get(to)
  if (!p) {
    p = new Promise<void>((done, fail) => {
      const w = new Worker(join(import.meta.dirname, 'photo-worker.ts'), { workerData: { bytes: file(`photos/${name}.jpg`)!.body, width } })
      w.once('message', b => { mkdirSync(kept, { recursive: true }); writeFileSync(to + '.new', b); renameSync(to + '.new', to); done() })
      w.once('error', fail)
    }).finally(() => making.delete(to))
    making.set(to, p)
  }
  return p
}
const nameFor = (name: string, width: number) => join(kept, `${name}-${width}-${file(`photos/${name}.jpg`)!.tag}.jpg`)

/** Two layers, one per theme. The browser only loads the one it shows, in the size that fits. */
export function photo(slot: 'hero' | 'second', cls = ''): string {
  return ['dark', 'light'].map(th => {
    const n = `${slot}-${th}`, tag = file(`photos/${n}.jpg`)!.tag
    return `<div class="ph ph-${th}${cls ? ' ' + cls : ''}" style="--s:url(/photo/${n}-1600.jpg?v=${tag});--m:url(/photo/${n}-2400.jpg?v=${tag});--l:url(/photos/${n}.jpg?v=${tag})"></div>`
  }).join('')
}
route('GET', '/photo/:name', 'file', async a => {
  const m = /^([a-z]+-[a-z]+)-(\d+)\.jpg$/.exec(a.params[0]!)
  if (!m || !SLOTS.includes(m[1]!) || !WIDTHS.includes(Number(m[2]))) throw new Refused('Not found.', 404)
  const to = nameFor(m[1]!, Number(m[2]))
  if (!existsSync(to)) await make(m[1]!, Number(m[2]), to)
  return { body: readFileSync(to), type: 'image/jpeg', cache: 'public, max-age=31536000, immutable' }
})
/** Makes all sizes ahead, one after the other, so the first visitor does not wait. */
export async function warmPhotos() {
  for (const n of SLOTS) for (const w of WIDTHS) { const to = nameFor(n, w); if (!existsSync(to)) await make(n, w, to).catch(e => console.error('photo', n, w, e)) }
}
