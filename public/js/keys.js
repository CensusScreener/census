// Adding a second key, and what can be done with one that is there.
import { $, $$, ask, make, note, say } from './site.js'
import { connect, delivered, sign } from './sign.js'
import { askKey, fileOf, newKey, readKey, work } from './key.js'

const box = $('#keybox'), room = $('.keybox__do'), out = $('#keysay'), steps = $$('.keysteps li')
const tell = t => say(out, t)
const at = n => steps.forEach((l, i) => { l.classList.toggle('on', i === n); l.classList.toggle('past', i < n) })
const button = (text, run, cls = 'btn--lamp') => make('button', { type: 'button', class: 'btn ' + cls, onclick: async e => { const b = e.currentTarget; b.disabled = true; try { await run() } catch (x) { say(out, x.message, 'bad') } finally { b.disabled = false } } }, text)
const show = (...l) => room.replaceChildren(...l)
const day = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
let w = null

/** One step of the contract: the wallet signs its text when it has to, the key signs its number when it has to. */
async function step(name, seed, key) {
  const q = await ask('/key/ask', { step: name, wallet: w.address, key })
  let walletSig, keySig
  if (q.text) { tell('Please sign in your wallet. It costs nothing.'); walletSig = await sign(w, q.text) }
  if (q.digest) { tell('The second key is signing. This takes a few seconds.'); keySig = (await work(seed, q.digest)).sig }
  tell('X Layer is checking it.')
  return delivered(w, await ask('/key/send', { step: name, wallet: w.address, key, walletSig, keySig }), tell)
}

async function start() {
  tell('Opening your wallet.')
  w = await connect('evm')
  const s = await ask('/key/state?wallet=' + w.address)
  say(out, '')
  if (s.key) return there(s)
  at(1)
  tell('Your browser is making the key.')
  const k = await newKey()
  say(out, '')
  save(k)
}

function save(k) {
  const text = fileOf(k.secret, k.key, w.address), get = () => { const a = make('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'census-key.txt' }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); next() }
  const copy = async () => { try { await navigator.clipboard.writeText(text); note('Copied. Paste it somewhere safe.'); next() } catch { throw new Error('This browser does not let us copy. Please save the file.') } }
  const row = make('div', { class: 'act' }, button('Save the key file', get), button('Copy it instead', copy, 'btn--line'))
  let went = false
  function next() {
    if (went) return
    went = true
    tell('Now open what you saved once, so we both know it is there.')
    row.append(button('Open the saved key', async () => { const seed = await askKey(k.key, 'Show that you have it', 'Choose the file you just saved, or paste the key.'); finish(seed, k.key) }, 'btn--line'))
  }
  show(row)
}
function finish(seed, key) {
  at(2)
  tell('The key is safe with you. Last step, both sign.')
  show(button('Sign and add the key', async () => { await step('add', seed, key); done('Both have signed, and X Layer has checked it.') }))
}
function done(text) {
  steps.forEach(l => { l.classList.remove('on'); l.classList.add('past') })
  $('h2', box).lastChild.textContent = 'Your second key is on'
  $('p', box).textContent = 'It covers every page of this wallet.'
  say(out, text, 'good')
  show(make('a', { class: 'btn btn--lamp', href: '/keys/' + w.address }, 'See it'))
}

/** This wallet has a key already. */
function there(s) {
  $('h2', box).lastChild.textContent = s.lost_at ? 'This key was reported lost' : 'Your second key is on'
  $('p', box).textContent = s.lost_at ? (s.now >= s.lost_at ? 'The seven days are over, and the key did not say stop. It can be removed now.' : `It can be removed on ${day(s.lost_at)}. If that was not you, stop it with the key.`) : `It is on since ${day(s.since)} and covers every page of this wallet.`
  $('.keysteps', box).hidden = true
  const again = text => { say(out, text, 'good'); setTimeout(() => location.reload(), 1800) }
  const stop = button('It is not lost, stop it', async () => { await step('stop', await askKey(s.key, 'Stop the removal')); again('Stopped. The key stays.') })
  if (s.lost_at) return show(make('div', { class: 'act' }, stop, s.now >= s.lost_at ? button('Remove it now', async () => { await step('finish'); again('The key is removed.') }, 'btn--line') : null))
  show(make('div', { class: 'act act--three' }, make('a', { class: 'btn btn--lamp', href: '/keys/' + w.address }, 'See what it signed'),
    button('Remove the key', async () => { await step('remove', await askKey(s.key, 'Remove the second key', 'The key has to agree. Choose the file you saved.')); again('The key is removed.') }, 'btn--line'),
    button('I have lost it', async () => { await step('lost'); again('It is removed in seven days, unless the key says stop.') }, 'btn--line')))
}
$('#keygo').addEventListener('click', async e => { const b = e.currentTarget; b.disabled = true; try { await start() } catch (x) { say(out, x.message, 'bad') } finally { b.disabled = false } })
void readKey
