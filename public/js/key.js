// The second key in the browser: made here, saved as a file, read back from it, and used to sign. It is never sent and never stored.
import { $, make } from './site.js'

const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('')
const bytes = s => Uint8Array.from(s.match(/../g) ?? [], x => parseInt(x, 16))
const mark = async seed => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(seed))).slice(0, 4))

let worker, n = 0
const open = new Map()
/** The public half for a secret, and its signature when there is something to sign. */
export function work(seed, digest) {
  if (!worker) {
    worker = new Worker('/js/keywork.js', { type: 'module' })
    worker.onmessage = e => { const o = open.get(e.data.id); open.delete(e.data.id); if (o) e.data.error ? o[1](new Error('This key does not work.')) : o[0](e.data) }
    worker.onerror = () => { for (const [, no] of open.values()) no(new Error('This browser cannot use a second key. Please try another one.')); open.clear(); worker = null }
  }
  return new Promise((yes, no) => { open.set(++n, [yes, no]); worker.postMessage({ id: n, seed, digest }) })
}

export async function newKey() {
  const seed = hex(crypto.getRandomValues(new Uint8Array(48)))
  return { seed, secret: `census-key-${seed}${await mark(seed)}`, key: (await work(seed)).open }
}
/** Finds the key in a file or in pasted text. */
export async function readKey(text) {
  const m = /census-key-([0-9a-f]{96})([0-9a-f]{8})(?![0-9a-f])/.exec(text)
  if (!m || (await mark(m[1])) !== m[2]) throw new Error('There is no second key in this. Please choose the file you saved, or paste the whole line that starts with census-key.')
  return m[1]
}
export const fileOf = (secret, key, wallet) => `Census, second key

Wallet: ${wallet}
Public half: ${key}

The key. Show it to nobody:
${secret}

Keep this file away from your wallet, on another device or printed on paper.
Changes to your Census pages need it. Census has no copy and cannot make a new one.
`

/** Asks for the saved key and gives back its secret. `want` is the public half it has to belong to. */
export function askKey(want, title = 'Your second key signs too', words = 'Choose the file you saved when you added the key. It stays in this browser.') {
  return new Promise((done, fail) => {
    let got = null
    const say = make('p', { class: 'say', role: 'status' }), file = make('input', { type: 'file', accept: '.txt,text/plain' }), text = make('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'census-key-', 'aria-label': 'Second key' })
    const use = async t => {
      say.textContent = 'Looking at the key.'; say.className = 'say'
      try { const seed = await readKey(t), k = await work(seed); if (k.open !== want) throw new Error('This is a second key, but not the one of this wallet.'); got = seed; box.close() } catch (e) { say.textContent = e.message; say.className = 'say is-bad' }
    }
    file.addEventListener('change', async () => { const f = file.files[0]; if (f) await use(f.size < 20000 ? await f.text() : ''); file.value = '' })
    const box = make('dialog', { class: 'keyask' }, make('h2', {}, title), make('p', {}, words), make('label', { class: 'drop' }, make('b', {}, 'Choose the key file'), make('small', {}, 'census-key.txt'), file),
      make('form', { method: 'dialog', class: 'inline', onsubmit: e => { e.preventDefault(); void use(text.value) } }, text, make('button', { class: 'btn btn--line btn--sm' }, 'Use it')), say,
      make('div', { class: 'act' }, make('button', { type: 'button', class: 'btn btn--line btn--sm', onclick: () => box.close() }, 'Close')))
    box.addEventListener('close', () => { box.remove(); got ? done(got) : fail(new Error('The second key did not sign. Nothing was changed.')) })
    document.body.append(box)
    box.showModal()
  })
}
void $
