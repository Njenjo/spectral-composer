// Drawing: WebGL spectrogram layers underneath, splines and grid on a 2D canvas, playhead and cursor on top.
import { S, E, T, on, emit, layer, smap, selStrokes, clamp, revOf, nTiles, pump, audible } from './core.js'; import { now } from './audio.js';
const $ = i => document.getElementById(i), glc = $('gl'), lc = $('lines'), hc = $('hud'), mc = $('mini'), laneC = $('lane'); export const GUT = 58, RUL = 24;
const gl = glc.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true }), g = lc.getContext('2d'), h = hc.getContext('2d'), mg = mc.getContext('2d'), ln = laneC.getContext('2d');
export const V = { w: 0, h: 0, dpr: 1, scale: 'log', cursor: null, brush: null, marquee: null, draft: null, lw: 0, lh: 0 };
/* scales: y-space <-> pitch */
const MEL = f => 1127 * Math.log(1 + f / 700), IM = m => 700 * (Math.exp(m / 1127) - 1);
export const p2s = p => V.scale === 'log' ? p : V.scale === 'mel' ? MEL(E.p2f(p)) : E.p2f(p), s2p = y => V.scale === 'log' ? y : E.f2p(Math.max(20, V.scale === 'mel' ? IM(y) : y));
export const X = t => GUT + (t - S.view.t0) / (S.view.t1 - S.view.t0) * V.w, Y = p => RUL + (S.view.y1 - p2s(p)) / (S.view.y1 - S.view.y0) * V.h;
export const iT = x => S.view.t0 + (x - GUT) / V.w * (S.view.t1 - S.view.t0), iP = y => s2p(S.view.y1 - (y - RUL) / V.h * (S.view.y1 - S.view.y0));
export function setScale(k) { const a = s2p(S.view.y0), b = s2p(S.view.y1); V.scale = k; S.view.y0 = p2s(a); S.view.y1 = p2s(b); dirty(); }
const NM = 'C C♯ D E♭ E F F♯ G A♭ A B♭ B'.split(' '); export const noteName = p => { const r = Math.round(p), c = Math.round((p - r) * 100); return NM[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1) + (c ? (c > 0 ? ' +' : ' −') + Math.abs(c) : ''); };
export const SCALES = { chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], 'harmonic minor': [0, 2, 3, 5, 7, 8, 11], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], 'pentatonic minor': [0, 3, 5, 7, 10], 'pentatonic major': [0, 2, 4, 7, 9], 'whole tone': [0, 2, 4, 6, 8, 10] };
export const inScale = p => SCALES[S.proj.key.scale].includes(((Math.round(p) - S.proj.key.root) % 12 + 12) % 12);
export const toScale = p => { let b = Math.round(p), d = 99; for (let k = Math.floor(p) - 3; k <= p + 3; k++) if (inScale(k) && Math.abs(k - p) < d) { d = Math.abs(k - p); b = k; } return b; };

/* ---------- WebGL ---------- */
const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o)); return o; }, pr = gl.createProgram();
gl.attachShader(pr, sh(gl.VERTEX_SHADER, `#version 300 es
uniform vec2 xr; out vec2 q; void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1); q=c; gl_Position=vec4(mix(xr.x,xr.y,c.x)*2.-1.,c.y*2.-1.,0,1); }`));
gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; in vec2 q; out vec4 o; uniform sampler2D tx; uniform vec2 yr; uniform float floorDb,ceilDb,gam,op,gain; uniform int scale,cmap,mode; uniform vec3 tint;
vec3 magma(float t){ vec3 c0=vec3(-.0021,-.0007,-.0054),c1=vec3(.2516,.6775,2.4940),c2=vec3(8.3537,-3.5777,.3145),c3=vec3(-27.6688,14.2647,-13.6493),c4=vec3(52.1761,-27.9436,12.9442),c5=vec3(-50.7685,29.0466,4.2342),c6=vec3(18.6557,-11.4898,-5.6020); return c0+t*(c1+t*(c2+t*(c3+t*(c4+t*(c5+t*c6))))); }
void main(){ float s=mix(yr.x,yr.y,q.y); float f=scale==0?440.*exp2((s-69.)/12.):scale==1?700.*(exp(s/1127.)-1.):s; float p=69.+12.*log2(max(f,1.)/440.); float v=(p-${E.P0}.)/${E.PMAX - E.P0}.; if(v<0.||v>1.) discard;
 float r=texture(tx,vec2(q.x,v)).r; float n=r<=0.?0.:pow(clamp((r*120.-120.+gain-floorDb)/(ceilDb-floorDb),0.,1.),gam); vec3 c;
 if(cmap==1) c=clamp(magma(n),0.,1.); else if(cmap==2) c=vec3(n*n*.75,pow(n,1.35)*.92,min(1.,n*1.35)); else if(cmap==3) c=vec3(n); else c=mix(tint*n*1.15,vec3(1.),smoothstep(.72,1.,n)*.75);
 o=mode==0?vec4(c*op,1.):vec4(c*op,op*smoothstep(0.,.35,n)); }`)); gl.linkProgram(pr); gl.useProgram(pr); const U = n => gl.getUniformLocation(pr, n), u = Object.fromEntries('xr yr floorDb ceilDb gam op gain scale cmap mode tint'.split(' ').map(n => [n, U(n)])); gl.bindVertexArray(gl.createVertexArray()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
on('freetile', e => e.tex && gl.deleteTexture(e.tex));
const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255);
function drawGL() {
  gl.viewport(0, 0, glc.width, glc.height); gl.clearColor(.035, .037, .05, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); const TD = E.TILE_N / E.SR, v = S.view;
  gl.uniform2f(u.yr, v.y0, v.y1); gl.uniform1i(u.scale, { log: 0, mel: 1, linear: 2 }[V.scale]);
  for (const L of S.proj.layers) {
    if (!L.visible || !L.opacity) continue; const mode = L.blend === 'normal' ? 1 : 0; gl.blendEquation(L.blend === 'max' ? gl.MAX : gl.FUNC_ADD); if (mode) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); else gl.blendFunc(gl.ONE, L.blend === 'add' ? gl.ONE : L.blend === 'max' ? gl.ONE : gl.ONE_MINUS_SRC_COLOR);
    gl.uniform1i(u.mode, mode); gl.uniform1f(u.floorDb, L.floor); gl.uniform1f(u.ceilDb, Math.max(L.floor + 3, L.ceil)); gl.uniform1f(u.gam, L.gamma); gl.uniform1f(u.op, L.opacity); gl.uniform1f(u.gain, L.gain); gl.uniform1i(u.cmap, { tint: 0, magma: 1, ice: 2, grey: 3 }[L.cmap] ?? 0); gl.uniform3fv(u.tint, hex(L.color));
    for (let k = Math.max(0, Math.floor(v.t0 / TD)); k * TD < v.t1; k++) {
      const e = T.get(L.id + ':' + k); if (!e || e.empty || !e.spec) continue;
      if (e.fresh || !e.tex) { if (!e.tex) { e.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, e.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); } gl.bindTexture(gl.TEXTURE_2D, e.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, E.COLS, E.NROWS, 0, gl.RED, gl.UNSIGNED_BYTE, e.spec); gl.generateMipmap(gl.TEXTURE_2D); e.fresh = false; }
      else gl.bindTexture(gl.TEXTURE_2D, e.tex);
      gl.uniform2f(u.xr, (k * TD - v.t0) / (v.t1 - v.t0), ((k + 1) * TD - v.t0) / (v.t1 - v.t0)); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
}
export const levelAt = (L, t, p) => { const x = t * E.SR / E.TILE_N, k = Math.floor(x), e = T.get(L.id + ':' + k); if (!e?.spec) return -120; const r = Math.floor((p - E.P0) * E.ROWS_PER); if (r < 0 || r >= E.NROWS) return -120; return e.spec[r * E.COLS + Math.min(E.COLS - 1, Math.floor((x - k) * E.COLS))] / 255 * 120 - 120; };
// strongest line near a point, across visible layers (or one)
export function ridge(t, p, range, only) { let b = p, m = -200; for (const L of only ? [only] : S.proj.layers.filter(l => l.visible)) for (let q = p - range; q <= p + range; q += 1 / 12) { const v = levelAt(L, t, q) - Math.abs(q - p) / range * 6; if (v > m) { m = v; b = q; } } if (m < -95) return p; const L = only; return L ? b : b; }

/* ---------- splines ---------- */
const evs = new WeakMap(); // evaluators cached per stroke until the layer's sound settings change
export function evaluator(L, s) { let c = evs.get(s); if (!c || c.k !== L._pj) evs.set(s, c = { k: L._pj, w: E.strokeEval(L, s, 0), p: new E.Curve(s.pts, 1, s.curve || 'smooth', s.tension, false), a: new E.Curve(s.pts, 2, s.curve || 'smooth', 0, true), mod: ((L.mods || []).some(m => m.on !== false && m.amount) && L.mess > 0) || (s.mods || []).some(m => m.on !== false && m.amount) }); return c; }
function path(c, s, f, step) { const a = Math.max(s.pts[0][0], S.view.t0 - step), b = Math.min(s.pts[s.pts.length - 1][0], S.view.t1 + step); c.moveTo(X(a), Y(f(a))); for (let t = a + step; t < b; t += step) c.lineTo(X(t), Y(f(t))); c.lineTo(X(b), Y(f(b))); }
export function visible(L) { const v = S.view, lo = s2p(v.y0) - 1, hi = s2p(v.y1) + 1; return L.strokes.filter(s => { if (s.pts[0][0] > v.t1 || s.pts[s.pts.length - 1][0] < v.t0) return false; let a = 999, b = -999; for (const p of s.pts) { if (p[1] < a) a = p[1]; if (p[1] > b) b = p[1]; } return b > lo && a < hi; }); }
function drawLines() {
  const W = lc.width / V.dpr, Hh = lc.height / V.dpr; g.setTransform(V.dpr, 0, 0, V.dpr, 0, 0); g.clearRect(0, 0, W, Hh); g.save(); g.beginPath(); g.rect(GUT, RUL, V.w, V.h); g.clip(); drawGrid();
  const px = (S.view.t1 - S.view.t0) / V.w;
  for (const L of S.proj.layers) {
    if (!L.visible || !L.lines || L.type !== 'synth') continue; const cur = L.id === S.lid, vis = visible(L), dense = vis.length > 500, step = px * (dense ? 7 : 3); g.lineJoin = 'round';
    const bk = Array.from({ length: 5 }, () => new Path2D()), ideal = new Path2D(); let any = false;
    for (const s of vis) { if (S.sel.has(s.id) && cur) continue; let m = -120; for (const p of s.pts) if (p[2] > m) m = p[2]; m += s.gain || 0; const c = evaluator(L, s), b = clamp(Math.floor((m + 85) / 14), 0, 4); if (s.pure && s.breath === 1) { band(L, s, c, step, cur ? .16 : .1); continue; } path(bk[b], s, c.mod ? t => c.w(t).p : t => c.p.at(t), step); if (c.mod && !dense && cur) { path(ideal, s, t => c.p.at(t), step * 2); any = true; } }
    g.strokeStyle = L.color; if (any) { g.globalAlpha = .4 * L.lineOp; g.setLineDash([2, 4]); g.lineWidth = 1; g.stroke(ideal); g.setLineDash([]); }
    bk.forEach((p, i) => { g.globalAlpha = L.lineOp * (cur ? 1 : .55) * (.22 + i * .19) * (dense ? .8 : 1); g.lineWidth = dense ? 1 : 1.2 + i * .25; g.stroke(p); });
  }
  const L = layer(); if (L && L.visible) { const sel = selStrokes(), many = sel.length > 60; for (const s of sel) { if (s.pts[0][0] > S.view.t1 || s.pts[s.pts.length - 1][0] < S.view.t0) continue; const c = evaluator(L, s), step = px * (many ? 6 : 2); if (s.pure && s.breath === 1) band(L, s, c, step, .3); g.globalAlpha = 1; g.strokeStyle = '#fff'; g.lineWidth = many ? 1.3 : 2; let p = new Path2D(); path(p, s, t => c.w(t).p, step); g.stroke(p); if (c.mod) { g.globalAlpha = .75; g.strokeStyle = L.color; g.setLineDash([3, 4]); g.lineWidth = 1.2; p = new Path2D(); path(p, s, t => c.p.at(t), step); g.stroke(p); g.setLineDash([]); }
    if (!many) { g.globalAlpha = 1; let lx = -99; s.pts.forEach((q, i) => { const x = X(q[0]); if (x < GUT - 6 || x > GUT + V.w + 6) return; const on = S.pts.has(s.id + ':' + i); if (!on && x - lx < 3.5) return; lx = x; const r = on ? 5 : 3.6; g.beginPath(); g.arc(x, Y(q[1]), r, 0, 7); g.fillStyle = on ? L.color : '#0b0c10'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.4; g.stroke(); }); } } }
  g.globalAlpha = 1; g.restore(); drawAxes(W, Hh);
}
function band(L, s, c, step, al) { const w = (s.width ?? L.width ?? 60) / 200, a = Math.max(s.pts[0][0], S.view.t0), b = Math.min(s.pts[s.pts.length - 1][0], S.view.t1); g.beginPath(); for (let t = a; t < b; t += step * 2) g.lineTo(X(t), Y(c.w(t).p + w)); g.lineTo(X(b), Y(c.w(b).p + w)); g.lineTo(X(b), Y(c.w(b).p - w)); for (let t = b; t > a; t -= step * 2) g.lineTo(X(t), Y(c.w(t).p - w)); g.closePath(); g.globalAlpha = al * L.lineOp * clamp((Math.max(...s.pts.map(p => p[2])) + 100) / 60, .15, 1); g.fillStyle = L.color; g.fill(); }
const nice = (span, n) => { const r = span / n; for (const k of [.01, .02, .05, .1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) if (k >= r) return k; return 600; };
const tfmt = (t, st) => { const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (st < 1 ? s.toFixed(st < .1 ? 2 : 1).padStart(st < .1 ? 5 : 4, '0') : String(Math.round(s)).padStart(2, '0')); };
function pitchRows() { const lo = Math.ceil(s2p(S.view.y0)), hi = Math.floor(s2p(S.view.y1)), o = []; for (let p = lo; p <= hi; p++) o.push(p); return o; }
function drawGrid() {
  const rows = pitchRows(), H1 = Math.abs(Y(60) - Y(61)); g.lineWidth = 1;
  for (const p of rows) { const c = ((p % 12) + 12) % 12, y = Math.round(Y(p)) + .5; if (H1 > 9 && S.proj.key.scale !== 'chromatic' && !inScale(p)) { g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(GUT, y - H1 / 2, V.w, H1); } if (c === 0 || (H1 > 7 && inScale(p))) { g.strokeStyle = c === 0 ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.055)'; g.beginPath(); g.moveTo(GUT, y); g.lineTo(GUT + V.w, y); g.stroke(); } }
  const G = S.proj.grid; if (S.o.tsnap !== 'off') { const d = 60 / G.bpm / G.div, px = d / (S.view.t1 - S.view.t0) * V.w; if (px > 5) for (let i = Math.ceil((S.view.t0 - G.off) / d); G.off + i * d < S.view.t1; i++) { const x = Math.round(X(G.off + i * d)) + .5; g.strokeStyle = i % (4 * G.div) === 0 ? 'rgba(255,255,255,.22)' : i % G.div === 0 ? 'rgba(255,255,255,.1)' : 'rgba(255,255,255,.045)'; g.beginPath(); g.moveTo(x, RUL); g.lineTo(x, RUL + V.h); g.stroke(); } }
  const xe = X(S.proj.dur); if (xe < GUT + V.w) { g.fillStyle = 'rgba(30,32,42,.6)'; g.fillRect(xe, RUL, GUT + V.w - xe, V.h); }
}
function drawAxes(W, Hh) {
  g.fillStyle = '#16171d'; g.fillRect(0, 0, W, RUL); g.fillRect(0, 0, GUT, Hh); g.font = '11px "Segoe UI Variable Text","Segoe UI",sans-serif'; g.textBaseline = 'middle';
  const st = nice(S.view.t1 - S.view.t0, V.w / 90); g.fillStyle = '#9a9daa'; for (let t = Math.ceil(S.view.t0 / st) * st; t <= S.view.t1; t += st) { const x = X(t); if (x < GUT) continue; g.fillRect(Math.round(x), RUL - 6, 1, 6); g.fillText(tfmt(t, st), x + 4, RUL / 2 - 1); }
  if (S.loop) { g.fillStyle = 'rgba(255,122,89,.75)'; const a = Math.max(GUT, X(S.loop[0])), b = Math.min(GUT + V.w, X(S.loop[1])); if (b > a) g.fillRect(a, RUL - 4, b - a, 4); }
  if (V.scale === 'log') { const H1 = Math.abs(Y(60) - Y(61)); let last = 1e9; for (const p of pitchRows()) { const c = ((p % 12) + 12) % 12, y = Y(p), blk = [1, 3, 6, 8, 10].includes(c); if (H1 > 4) { g.fillStyle = blk ? '#23252e' : '#d9dae0'; g.fillRect(GUT - 14, y - H1 / 2 + .5, 14, Math.max(1, H1 - 1)); } if ((c === 0 || (H1 > 13 && inScale(p))) && last - y > 12 && y > RUL + 6) { g.fillStyle = c === 0 ? '#e8e9ee' : '#8b8e9b'; g.fillText(NM[c] + (Math.floor(p / 12) - 1), 8, y); last = y; } } }
  else { let last = 1e9; for (const f of [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000, 15000, 18000]) { const y = Y(E.f2p(f)); if (y < RUL + 6 || y > RUL + V.h || last - y < 14) continue; last = y; g.fillStyle = '#9a9daa'; g.fillText(f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz', 6, y); g.fillRect(GUT - 5, y, 5, 1); } }
}
function drawHud() {
  h.setTransform(V.dpr, 0, 0, V.dpr, 0, 0); h.clearRect(0, 0, hc.width, hc.height); const t = S.playing ? now() : S.pos, x = X(t);
  if (x >= GUT && x <= GUT + V.w) { h.fillStyle = '#fff'; h.fillRect(Math.round(x), RUL - 8, 1, V.h + 8); h.beginPath(); h.moveTo(x - 5, RUL - 10); h.lineTo(x + 6, RUL - 10); h.lineTo(x + .5, RUL - 2); h.fill(); }
  h.save(); h.beginPath(); h.rect(GUT, RUL, V.w, V.h); h.clip(); const L = layer(), col = L?.color || '#fff';
  if (V.draft?.length) { h.strokeStyle = col; h.lineWidth = 2; h.beginPath(); V.draft.forEach((p, i) => i ? h.lineTo(X(p[0]), Y(p[1])) : h.moveTo(X(p[0]), Y(p[1]))); h.stroke(); if (V.dots) for (const p of V.draft) { h.beginPath(); h.arc(X(p[0]), Y(p[1]), 3.5, 0, 7); h.fillStyle = '#0b0c10'; h.fill(); h.stroke(); } }
  if (V.marquee) { const [a, b, c, d] = V.marquee; h.fillStyle = 'rgba(255,255,255,.08)'; h.strokeStyle = V.mcol || 'rgba(255,255,255,.7)'; h.lineWidth = 1; h.fillRect(a, b, c - a, d - b); h.strokeRect(a + .5, b + .5, c - a, d - b); }
  if (V.brush && V.cursor) { h.strokeStyle = 'rgba(255,255,255,.8)'; h.lineWidth = 1.2; h.beginPath(); h.arc(V.cursor[0], V.cursor[1], V.brush, 0, 7); h.stroke(); }
  if (V.cursor && !V.brush) { h.strokeStyle = 'rgba(255,255,255,.18)'; h.beginPath(); h.moveTo(GUT, V.cursor[1] + .5); h.lineTo(GUT + V.w, V.cursor[1] + .5); h.stroke(); if (V.snapY != null) { h.fillStyle = col; h.beginPath(); h.arc(V.cursor[0], V.snapY, 3.5, 0, 7); h.fill(); } }
  h.restore();
}
/* overview strip */
const MR = 38; let mini = null, mdur = 0;
on('tile', e => { if (!mini || !e.spec && !e.empty) return; const Li = S.proj.layers.findIndex(l => l.id === e.id); if (Li < 0) return; mini.need = true; });
function drawMini() {
  const W = mc.width, Hh = mc.height, n = nTiles(); if (!mini || mdur !== n) { mini = { need: true }; mdur = n; } const now_ = performance.now();
  if (mini.need && (!mini.t || now_ - mini.t > 400)) { mini.need = false; mini.t = now_; const im = new ImageData(n * 6, MR), D = im.data; for (const L of S.proj.layers) { if (!L.visible) continue; const c = hex(L.color); for (let k = 0; k < n; k++) { const e = T.get(L.id + ':' + k); if (!e?.spec) continue; e.mini ??= {}; if (e.mini.s !== e.spec) { const a = new Float32Array(6 * MR); for (let i = 0; i < 6; i++) for (let j = 0; j < MR; j++) { let m = 0; for (let y = 0; y < 18; y += 3) for (let x = 0; x < 28; x += 7) m = Math.max(m, e.spec[(j * 18 + y) * E.COLS + i * 28 + x]); a[j * 6 + i] = m; } e.mini = { s: e.spec, a }; } for (let i = 0; i < 6; i++) for (let j = 0; j < MR; j++) { const v = clamp((e.mini.a[j * 6 + i] / 255 * 120 - 120 + L.gain - L.floor) / (L.ceil - L.floor), 0, 1) ** L.gamma * L.opacity, o = ((MR - 1 - j) * n * 6 + k * 6 + i) * 4; for (let z = 0; z < 3; z++) D[o + z] = Math.min(255, D[o + z] + v * c[z] * 255); D[o + 3] = 255; } } } const b = document.createElement('canvas'); b.width = n * 6; b.height = MR; b.getContext('2d').putImageData(im, 0, 0); mini.c = b; }
  mg.fillStyle = '#0a0b0f'; mg.fillRect(0, 0, W, Hh); const full = n * E.TILE_N / E.SR / S.proj.dur; if (mini.c) mg.drawImage(mini.c, 0, 0, W * full, Hh); const x0 = S.view.t0 / S.proj.dur * W, x1 = S.view.t1 / S.proj.dur * W; mg.fillStyle = 'rgba(10,11,15,.55)'; mg.fillRect(0, 0, x0, Hh); mg.fillRect(x1, 0, W - x1, Hh); mg.strokeStyle = '#fff'; mg.lineWidth = V.dpr; mg.strokeRect(x0 + .5, .5, Math.max(4, x1 - x0) - 1, Hh - 1); const t = S.playing ? now() : S.pos; mg.fillStyle = '#ff7a59'; mg.fillRect(t / S.proj.dur * W, 0, 1.5 * V.dpr, Hh);
}
/* loudness / distortion lane */
export const LANE = { 2: { lo: -100, hi: 0, name: 'Loudness', u: ' dB', g: [-80, -60, -40, -20] }, 3: { lo: 0, hi: 2, name: 'Distortion', u: '×', g: [.5, 1, 1.5] } };
export const laneY = v => { const a = LANE[S.o.lane]; return 6 + (a.hi - v) / (a.hi - a.lo) * (V.lh - 12); }, laneV = y => { const a = LANE[S.o.lane]; return clamp(a.hi - (y - 6) / (V.lh - 12) * (a.hi - a.lo), a.lo, a.hi); };
function drawLane() {
  if (laneC.offsetParent === null) return; const A = LANE[S.o.lane], k = S.o.lane, L = layer(), sel = selStrokes(); ln.setTransform(V.dpr, 0, 0, V.dpr, 0, 0); ln.fillStyle = '#101117'; ln.fillRect(0, 0, GUT + V.w, V.lh); ln.font = '11px "Segoe UI",sans-serif'; ln.textBaseline = 'middle';
  for (const v of A.g) { ln.fillStyle = 'rgba(255,255,255,.07)'; ln.fillRect(GUT, laneY(v), V.w, 1); ln.fillStyle = '#8b8e9b'; ln.fillText(v + A.u.trim().replace('dB', ''), 10, laneY(v)); }
  if (!sel.length || !L) { ln.fillStyle = '#8b8e9b'; ln.fillText('Select a line to shape its ' + A.name.toLowerCase() + ' here', GUT + 14, V.lh / 2); return; }
  ln.save(); ln.beginPath(); ln.rect(GUT, 0, V.w, V.lh); ln.clip(); const px = (S.view.t1 - S.view.t0) / V.w * 3;
  for (const s of sel.slice(0, 60)) { const c = new E.Curve(s.pts, k, s.curve || 'smooth', 0, true), a = Math.max(s.pts[0][0], S.view.t0), b = Math.min(s.pts[s.pts.length - 1][0], S.view.t1); if (b < a) continue; if (k === 2 && evaluator(L, s).mod) { const w = evaluator(L, s).w; ln.strokeStyle = 'rgba(255,255,255,.4)'; ln.lineWidth = 1; ln.beginPath(); for (let t = a; t <= b; t += px) ln.lineTo(X(t), laneY(clamp(w(t).a, A.lo, A.hi))); ln.stroke(); } ln.strokeStyle = L.color; ln.lineWidth = 1.8; ln.beginPath(); for (let t = a; t <= b; t += px) ln.lineTo(X(t), laneY(clamp(c.at(t), A.lo, A.hi))); ln.stroke(); let lx = -99; s.pts.forEach((q, i) => { const x = X(q[0]); if (x < GUT - 5 || x > GUT + V.w + 5 || x - lx < 3.5) return; lx = x; ln.beginPath(); ln.arc(x, laneY(clamp(q[k] ?? 1, A.lo, A.hi)), S.pts.has(s.id + ':' + i) ? 5 : 3.4, 0, 7); ln.fillStyle = S.pts.has(s.id + ':' + i) ? L.color : '#0b0c10'; ln.fill(); ln.strokeStyle = '#fff'; ln.lineWidth = 1.2; ln.stroke(); }); }
  ln.restore();
}
/* ---------- loop ---------- */
let need = true, hud = true; export const dirty = () => { need = true; }, hudDirty = () => { hud = true; };
on('dirty', dirty); on('tile', dirty); on('project', dirty); on('sel', dirty); on('transport', () => { need = hud = true; });
export function resize() { const r = $('stage').getBoundingClientRect(), d = V.dpr = Math.min(2, devicePixelRatio || 1); V.w = Math.max(50, r.width - GUT); V.h = Math.max(50, r.height - RUL); for (const c of [lc, hc]) { c.width = r.width * d; c.height = r.height * d; } glc.width = V.w * d; glc.height = V.h * d; const m = mc.getBoundingClientRect(); mc.width = m.width * d; mc.height = m.height * d; const q = laneC.getBoundingClientRect(); V.lh = q.height; laneC.width = q.width * d; laneC.height = q.height * d; need = hud = true; }
new ResizeObserver(resize).observe($('stage')); new ResizeObserver(resize).observe(laneC);
export function setView(v) { const D = S.proj.dur, w = clamp(v.t1 - v.t0, .15, D * 1.05), t0 = clamp(v.t0, 0, Math.max(0, D * 1.05 - w)); const a = p2s(E.P0), b = p2s(E.PMAX), hh = clamp(v.y1 - v.y0, (b - a) / 60, b - a), y0 = clamp(v.y0, a, b - hh); S.view = { t0, t1: t0 + w, y0, y1: y0 + hh }; pump(); dirty(); }
on('fit', () => { S.view.t0 = 0; setView({ t0: 0, t1: S.proj.dur, y0: p2s(26), y1: p2s(112) }); });
function frame() {
  requestAnimationFrame(frame); if (!S.proj) return; if (S.playing) { hud = true; if (S.o.follow !== false && !V.drag) { const t = now(), w = S.view.t1 - S.view.t0; if (t > S.view.t1 || t < S.view.t0) setView({ ...S.view, t0: t, t1: t + w }); } emit('tick'); }
  if (need) { need = false; hud = true; drawGL(); drawLines(); drawLane(); } if (hud) { hud = false; drawHud(); drawMini(); } else if (mini?.need) drawMini();
}
requestAnimationFrame(frame); setTimeout(resize); export const snapshot = () => { drawGL(); const c = document.createElement('canvas'); c.width = lc.width; c.height = lc.height; const x = c.getContext('2d'); x.drawImage(glc, GUT * V.dpr, RUL * V.dpr); x.drawImage(lc, 0, 0); return new Promise(f => c.toBlob(f, 'image/png')); };
