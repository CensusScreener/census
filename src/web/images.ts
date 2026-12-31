// Pictures of pages, one address per content, and taking new ones in.
import { picture, takePicture } from '../page/images.ts'
import { Refused } from '../auth/messages.ts'
import { config } from '../config.ts'
import { json, limits, readBody, route } from './http.ts'

route('GET', '/img/:hash', 'file', a => {
  const p = /^[0-9a-f]{64}$/.test(a.params[0]!) ? picture(a.params[0]!) : undefined
  if (!p || p.hidden) throw new Refused('Not found.', 404)
  // an hour only: a picture that was taken down has to disappear
  return { body: Buffer.from(p.bytes), type: p.mime, cache: 'public, max-age=3600', headers: { 'content-disposition': 'inline', 'content-security-policy': "default-src 'none'" } }
})
let busy = 0
route('POST', '/act/picture', 'write', async a => {
  const kind = a.query.get('kind') === 'banner' ? 'banner' : 'logo'
  if (!limits.take(a.who, 'picture', 8)) throw new Refused('Please wait a moment before the next picture.', 429)
  if (Number(a.req.headers['content-length'] ?? 0) > config.content.uploadMaxBytes) throw new Refused('This picture is too large. Three megabytes is the most.', 413)
  if (busy >= 4) throw new Refused('Many pictures are being read right now. Please try again in a moment.', 503)
  busy++
  try { return json(await takePicture(await readBody(a.req, config.content.uploadMaxBytes), kind)) } finally { busy-- }
})
