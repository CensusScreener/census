// In a frame that follows its visitor: light or dark, as their device has it. Runs before the first paint.
(function () {
  var r = document.documentElement, m = matchMedia('(prefers-color-scheme: light)')
  function set() { r.setAttribute('data-theme', m.matches ? 'light' : 'dark') }
  set()
  m.addEventListener('change', function () { set(); dispatchEvent(new Event('theme')) })
})()
