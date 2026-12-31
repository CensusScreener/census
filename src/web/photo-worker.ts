import { parentPort, workerData } from 'node:worker_threads'
import jpeg from 'jpeg-js'

const p = jpeg.decode(Buffer.from(workerData.bytes), { useTArray: true, maxMemoryUsageInMB: 600, maxResolutionInMP: 30 })
const w = Math.min(workerData.width as number, p.width), h = Math.round((p.height * w) / p.width), sx = p.width / w, sy = p.height / h
// first across, then down: the average of everything a new pixel covers
const mid = new Float32Array(w * p.height * 3)
for (let y = 0; y < p.height; y++) for (let x = 0; x < w; x++) {
  const a = x * sx, b = a + sx
  let r = 0, g = 0, l = 0
  for (let k = Math.floor(a); k < b && k < p.width; k++) { const v = Math.min(k + 1, b) - Math.max(k, a), i = (y * p.width + k) * 4; r += p.data[i]! * v; g += p.data[i + 1]! * v; l += p.data[i + 2]! * v }
  const o = (y * w + x) * 3
  mid[o] = r / sx; mid[o + 1] = g / sx; mid[o + 2] = l / sx
}
const out = new Uint8Array(w * h * 4)
for (let y = 0; y < h; y++) {
  const a = y * sy, b = a + sy
  for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4
    for (let c = 0; c < 3; c++) { let s = 0; for (let k = Math.floor(a); k < b && k < p.height; k++) s += mid[(k * w + x) * 3 + c]! * (Math.min(k + 1, b) - Math.max(k, a)); out[o + c] = Math.round(s / sy) }
    out[o + 3] = 255
  }
}
parentPort!.postMessage(jpeg.encode({ width: w, height: h, data: out }, 80).data)
