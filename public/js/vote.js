// The vote on who runs a page. Standing, voting and asking for a new vote are signatures, no token leaves a wallet.
import { $, $$, note, on, say } from './site.js'
import { act } from './sign.js'

let busy = false
async function run(action, d, out, done) {
  if (busy) return
  busy = true
  try { await act(action, d, m => say(out, m)); say(out, done, 'good'); setTimeout(() => location.reload(), 1200) } catch (x) { say(out, x.message, 'bad'); busy = false }
}
for (const b of $$('[data-vote]')) b.addEventListener('click', () => run('vote', { choice: b.dataset.vote }, $('#votesay'), 'Your vote is in.'))
for (const b of $$('[data-act]')) b.addEventListener('click', () => run(b.dataset.act, {}, b.parentElement.querySelector('.say'), b.dataset.act === 'recall' ? 'You have asked for a new vote.' : 'The vote is open.'))
for (const b of $$('[data-judge]')) b.addEventListener('click', () => run('judge', { id: Number(b.dataset.judge), yes: b.dataset.yes === '1' }, $('.say', b.closest('section')), 'Your vote is in.'))
$('#stand')?.addEventListener('submit', e => { e.preventDefault(); run('stand', { words: e.target.elements.words.value }, $('.say', e.target), 'You stand for running this page.') })
// news from others never interrupts somebody who is writing or signing
on('page', () => { if (busy || /INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) note('Something changed on this page.', { name: 'Show', run: () => location.reload() }); else location.reload() })
