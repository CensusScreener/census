import './lib/setup.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { picture, stopLooking, takePicture } from '../src/page/images.ts'
import { decode, isNude } from '../src/page/pixels.ts'

after(stopLooking)
const png = (w: number, h: number, f: (x: number, y: number) => number[]) => { const p = new PNG({ width: w, height: h }); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) p.data.set(f(x, y), (y * w + x) * 4); return PNG.sync.write(p) }

test('a picture is cut, made small and written new, nothing else in the file survives', async () => {
  const raw = png(700, 500, (x, y) => [x % 255, y % 255, 90, 255]), marked = Buffer.concat([raw, Buffer.from('<script>secret place</script>')])
  const r = await takePicture(marked, 'logo'), b = Buffer.from(picture(r.hash)!.bytes)
  assert.deepEqual([r.w, r.h, r.mime], [256, 256, 'image/jpeg']); assert.ok(!b.includes('secret')); assert.equal(decode(b).width, 256)
  assert.equal((await takePicture(marked, 'logo')).hash, r.hash, 'the same picture has the same name')
})
test('see-through pictures stay see-through', async () => {
  const r = await takePicture(png(300, 300, (x, y) => ((x - 150) ** 2 + (y - 150) ** 2 < 9000 ? [240, 190, 70, 255] : [0, 0, 0, 0])), 'logo')
  const p = decode(Buffer.from(picture(r.hash)!.bytes))
  assert.equal(r.mime, 'image/png'); assert.equal(p.data[3], 0); assert.equal(p.data[(128 * 256 + 128) * 4 + 3], 255)
})
test('what is no picture, too large, too many pixels or too small is refused in plain words', async () => {
  await assert.rejects(takePicture(Buffer.from('<svg onload=alert(1)>'), 'logo'), /JPEG or a PNG/)
  await assert.rejects(takePicture(Buffer.alloc(3_000_001), 'logo'), /too large/)
  await assert.rejects(takePicture(png(20, 20, () => [1, 2, 3, 255]), 'logo'), /too small/)
  const bomb = png(10, 10, () => [0, 0, 0, 255]); bomb.writeUInt32BE(50000, 16); await assert.rejects(takePicture(bomb, 'logo'), /too many pixels/)
  await assert.rejects(takePicture(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(500, 7)]), 'logo'), /cannot be read/)
  await assert.rejects(takePicture(png(300, 300, () => [1, 2, 3, 255]).subarray(0, 200), 'logo'), /cannot be read/)
})
test('a street of windows is not taken for a nude picture, and the rule asks both the model and the colours', async () => {
  await takePicture(readFileSync(new URL('../public/photos/second-dark.jpg', import.meta.url)), 'banner')
  const s = (porn: number, sexy = 0) => ({ porn, hentai: 0, sexy, neutral: 0, drawing: 0 })
  assert.equal(isNude(s(0.95), 0), true); assert.equal(isNude(s(0.7), 0.1), false); assert.equal(isNude(s(0.7), 0.4), true); assert.equal(isNude(s(0.1, 0.7), 0.5), true); assert.equal(isNude(s(0.02, 0.1), 0.9), false)
})
void jpeg
