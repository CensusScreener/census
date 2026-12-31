// Runs before the first paint, so the page never flashes in the wrong theme.
(function () {
  var r = document.documentElement
  r.classList.add('js')
  try { if (localStorage.getItem('census-theme') === 'light') r.setAttribute('data-theme', 'light') } catch (e) { /* private window */ }
})()
