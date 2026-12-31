// Looks at one picture at a time, in a thread of its own, so the site never waits for it. The model is a file in models/pictures.
import { parentPort } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as tf from '@tensorflow/tfjs-core'
import '@tensorflow/tfjs-backend-cpu'
import { loadLayersModel, type LayersModel } from '@tensorflow/tfjs-layers'
import { BadPicture, decode, encode, fit, isNude, skin, tensorOf, type Pixels } from './pixels.ts'

const dir = join(import.meta.dirname, '..', '..', 'models', 'pictures')
let model: Promise<LayersModel> | null = null
function load() {
  return (model ??= (async () => {
    tf.env().set('IS_TEST', true) // keeps the library from advertising its faster version in the log
    await tf.setBackend('cpu')
    const j = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8')), w = readFileSync(join(dir, 'weights.bin'))
    return loadLayersModel({ load: async () => ({ modelTopology: j.modelTopology, weightSpecs: j.weightsManifest[0].weights, weightData: w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength) as ArrayBuffer }) })
  })())
}
const NAMES = ['drawing', 'hentai', 'neutral', 'porn', 'sexy']

async function look(p: Pixels): Promise<Record<string, number>> {
  const net = await load()
  const out = tf.tidy(() => net.predict(tf.tensor4d(tensorOf(p), [1, 224, 224, 3])) as tf.Tensor)
  const v = await out.data()
  out.dispose()
  return Object.fromEntries(NAMES.map((n, i) => [n, v[i]!]))
}
parentPort!.on('message', async (m: { id: number; bytes: Uint8Array; w: number; h: number }) => {
  try {
    const p = decode(Buffer.from(m.bytes))
    if (p.width < m.w / 4 || p.height < m.h / 4) throw new BadPicture(`This picture is too small. ${m.w} by ${m.h} pixels is best.`)
    const scores = await look(p), share = skin(p)
    if (isNude(scores, share)) throw new BadPicture('Our filter takes this for a nude picture. If that is wrong, a larger and sharper version often helps.')
    parentPort!.postMessage({ id: m.id, ...encode(fit(p, m.w, m.h)), scores, skin: share })
  } catch (e) {
    parentPort!.postMessage(e instanceof BadPicture ? { id: m.id, said: e.message } : { id: m.id, error: e instanceof Error ? e.message : String(e) })
  }
})
