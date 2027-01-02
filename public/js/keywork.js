// Works on the second key away from the page, so nothing stands still while it signs. The key never leaves this browser.
import { make, sign } from './slh.js'
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('')
const bytes = s => Uint8Array.from(s.replace(/^0x/, '').match(/../g) ?? [], x => parseInt(x, 16))
onmessage = ({ data: d }) => {
  try {
    const k = make(bytes(d.seed))
    postMessage({ id: d.id, open: hex(k.open), sig: d.digest ? hex(sign(bytes(d.digest), k.secret)) : null })
  } catch { postMessage({ id: d.id, error: true }) }
}
