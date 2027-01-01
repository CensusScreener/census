// Draws a share card: the photo of the wall, the token's picture, and its numbers. Runs beside the site, one card at a time.
import { parentPort } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import letters from './card/letters.json' with { type: 'json' }

const W = 1200, H = 630, here = import.meta.dirname
type Rgb = [number, number, number]
const INK: Rgb = [243, 235, 228], SOFT: Rgb = [203, 189, 183], LAMP: Rgb = [242, 196, 90], DOWN: Rgb = [185, 154, 169], NIGHT: Rgb = [23, 16, 18]
interface Set { size: number; up: number; glyphs: Record<string, number[]> }
const sets = letters as unknown as Record<string, Set>
const sheet = PNG.sync.read(readFileSync(join(here, 'card', 'letters.png')))

export interface Card { name: string; address: string; line: string; price: string; change: string; down: boolean; facts: string; status: string; lit: boolean; picture: Uint8Array | null; mime: string }

let ground: Uint8Array | null = null
/** The wall on the right, the page's own dark on the left where the words stand. */
function base(): Uint8Array {
  if (ground) return ground
  const p = jpeg.decode(readFileSync(join(here, '..', '..', 'public', 'photos', 'second-dark.jpg')), { useTArray: true, maxMemoryUsageInMB: 600 })
  const s = p.height / H, x0 = p.width - (W + 90) * s, o = new Uint8Array(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, n = 0
    for (let v = Math.floor(y * s); v < (y + 1) * s && v < p.height; v++) for (let u = Math.floor(x0 + x * s); u < x0 + (x + 1) * s && u < p.width; u++) { const i = (v * p.width + u) * 4; r += p.data[i]!; g += p.data[i + 1]!; b += p.data[i + 2]!; n++ }
    const t = Math.max(0, Math.min(1, (x - 560) / 520)), k = t * t * (3 - 2 * t) * 0.95, i = (y * W + x) * 4
    o[i] = NIGHT[0] + (r / n - NIGHT[0]) * k; o[i + 1] = NIGHT[1] + (g / n - NIGHT[1]) * k; o[i + 2] = NIGHT[2] + (b / n - NIGHT[2]) * k; o[i + 3] = 255
  }
  return (ground = o)
}
const put = (o: Uint8Array, x: number, y: number, c: Rgb, a: number) => {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return
  const i = (y * W + x) * 4
  for (let k = 0; k < 3; k++) o[i + k] = o[i + k]! + (c[k]! - o[i + k]!) * a
}
const canWrite = (set: string, s: string) => [...s].every(c => sets[set]!.glyphs[c])
const width = (set: string, s: string) => [...s].reduce((a, c) => a + (sets[set]!.glyphs[c]?.[6] ?? 0), 0)
/** Writes a line with its top at y. Cuts it with three dots when it would leave its place. */
function write(o: Uint8Array, set: string, s: string, x: number, y: number, c: Rgb, max = 1056): number {
  if (width(set, s) > max) { while (s.length > 1 && width(set, s + '...') > max) s = [...s].slice(0, -1).join(''); s = s.trimEnd() + '...' }
  for (const ch of s) {
    const g = sets[set]!.glyphs[ch]
    if (!g) continue
    const [gx, gy, w, h, l, t, step] = g as [number, number, number, number, number, number, number], at = Math.round(x)
    for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) put(o, at + l + u, y + t + v, c, sheet.data[((gy + v) * sheet.width + gx + u) * 4]! / 255)
    x += step
  }
  return x
}
const box = (o: Uint8Array, x: number, y: number, w: number, h: number, c: Rgb) => { for (let v = y; v < y + h; v++) for (let u = x; u < x + w; u++) put(o, u, v, c, 1) }
function image(o: Uint8Array, bytes: Uint8Array, mime: string, x: number, y: number, size: number) {
  const p = mime === 'image/png' ? PNG.sync.read(Buffer.from(bytes)) : jpeg.decode(bytes, { useTArray: true })
  const side = Math.min(p.width, p.height), ox = (p.width - side) / 2, oy = (p.height - side) / 2, r = 8
  for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
    const dx = Math.max(r - u, u - (size - 1 - r), 0), dy = Math.max(r - v, v - (size - 1 - r), 0)
    if (dx * dx + dy * dy > r * r) continue
    // four samples a pixel are enough at this size
    let c: Rgb = [0, 0, 0], a = 0
    for (const [su, sv] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const) { const i = (Math.min(p.height - 1, Math.floor(oy + ((v + sv) * side) / size)) * p.width + Math.min(p.width - 1, Math.floor(ox + ((u + su) * side) / size))) * 4; for (let k = 0; k < 3; k++) c[k]! += p.data[i + k]! / 4; a += p.data[i + 3]! / 1020 }
    put(o, x + u, y + v, c, a)
  }
}
const icon = readFileSync(join(here, '..', '..', 'public', 'icon-180.png'))

function draw(c: Card | null): Buffer {
  const o = base().slice()
  image(o, icon, 'image/png', 72, 56, 46)
  write(o, 'text', 'Census', 132, 57, INK)
  if (!c) {
    write(o, 'name', 'Every token.', 72, 248, INK); write(o, 'name', 'And who still runs it.', 72, 334, INK)
    write(o, 'text', 'A free token screener for six chains.', 72, 452, SOFT)
  } else {
    const name = canWrite('name', c.name) ? c.name : c.line.split(' on ')[0]!, clear = canWrite('name', name) ? name : c.address
    if (c.picture) image(o, c.picture, c.mime, 72, 152, 120)
    write(o, 'name', clear, 220, 142, INK, 620)
    write(o, 'text', canWrite('text', c.line) ? c.line : c.line.slice(c.line.indexOf(' on ') + 4), 222, 228, SOFT, 640)
    const x = write(o, 'price', c.price, 68, 310, INK, 720) + 26
    // the window begins at 835, so a long price gets the short form of its change
    const change = [c.change, c.change.replace(' in 24 hours', ' 24h'), c.change.split(' ')[0]!].find(t => x + width('text', t) < 812)
    if (change) write(o, 'text', change, x, 370, c.down ? DOWN : LAMP)
    write(o, 'text', c.facts, 72, 446, SOFT, 736)
    if (c.lit) box(o, 72, 540, 20, 20, LAMP); else { box(o, 72, 540, 20, 20, SOFT); box(o, 75, 543, 14, 14, NIGHT) }
    write(o, 'text', c.status, 106, 527, INK, 700)
  }
  return jpeg.encode({ width: W, height: H, data: o }, 90).data
}
parentPort!.on('message', (m: { id: number; card: Card | null }) => {
  try { parentPort!.postMessage({ id: m.id, bytes: draw(m.card) }) } catch (e) { parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) }) }
})
