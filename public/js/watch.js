import { $, ask, alertList, alertRow, watching } from './site.js'
async function draw() {
  const l = watching(), box = $('#watched')
  $('#nowatch').hidden = l.length > 0
  box.hidden = !l.length
  if (l.length) { const r = await fetch('/watchlist/rows?t=' + encodeURIComponent(l.join(','))).catch(() => null); if (r?.ok) { $('#rows').innerHTML = await r.text(); document.dispatchEvent(new Event('visibilitychange')) } }
}
function bells() { const a = alertList(); $('#alertbox').hidden = !a.length; $('#alerts').replaceChildren(...a.map(alertRow)) }
draw(); bells()
addEventListener('alerts', bells)
setInterval(() => { if (!document.hidden && !$('#rows').matches(':hover')) draw() }, 30000)
void ask
