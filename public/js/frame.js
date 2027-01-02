// In the frame on somebody else's website: the price lights up for a moment when it moves.
import { $, calm } from './site.js'

const p = $('[data-f="p"]')
if (p && !calm) {
  let last = p.textContent, off
  new MutationObserver(() => {
    if (p.textContent === last) return
    last = p.textContent
    p.classList.add('is-new')
    clearTimeout(off)
    off = setTimeout(() => p.classList.remove('is-new'), 700)
  }).observe(p, { childList: true, characterData: true, subtree: true })
}
