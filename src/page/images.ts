// Pictures for pages. Whatever comes in is taken apart to bare pixels and written again, so nothing hidden in a file survives.
// Then a small model looks for nudity. Both happen here, no picture is sent anywhere.
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { Refused, sha } from '../auth/messages.ts'
import { now } from '../util/num.ts'

export interface Pixels { width: number; height: number; data: Uint8Array }
const MAX_SIDE = 4096

export function decode(b: Buffer): Pixels {
  if (b.length > config.content.uploadMaxBytes) throw new Refused('This picture is too large. Three megabytes is the most.')
  try {
    if (b[0] === 0xff && b[1] === 0xd8) {
      const r = jpeg.decode(b, { useTArray: true, maxMemoryUsageInMB: 256, maxResolutionInMP: 17 })
      return { width: r.width, height: r.height, data: r.data }
    }
    if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
      const w = b.readUInt32BE(16), h = b.readUInt32BE(20)
      if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Refused('This picture has too many pixels.')
      const r = PNG.sync.read(b)
      return { width: r.width, height: r.height, data: r.data }
    }
  } catch (e) {
    if (e instanceof Refused) throw e
    throw new Refused('This picture cannot be read.')
  }
  throw new Refused('Please use a JPEG or a PNG picture.')
}

/** Cuts the middle to the wanted shape and averages pixels down to the wanted size. */
export function fit(p: Pixels, w: number, h: number): Pixels {
  const scale = Math.min(p.width / w, p.height / h), cw = w * scale, ch = h * scale
  const x0 = (p.width - cw) / 2, y0 = (p.height - ch) / 2
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const ya = y0 + y * scale, yb = Math.max(ya + scale, ya + 1)
    for (let x = 0; x < w; x++) {
      const xa = x0 + x * scale, xb = Math.max(xa + scale, xa + 1)
      let r = 0, g = 0, b = 0, a = 0, n = 0
      for (let sy = Math.floor(ya); sy < yb && sy < p.height; sy++) {
        const wy = Math.min(sy + 1, yb) - Math.max(sy, ya)
        for (let sx = Math.floor(xa); sx < xb && sx < p.width; sx++) {
          const ww = wy * (Math.min(sx + 1, xb) - Math.max(sx, xa)), i = (sy * p.width + sx) * 4, al = p.data[i + 3]! * ww
          r += p.data[i]! * al; g += p.data[i + 1]! * al; b += p.data[i + 2]! * al; a += al; n += ww
        }
      }
      const o = (y * w + x) * 4
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / n }
    }
  }
  return { width: w, height: h, data: out }
}

const flat = (p: Pixels) => { for (let i = 3; i < p.data.length; i += 4) if (p.data[i]! < 250) return false; return true }

let worker: Worker | null = null
const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>()
let turn = 0
function look(pixels: Float32Array): Promise<Record<string, number>> {
  if (!worker) {
    worker = new Worker(join(import.meta.dirname, 'look-worker.ts'))
    worker.unref()
    worker.on('message', m => { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w?.fail(new Error(m.error)); else w?.done(m.scores) })
    worker.on('error', e => { for (const w of waiting.values()) w.fail(e); waiting.clear(); worker = null })
  }
  const id = ++turn
  return new Promise((done, fail) => { waiting.set(id, { done, fail }); worker!.postMessage({ id, pixels }) })
}
export const stopLooking = async () => { await worker?.terminate(); worker = null }

export async function scores(p: Pixels): Promise<Record<string, number>> {
  // the whole picture squeezed into the square the model knows, on white
  const s = squeeze(p, 224), f = new Float32Array(224 * 224 * 3)
  for (let i = 0, o = 0; i < s.data.length; i += 4) { const a = s.data[i + 3]! / 255; for (let k = 0; k < 3; k++) f[o++] = (s.data[i + k]! * a + 255 * (1 - a)) / 255 }
  return look(f)
}
function squeeze(p: Pixels, n: number): Pixels {
  // large pictures are averaged down first, small ones are drawn larger smoothly: hard steps confuse the model
  if (p.width > n * 1.5 && p.height > n * 1.5) return squeezeDown(p, n)
  const out = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const fy = Math.max(0, Math.min(p.height - 1, ((y + 0.5) * p.height) / n - 0.5)), fx = Math.max(0, Math.min(p.width - 1, ((x + 0.5) * p.width) / n - 0.5))
    const y0 = Math.floor(fy), x0 = Math.floor(fx), y1 = Math.min(p.height - 1, y0 + 1), x1 = Math.min(p.width - 1, x0 + 1), ty = fy - y0, tx = fx - x0
    for (let k = 0; k < 4; k++) {
      const at = (yy: number, xx: number) => p.data[(yy * p.width + xx) * 4 + k]!
      out[(y * n + x) * 4 + k] = (at(y0, x0) * (1 - tx) + at(y0, x1) * tx) * (1 - ty) + (at(y1, x0) * (1 - tx) + at(y1, x1) * tx) * ty
    }
  }
  return { width: n, height: n, data: out }
}
function squeezeDown(p: Pixels, n: number): Pixels {
  const out = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const ya = Math.floor((y * p.height) / n), yb = Math.max(ya + 1, Math.floor(((y + 1) * p.height) / n)), xa = Math.floor((x * p.width) / n), xb = Math.max(xa + 1, Math.floor(((x + 1) * p.width) / n))
    const c = [0, 0, 0, 0]
    for (let sy = ya; sy < yb; sy++) for (let sx = xa; sx < xb; sx++) for (let k = 0; k < 4; k++) c[k]! += p.data[(sy * p.width + sx) * 4 + k]!
    for (let k = 0; k < 4; k++) out[(y * n + x) * 4 + k] = c[k]! / ((yb - ya) * (xb - xa))
  }
  return { width: n, height: n, data: out }
}
/** Share of the picture in the range of colours skin has. */
export function skin(p: Pixels): number {
  let n = 0, all = 0
  const step = Math.max(1, Math.floor((p.width * p.height) / 40_000)) * 4
  for (let i = 0; i < p.data.length; i += step) {
    const r = p.data[i]!, g = p.data[i + 1]!, b = p.data[i + 2]!
    if (p.data[i + 3]! < 128) continue
    all++
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
    if (cb >= 77 && cb <= 127 && cr >= 135 && cr <= 175 && r > g && r > 50) n++
  }
  return all ? n / all : 0
}
/** The model alone takes blurred windows for skin, so below certainty the colours have to agree. */
export const isNude = (s: Record<string, number>, skinShare: number) => {
  const bad = s.porn! + s.hentai!
  return bad > 0.93 || (bad > 0.65 && skinShare > 0.25) || (bad + s.sexy! > 0.75 && skinShare > 0.35)
}

export async function takePicture(raw: Buffer, kind: 'logo' | 'banner'): Promise<{ hash: string; mime: string; w: number; h: number }> {
  const c = config.content, p = decode(raw)
  const [w, h] = kind === 'logo' ? [c.logoPx, c.logoPx] : [c.bannerWidth, c.bannerHeight]
  if (p.width < w / 4 || p.height < h / 4) throw new Refused(`This picture is too small. ${w} by ${h} pixels is best.`)
  if (isNude(await scores(p), skin(p))) throw new Refused('Our filter takes this for a nude picture. If that is wrong, a larger and sharper version often helps.')
  const s = fit(p, w, h)
  let bytes: Buffer, mime: string
  if (flat(s)) { bytes = Buffer.from(jpeg.encode({ width: w, height: h, data: s.data }, 86).data); mime = 'image/jpeg' }
  else { const png = new PNG({ width: w, height: h }); png.data = Buffer.from(s.data); bytes = PNG.sync.write(png, { deflateLevel: 9 }); mime = 'image/png' }
  const hash = sha(bytes)
  db.run('INSERT OR IGNORE INTO images(hash,mime,w,h,bytes,at) VALUES(?,?,?,?,?,?)', hash, mime, w, h, bytes, now())
  return { hash, mime, w, h }
}
export const picture = (hash: string) => db.get<{ mime: string; bytes: Uint8Array; hidden: number }>('SELECT mime,bytes,hidden FROM images WHERE hash=?', hash)
