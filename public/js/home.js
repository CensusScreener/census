// The homepage: windows that switch on and off, the figures, and the story of a takeover while one scrolls.
import { $, $$, calm as reduce } from './site.js'
import { WINKS } from './windows.js'
var doc = document, root = doc.documentElement;
// the small pictures and the second photo keep the addresses the server gave them
var second = getComputedStyle($('#band .ph-dark')).getPropertyValue('--s').trim();
var pic = function (n) { return '/tokens/t' + n + '.jpg'; };
function rnd(seed) { var s = seed; return function () { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }
function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function seg(p, a, b) { return clamp((p - a) / (b - a)); }

/* hero: windows that switch off and on. Positions are in percent of the hero photo. */
var hp = $('#heroPhoto');
if (!reduce) WINKS.forEach(function (w, i) {
  var d = doc.createElement('i'); d.className = 'wink';
  d.style.cssText = 'left:' + w.x + '%;top:' + w.y + '%;width:' + w.w + '%;height:' + w.h + '%;--d:' + (15 + (i * 7) % 13) + 's;--o:-' + ((i * 5.3) % 19).toFixed(1) + 's';
  hp.appendChild(d);
});

/* sparkline path */
function spark(seed, drift, w, h, n) {
  var r = rnd(seed), v = 0, pts = [], min = 1e9, max = -1e9, i;
  for (i = 0; i < n; i++) { v += (r() - 0.5) * 1.6 + drift * 0.11; pts.push(v); if (v < min) min = v; if (v > max) max = v; }
  var d = '';
  for (i = 0; i < n; i++) d += (i ? 'L' : 'M') + (i * w / (n - 1)).toFixed(1) + ' ' + (h - 3 - (pts[i] - min) / (max - min || 1) * (h - 6)).toFixed(1);
  return d;
}
function sparkSvg(seed, chg, w, h) {
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none"><path d="' + spark(seed, chg > 0 ? 1 : -1, w, h, 30) + '" stroke="var(--' + (chg >= 0 ? 'lamp-text' : 'down') + ')"/></svg>';
}
function pct(v) { return '<span class="' + (v >= 0 ? 'up' : 'dn') + '">' + (v >= 0 ? '+' : '') + v.toFixed(1) + '%</span>'; }
function money(v) { return v >= 1 ? v.toFixed(3) : v >= 0.01 ? v.toFixed(5) : v.toFixed(6); }

/* token page chart */
(function () {
  var d = spark(7, 1, 800, 132, 90);
  $('#tchart').innerHTML = '<path d="' + d + ' L800 150 L0 150 Z" fill="var(--lamp-soft)" transform="translate(0,10)"/><path d="' + d + '" fill="none" stroke="var(--lamp-text)" stroke-width="2" vector-effect="non-scaling-stroke" transform="translate(0,10)"/>';
})();

/* calls chart: flat, then the call, then up */
(function () {
  var r = rnd(21), n = 110, pts = [], v = 0.036, i;
  for (i = 0; i < n; i++) {
    var target = i < 34 ? 0.040 : 0.040 + (i - 34) / (n - 34) * 0.030 + Math.sin(i / 6) * 0.004;
    v += (target - v) * 0.22 + (r() - 0.5) * 0.0042; pts.push(v);
  }
  pts[34] = 0.0412; pts[n - 1] = 0.0689;
  var min = 0.028, max = 0.076, X = function (i) { return i * 800 / (n - 1); }, Y = function (p) { return 290 - (p - min) / (max - min) * 280; };
  var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p).toFixed(1); }).join('');
  var g = '';
  [0.04, 0.05, 0.06, 0.07].forEach(function (p) { g += '<path d="M0 ' + Y(p) + 'H800" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>'; });
  $('#callSvg').innerHTML = g +
    '<path d="M' + X(34) + ' ' + Y(0.0412) + 'H800" stroke="var(--ink-3)" stroke-width="1.2" stroke-dasharray="4 5" vector-effect="non-scaling-stroke" fill="none"/>' +
    '<path d="' + d + ' L800 300 L0 300Z" fill="var(--lamp-soft)"/>' +
    '<path d="' + d + '" fill="none" stroke="var(--lamp-text)" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>' +
    '<path d="M' + X(34) + ' ' + (Y(0.0412) - 7) + 'v14" stroke="var(--ink)" stroke-width="3" vector-effect="non-scaling-stroke"/>';
  var tag = $('.tag--call'); tag.style.left = (X(34) / 8) + '%'; tag.style.top = (Y(0.0412) / 3 + 3) + '%';
})();

/* pool cells */
var cells = $('#cells'), cellEls = [];
for (var c = 0; c < 20; c++) { var ci = doc.createElement('i'); ci.className = 'lit'; cells.appendChild(ci); cellEls.push(ci); }

/* the wall */
var W = [['02', 'TLWB', 0.3391, 9.7], ['01', 'STW9', 0.000482, 62.3], ['09', 'DVTY', 0.0689, 4.1], ['13', 'SLTG', 0.8335, -2.9], ['10', 'UPCH', 0.00916, -11.6], ['14', 'BRSN', 0.0537, 7.9],
  ['06', 'LMWK', 0.002938, 3.2], ['16', 'GLHR', 0.01977, -5.4], ['04', 'FTHR', 0.1142, 1.8], ['11', 'ATTC', 0.00073, 12.5], ['12', 'LNDG', 2.418, -0.6], ['15', 'CRTN', 0.0261, 5.2],
  ['07', 'GBLE', 0.00508, -7.3], ['02', 'DRMR', 0.672, 2.4], ['09', 'PRCH', 0.0399, 21.0], ['13', 'LNTL', 0.00118, -1.9], ['01', 'MULN', 0.2205, 0.7], ['10', 'STRW', 0.0845, -4.8], ['14', 'CRNC', 0.00341, 14.9], ['06', 'EAVS', 1.062, 3.6]];
var VOTERS = ['0x91b2...e07c', '0x3fa9...d210', '0xa90e...41f6', '0x52c1...7d03', '0xd6e8...30bb', '0x08f4...a6c2', '0xb37d...915e', '0x6c1a...f48d', '0xe2a5...0b77', '0x4d90...c3e1', '0x1e7b...8a09'];
var wall = $('#wall');
var big = '<div class="win win--big" id="big"><div class="big__banner"><div class="ph" style="--s:' + second + '"></div></div>' +
  '<div class="big__id"><img src="' + pic('05') + '" alt=""><div><b>Quillmoth</b><small id="bigRun">Run by holders</small></div><div class="pr">$0.04127</div></div>' +
  '<div class="big__body">' +
  '<div class="pan pan--a"><div class="ln"><span>Developer <span class="adr">0x7c4e...19ab</span> holds</span><b id="devPct">4.1%</b></div><div class="bar"><i id="devBar"></i></div>' +
  '<div class="ln sold"><span>Sold 12,400,000 QMTH</span><small>14:02</small></div><div class="ln sold"><span>Sold 9,100,000 QMTH</span><small>14:09</small></div><div class="ln sold"><span>Sold the last 6,250,000</span><small>14:11</small></div></div>' +
  '<div class="pan pan--b"><span class="ttl">Holders are voting</span>' +
  '<div class="ln"><span class="adr">0x3fa9...d210</span><b>58%</b></div><div class="bar"><i data-v=".58"></i></div>' +
  '<div class="ln"><span class="adr">0x91b2...e07c</span><b>31%</b></div><div class="bar"><i data-v=".31"></i></div>' +
  '<div class="ln"><span class="adr">0xa90e...41f6</span><b>11%</b></div><div class="bar"><i data-v=".11"></i></div></div>' +
  '<div class="pan pan--c"><span class="ttl"><i class="glyph lit"></i>Run by holders</span><div class="ln"><span>Runs the page</span><b class="adr">0x3fa9...d210</b></div><div class="ln"><span>Chosen by</span><b>Holder vote</b></div>' +
  '<div class="hist"><small>Before: developer 0x7c4e...19ab, sold out</small><small>Now: holders, since the vote</small></div></div>' +
  '</div><div class="big__dark"></div><div class="big__msg">Developer holds 0%. Page released.</div><div class="frame"></div></div>';
wall.innerHTML = big + W.slice(0, 16).map(function (t, i) {
  return '<div class="win' + (i >= 12 ? ' x-m' : '') + '"><div class="win__t"><img src="' + pic(t[0]) + '" alt="">' + t[1] + '</div><div class="win__p">$' + money(t[2]) + '</div><div class="win__c">' + pct(t[3]) + '</div>' +
    sparkSvg(200 + i * 13, t[3], 120, 26) + '<div class="win__glow"></div><div class="win__v"></div></div>';
}).join('');
var bigEl = $('#big'), smalls = $$('.win:not(.win--big)', wall), voters = [];
function pickVoters() {
  var b = bigEl.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2;
  var all = smalls.filter(function (s) { return s.offsetParent !== null; }).map(function (s) {
    var r = s.getBoundingClientRect(); return { el: s, a: Math.atan2((r.top + r.height / 2 - by) / b.height, (r.left + r.width / 2 - bx) / b.width) };
  }).sort(function (x, y) { return x.a - y.a; });
  var skip = all.length > 12 ? { 2: 1, 5: 1, 9: 1, 12: 1, 14: 1 } : { 1: 1, 4: 1, 7: 1, 10: 1 };
  voters = all.filter(function (v, i) { return !skip[i]; });
  smalls.forEach(function (s) { s.classList.remove('voter'); s.style.borderColor = ''; });
  voters.forEach(function (v, i) { $('.win__v', v.el).textContent = VOTERS[i % VOTERS.length]; });
}
var E = { a: $('.pan--a', bigEl), b: $('.pan--b', bigEl), c: $('.pan--c', bigEl), dark: $('.big__dark', bigEl), msg: $('.big__msg', bigEl), frame: $('.frame', bigEl), bar: $('#devBar'), pctEl: $('#devPct'), run: $('#bigRun'), sold: $$('.sold', bigEl), vb: $$('.pan--b .bar i', bigEl) };
var steps = $$('.tstep'), meter = $$('#tlog li'), lastLog = -1, track = $('#track'), lastStep = -1, lastPct = '', lastRun = '';
function scene(p) {
  var drain = seg(p, 0.13, 0.34), dark = seg(p, 0.36, 0.43) - seg(p, 0.82, 0.9), i;
  E.bar.style.transform = 'scaleX(' + (1 - drain) + ')';
  var pc = (4.1 * (1 - drain)).toFixed(1) + '%'; if (pc !== lastPct) { E.pctEl.textContent = pc; lastPct = pc; }
  for (i = 0; i < 3; i++) E.sold[i].style.opacity = seg(p, 0.14 + i * 0.07, 0.18 + i * 0.07);
  E.a.style.opacity = 1 - seg(p, 0.40, 0.46);
  E.dark.style.opacity = dark;
  E.msg.style.opacity = seg(p, 0.40, 0.45) - seg(p, 0.80, 0.84);
  E.b.style.opacity = seg(p, 0.47, 0.51) - seg(p, 0.78, 0.82);
  var grow = seg(p, 0.50, 0.77);
  E.vb.forEach(function (b) { b.style.transform = 'scaleX(' + (grow * parseFloat(b.getAttribute('data-v'))) + ')'; });
  E.c.style.opacity = seg(p, 0.84, 0.9);
  E.frame.style.opacity = seg(p, 0.84, 0.9);
  var run = p < 0.4 ? 'Run by developer' : p < 0.84 ? 'Nobody runs this page' : 'Run by holders';
  if (run !== lastRun) { E.run.textContent = run; lastRun = run; }
  voters.forEach(function (v, k) {
    var o = seg(p, 0.47 + k * 0.026, 0.50 + k * 0.026);
    v.el.children[4].style.opacity = o; v.el.children[5].style.opacity = o; v.el.children[5].style.transform = 'translateY(' + (6 - 6 * o) + 'px)';
    v.el.style.borderColor = o > 0.5 ? 'var(--lamp)' : '';
  });
  var s = p < 0.13 ? 0 : p < 0.46 ? 1 : p < 0.83 ? 2 : 3;
  if (s !== lastStep) { steps.forEach(function (e, k) { e.classList.toggle('on', k === s); }); lastStep = s; }
  var lg = p < 0.14 ? 0 : p < 0.38 ? 1 : p < 0.47 ? 2 : p < 0.86 ? 3 : 4;
  if (lg !== lastLog) { meter.forEach(function (e, k) { e.classList.toggle('on', k <= lg); }); lastLog = lg; }
}
var pinned = !reduce && window.innerHeight >= 560;
if (pinned) root.classList.add('pin');
pickVoters();
if (!pinned) { voters.forEach(function (v) { v.el.classList.add('voter'); }); E.vb.forEach(function (b) { b.style.transform = 'scaleX(' + b.getAttribute('data-v') + ')'; }); }

/* scroll loop */
var bandImgs = $$('#band .ph'), band = $('#band'), ticking = false;
function frame() {
  ticking = false;
  var vh = window.innerHeight;
  if (pinned) { var r = track.getBoundingClientRect(); if (r.top < vh && r.bottom > 0) scene(clamp(-r.top / (r.height - vh))); }
  if (!reduce) { var b = band.getBoundingClientRect(); if (b.top < vh && b.bottom > 0) { var y = ((b.top + b.height / 2) / vh - 0.5) * -34; bandImgs[0].style.transform = bandImgs[1].style.transform = 'translate3d(0,' + y.toFixed(1) + 'px,0)'; } }
}
function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(frame); } }
window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('resize', function () { pickVoters(); if (!pinned) voters.forEach(function (v) { v.el.classList.add('voter'); }); lastStep = -1; onScroll(); });
if (pinned) scene(0); frame();

/* one-time figure sequences */
var seqs = {
  tpage: function (el) {
    var lis = $$('#steps4 li');
    function set(s) { el.setAttribute('data-s', s); lis.forEach(function (li, k) { li.classList.toggle('on', k < s); }); }
    lis.forEach(function (li, k) { li.addEventListener('click', function () { clearTimeout(tm); set(k + 1); }); });
    var tm; if (reduce) return;
    set(1); var s = 1; (function next() { tm = setTimeout(function () { set(++s); if (s < 4) next(); }, 1250); })();
  },
  pool: function () {
    if (reduce) return;
    var st = $('#poolState'), lis = $$('#poolList li'), parts = [6, 5, 4, 3, 2], k = 0;
    cellEls.forEach(function (c) { c.classList.remove('lit'); }); lis.forEach(function (l) { l.classList.add('wait'); });
    st.innerHTML = '<i class="glyph"></i>Holders are paying';
    var at = 300;
    parts.forEach(function (n, pi) {
      setTimeout(function () { lis[pi].classList.remove('wait'); }, at);
      for (var j = 0; j < n; j++) { (function (idx, t) { setTimeout(function () { cellEls[idx].classList.add('lit'); }, t); })(k++, at + j * 80); }
      at += n * 80 + 320;
    });
    setTimeout(function () { st.innerHTML = '<i class="glyph lit"></i>Holders paid'; }, at);
  },
  askFig: function () {
    if (reduce) return; var el = $('#typed'), txt = el.textContent, i = 0; el.textContent = '';
    (function type() { el.textContent = txt.slice(0, ++i); if (i < txt.length) setTimeout(type, 42); })();
  },
  plot: function (el) { el.classList.add('in'); },
  phone: function (el) { stagger($$('.chk', el), 240); },
  rcpt: function (el) { stagger($$('li', el), 170); }
};
function stagger(els, gap) { if (reduce) return; els.forEach(function (e, i) { e.classList.add('wait'); setTimeout(function () { e.classList.remove('wait'); }, 250 + i * gap); }); }
if ('IntersectionObserver' in window) {
  var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { threshold: 0.12 });
  $$('.rv').forEach(function (e) { io.observe(e); });
  var io2 = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { io2.unobserve(e.target); seqs[e.target.id](e.target); } }); }, { threshold: 0.35 });
  Object.keys(seqs).forEach(function (id) { var e = $('#' + id); if (e) io2.observe(e); });
} else { $$('.rv').forEach(function (e) { e.classList.add('in'); }); $('#plot').classList.add('in'); }
