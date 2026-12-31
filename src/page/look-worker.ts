// Looks at one picture at a time, in a thread of its own, so the site never waits for it. The model is a file in models/pictures.
import { parentPort } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as tf from '@tensorflow/tfjs-core'
import '@tensorflow/tfjs-backend-cpu'
import { loadLayersModel, type LayersModel } from '@tensorflow/tfjs-layers'

const dir = join(import.meta.dirname, '..', '..', 'models', 'pictures')
let model: Promise<LayersModel> | null = null
function load() {
  return (model ??= (async () => {
    await tf.setBackend('cpu')
    const j = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8')), w = readFileSync(join(dir, 'weights.bin'))
    return loadLayersModel({ load: async () => ({ modelTopology: j.modelTopology, weightSpecs: j.weightsManifest[0].weights, weightData: w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength) as ArrayBuffer }) })
  })())
}
const NAMES = ['drawing', 'hentai', 'neutral', 'porn', 'sexy']

parentPort!.on('message', async (m: { id: number; pixels: Float32Array }) => {
  try {
    const net = await load()
    const out = tf.tidy(() => net.predict(tf.tensor4d(m.pixels, [1, 224, 224, 3])) as tf.Tensor)
    const p = await out.data()
    out.dispose()
    parentPort!.postMessage({ id: m.id, scores: Object.fromEntries(NAMES.map((n, i) => [n, p[i]])) })
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) })
  }
})
