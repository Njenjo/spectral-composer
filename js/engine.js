// Sound engine: turns splines + noise modifiers into partials, partials into audio, audio into log-pitch spectrograms,
// and audio back into splines. Pure functions, used by the workers (and by tests/).
export const SR = 44100, CTL = 256, HOP = 512, TILE_N = 88064, COLS = 172;
export const P0 = 21, PMAX = 135, ROWS_PER = 6, NROWS = (PMAX - P0) * ROWS_PER, MARGIN = 16384;
export const DBMIN = -120;
export const p2f = p => 440 * 2 ** ((p - 69) / 12), f2p = f => 69 + 12 * Math.log2(f / 440);
export const db2a = d => 10 ** (d / 20);

/* ---------- deterministic noise ---------- */
export function h32(a, b) {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return h >>> 0;
}
const rnd = (a, b) => h32(a, b) / 4294967296, bi = (a, b) => rnd(a, b) * 2 - 1;
const gauss = (a, b) => Math.sqrt(-2 * Math.log(rnd(a, b) + 1e-12)) * Math.cos(6.283185307 * rnd(b, a ^ 77));
function vn(x, s, lin) {
  const i = Math.floor(x), f = x - i, u = lin ? f : f * f * f * (f * (f * 6 - 15) + 10), a = bi(i, s);
  return a + (bi(i + 1, s) - a) * u;
}
// One noise shape, roughly within -1..1. x is time in cycles (t*rate).
function shape(type, t, rate, rough, seed, tRel) {
  const x = t * rate;
  switch (type) {
    case 'vibrato': return Math.sin(6.283185307 * (x + rnd(seed, 3) + rough * .6 * vn(t * Math.min(rate, 2) * .7, seed ^ 5)));
    case 'steps': return bi(Math.floor(x), seed) * (1 - rough * .5) + rough * .5 * vn(x * 4, seed ^ 9, true);
    case 'drift': return (vn(x, seed) + 1.6 * vn(x / 3.1, seed ^ 1) + 2 * vn(x / 9.7, seed ^ 2) + rough * .5 * vn(x * 4, seed ^ 3)) / 3;
    case 'bursts': {
      const i = Math.floor(x), f = x - i; if (rnd(i, seed) > .25 + rough * .45) return 0;
      return -Math.sqrt(Math.sin(Math.PI * f)) * (.5 + .5 * rnd(i, seed ^ 4));
    }
    case 'scoop': return -Math.exp(-tRel * rate * 2.5) * (.55 + .45 * rnd(seed, 11)) * (rough > 0 && rnd(seed, 12) < rough * .5 ? -1 : 1);
    default: { // smooth, jitter
      const lin = type === 'jitter'; let v = 0, g = 1, n = 0, xx = x;
      for (let o = 0; o < 4; o++) { v += g * vn(xx, seed + o * 101, lin); n += g; g *= rough; xx *= 2.03; if (g < .02) break; }
      return v / Math.sqrt(n) * 1.25;
    }
  }
}
export const strHash = s => { let h = 7; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); return h | 0; };
// together=1: every voice of every note moves as one; 0: each voice on its own
function modAt(m, t, tRel, sid, voice) {
  const c = m.together ?? .5, r = m.rough ?? .3; let v = 0;
  if (m.type === 'scoop') v = shape('scoop', t, m.rate, r, h32(m.seed, c > .95 ? 1 : h32(sid, c > .4 ? 0 : voice)), tRel);
  else {
    if (c > 0) v += c * shape(m.type, t, m.rate, r, h32(m.seed, 1), tRel);
    if (c < 1) v += Math.sqrt(1 - c * c) * shape(m.type, t, m.rate, r, h32(m.seed, h32(sid, voice + 1)), tRel);
  }
  if (m.delay > 0) v *= Math.min(1, Math.max(0, tRel / m.delay)) ** 1.5;
  return v;
}

/* ---------- curves ---------- */
export class Curve {
  constructor(pts, k, mode, tension, mono) {
    const n = pts.length; this.n = n; this.mode = mode; this.T = new Float64Array(n); this.V = new Float64Array(n); this.i = 0;
    for (let i = 0; i < n; i++) { this.T[i] = pts[i][0]; this.V[i] = pts[i][k] ?? (k === 3 ? 1 : 0); }
    if (mode === 'smooth' || mode === 'round') { // smooth never overshoots its points; round does, for loose curves
      if (mode === 'smooth') mono = true;
      const M = this.M = new Float64Array(n), T = this.T, V = this.V, d = i => (V[i + 1] - V[i]) / Math.max(1e-6, T[i + 1] - T[i]);
      for (let i = 0; i < n; i++) {
        if (n < 2) break;
        if (i === 0) M[i] = d(0); else if (i === n - 1) M[i] = d(n - 2);
        else {
          const a = d(i - 1), b = d(i), h0 = T[i] - T[i - 1], h1 = T[i + 1] - T[i];
          if (mono) M[i] = a * b <= 0 ? 0 : 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
          else M[i] = (a * h1 + b * h0) / Math.max(1e-9, h0 + h1);
        }
        M[i] *= 1 - (tension || 0);
      }
    }
  }
  at(t) {
    const { T, V, n } = this; if (t <= T[0]) return V[0]; if (t >= T[n - 1]) return V[n - 1];
    let i = this.i; while (i > 0 && T[i] > t) i--; while (i < n - 2 && T[i + 1] <= t) i++; this.i = i;
    if (this.mode === 'step') return V[i];
    const h = T[i + 1] - T[i], u = h > 0 ? (t - T[i]) / h : 0;
    if (this.mode === 'linear') return V[i] + (V[i + 1] - V[i]) * u;
    const u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * V[i] + (u3 - 2 * u2 + u) * h * this.M[i] + (3 * u2 - 2 * u3) * V[i + 1] + (u3 - u2) * h * this.M[i + 1];
  }
}
export const strokeEnd = (L, s) => s.pts[s.pts.length - 1][0] + (s.rel ?? L.rel ?? .05);
const activeMods = (L, s) => [...(L.mods || []), ...(s.mods || [])].filter(m => m.on !== false && m.amount);

// A stroke's parameters over time for one voice. Used for sound and for the line drawn on screen.
export function strokeEval(L, s, voice = 0) {
  const mode = s.curve || 'smooth', P = new Curve(s.pts, 1, mode, s.tension, false), A = new Curve(s.pts, 2, mode, 0, true), N = new Curve(s.pts, 3, mode, 0, true);
  const mods = activeMods(L, s), sid = strHash(s.id), t0 = s.pts[0][0], mess = L.mess ?? 1, tm = mods.filter(m => m.target === 'time'), om = mods.filter(m => m.target !== 'time');
  const gain = s.gain || 0, baseBreath = s.breath ?? L.breath ?? 0, o = { p: 0, a: 0, bright: 0, breath: 0, pan: 0 };
  return t => {
    const tr = t - t0; let te = t, n = 1;
    if (mods.length) n = N.at(t) * mess;
    for (const m of tm) te += n * m.amount * .001 * modAt(m, t, tr, sid, voice);
    o.p = P.at(te); o.a = A.at(te) + gain; o.bright = 0; o.breath = baseBreath; o.pan = 0;
    if (om.length && n) {
      const a0 = o.a;
      for (const m of om) {
        let v = n * m.amount * modAt(m, t, tr, sid, voice);
        if (m.follow) v *= Math.min(3, 10 ** (m.follow * (a0 + 30) / 20));
        if (m.target === 'pitch') o.p += v / 100; else if (m.target === 'loud') o.a += v; else if (m.target === 'bright') o.bright += v;
        else if (m.target === 'breath') o.breath += Math.abs(v) / 100; else if (m.target === 'pan') o.pan += v / 100;
      }
    }
    o.breath = Math.min(1, Math.max(0, o.breath)); return o;
  };
}
/* ---------- footprints: instruments measured from recordings ---------- */
export const NBN = 27, nbC = b => 28 + 4 * b; // noise bands, a third of an octave each
const FPS = new Map(), b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const hasFootprint = n => FPS.has(n);
export function setFootprint(name, J) {
  if (J.singers) { FPS.set(name, singers(J)); return; }
  FPS.set(name, prepare(J));
}
function prepare(J) {
  const T = Float64Array.from(J.t), A = J.a.map(a => {
    const F = a.F, dec = q => { const u = b64(q), o = new Float32Array(u.length); for (let i = 0; i < u.length; i++) o[i] = u[i] === 255 ? -127 : 12 - u[i] / 1.83; return o; }, H = dec(a.H), N = dec(a.N), C = Float32Array.from(new Int8Array(b64(a.C).buffer)), K = a.K, end = T[F - 1];
    let f0 = 0; while (f0 < F - 2 && T[f0] < (J.kind === 'sus' ? .35 : 0)) f0++; let f1 = F - 1; if (J.kind !== 'sus') while (f1 > 3 && T[f1] > .4) f1--;
    const mean = (D, n) => { const m = new Float32Array(n); for (let k = 0; k < n; k++) { let p = 0; for (let i = f0; i <= f1; i++) p += 10 ** (D[k * F + i] / 10); m[k] = 10 * Math.log10(p / (f1 - f0 + 1) + 1e-13); } return m; };
    let c = 0; for (let i = f0; i < F; i++) c += C[i]; c /= F - f0; for (let i = 0; i < F; i++) C[i] -= c;
    if (J.blend) for (const [D, n] of [[H, K], [N, NBN]]) for (let k = 0; k < n; k++) { const q = D.slice(k * F, k * F + F); for (let i = f0; i < F; i++) { let p = 0, w = 0; for (let j = Math.max(f0, i - 5); j <= Math.min(F - 1, i + 5); j++) { p += 10 ** (q[j] / 10); w++; } D[k * F + i] = 10 * Math.log10(p / w + 1e-13); } } // sections get their beating from the players
    const sl = (D, n) => { const o = new Float32Array(n), a0 = Math.floor(F * .6), dt = end - T[a0]; for (let k = 0; k < n; k++) o[k] = Math.min(-1.5, Math.max(-60, (D[k * F + F - 1] - D[k * F + a0]) / Math.max(.05, dt))); return o; };
    return { p: a.p, l: a.l, F, K, H, N, C, r: a.r, end, loop: Math.max(Math.min(.8, end * .5), end * .35), M: mean(H, K), MN: mean(N, NBN), sH: J.kind === 'sus' ? null : sl(H, K), sN: J.kind === 'sus' ? null : sl(N, NBN) };
  }).sort((x, y) => x.p - y.p);
  return { kind: J.kind, near: J.kind[0] === 'b', T, L: [A.filter(a => a.l === 0), A.filter(a => a.l === 1)].map((x, i, q) => x.length ? x : q[1 - i]) };
}
// A choir: every singer has long notes (how the voice moves) and vowel colours by pitch, soft and loud.
function singers(J) {
  const lev = s => Float32Array.from(b64(s), u => u === 255 ? -127 : 12 - u / 1.83), all = J.singers.map(s => {
    const f = prepare({ kind: J.kind, t: J.t, a: s.a }), c = s.c.map(c => ({ p: c.p, l: c.l, M: lev(c.M), MN: lev(c.N) })), P = c.map(x => x.p), K = Math.max(...c.map(x => x.M.length));
    // overtones a high long note lacks but a low note needs move like its highest measured one
    const homes = f.L[0].map(h => { if (h.K >= K) return h; const H = new Float32Array(K * h.F), M = new Float32Array(K); H.set(h.H); M.set(h.M); for (let k = h.K; k < K; k++) { H.set(h.H.subarray((h.K - 1) * h.F, h.K * h.F), k * h.F); M[k] = h.M[h.K - 1]; } return { ...h, K, H, M }; });
    return { kind: J.kind, T: f.T, near: false, reach: 50, homes, lo: Math.min(...P), hi: Math.max(...P), L: [c.filter(x => !x.l), c.filter(x => x.l)].map((x, i, q) => x.length ? x : q[1 - i]) };
  });
  return { kind: J.kind, T: all[0].T, singers: all };
}
// Who sings voice v of a line at pitch p: a different person each time (at least six to choose from), then the same people again with another take.
function cast(fp, sid, v, p) {
  const far = s => Math.max(0, s.lo - p, p - s.hi), near = fp.singers.map(far).sort((a, b) => a - b)[Math.min(5, fp.singers.length - 1)], who = fp.singers.map((s, i) => [h32(sid, 300 + i), s]).filter(x => far(x[1]) <= Math.max(1.5, near)).sort((a, b) => a[0] - b[0]);
  const s = who[v % who.length][1], h = [...s.homes].sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p)); return [s, h[Math.floor(v / who.length) % h.length]];
}
const nearest = (A, p) => { let b = A[0]; for (const a of A) if (Math.abs(a.p - p) < Math.abs(b.p - p)) b = a; return b; };
const loudW = a => Math.min(1, Math.max(0, (a + 42) / 24)); // -42 dB plays like the soft recordings, -18 dB like the loud ones
// Average spectrum the instrument would have at this pitch and loudness, minus the one of the note being used.
function profile(fp, home, p, a, out, key, n) {
  out.fill(0); if (fp.near) return; const w = loudW(a);
  for (let l = 0; l < 2; l++) { const g = l ? w : 1 - w; if (!g) continue; const A = fp.L[l]; let i = 0; while (i < A.length - 2 && A[i + 1].p < p) i++; const x = A[i], y = A[Math.min(A.length - 1, i + 1)], u = y === x ? 0 : Math.min(1, Math.max(0, (p - x.p) / (y.p - x.p))); for (let k = 0; k < n; k++) out[k] += g * ((x[key][k] ?? -88) * (1 - u) + (y[key][k] ?? -88) * u); }
  const h = home[key]; for (let k = 0; k < n; k++) out[k] = Math.min(fp.reach || 18, Math.max(-(fp.reach || 36), out[k] - h[k]));
}
// Position in the recording after t seconds: sustained notes swing back and forth in their steady part, struck ones fade on.
function fpPos(T, h, t, sus) { let x = 0; if (t > h.end) { if (sus) { const d = h.end - h.loop, q = (t - h.end) % (2 * d); t = q < d ? h.end - q : h.loop + q - d; } else { x = t - h.end; t = h.end; } } t = Math.max(0, t); let a = 0, b = h.F - 1; while (b - a > 1) { const m = (a + b) >> 1; T[m] <= t ? a = m : b = m; } return [a + Math.min(1, (t - T[a]) / (T[b] - T[a] || 1)), x]; }

export function harmonics(L, s) {
  if (s.pure) return [{ k: 1, mul: 1, db: 0, l2: 0 }];
  const h = L.harm || {}, n = Math.max(1, Math.min(96, h.count | 0 || 1)), out = [];
  for (let k = 1; k <= n; k++) {
    const l2 = Math.log2(k); let d = (h.tilt ?? -9) * l2 + (h.bars?.[k - 1] ?? 0), odd = h.odd || 0;
    if (k > 1 && odd > 0 && k % 2 === 0) d -= odd * 40; if (odd < 0 && k > 1 && k % 2) d += odd * 40;
    if (d > -90) out.push({ k, mul: k * Math.sqrt(1 + (h.inharm || 0) * 1e-3 * (k * k - 1)), db: d, l2 });
  }
  return out;
}

/* ---------- noise shaped by bands: random-phase frames, overlapped ---------- */
const NFFT = 1024, NHOP = 512, nre = new Float64Array(NFFT), nim = new Float64Array(NFFT); let nW = null, nBin = null;
function shapedNoise(P, M, m0, s0, l, r, seed) {
  if (!nW) { nW = Float64Array.from({ length: NFFT }, (_, i) => Math.sin(Math.PI * (i + .5) / NFFT)); nBin = []; for (let k = 1; k < NFFT / 2; k++) { const f = k * SR / NFFT, b = Math.max(0, Math.min(NBN - 1.001, (f2p(f) - 28) / 4)); nBin.push([b | 0, b - (b | 0), SR / NFFT / (f * (2 ** (1 / 6) - 2 ** (-1 / 6)))]); } }
  for (let m = 0; m < M; m++) for (let c = 0; c < 2; c++) {
    const p = P[c], o = m * NBN; let s = 0; for (let b = 0; b < NBN; b++) s += p[o + b]; if (s < 1e-12) continue; nre.fill(0); nim.fill(0);
    let w = h32(seed + c, m0 + m) | 1;
    for (let k = 1; k < NFFT / 2; k++) { const q = nBin[k - 1], x = p[o + q[0]], y = p[o + q[0] + 1]; w ^= w << 13; w ^= w >>> 17; w ^= w << 5; const u = (w >>> 0) / 4294967296; w ^= w << 13; w ^= w >>> 17; w ^= w << 5; const g = Math.sqrt((x + (y - x) * q[1]) * Math.min(1, q[2]) * -Math.log(u + 1e-9)), a = (w >>> 0) * 1.4629180792671596e-9; nre[k] = g * Math.cos(a); nim[k] = g * Math.sin(a); }
    fft(nre, nim); const out = c ? r : l, st = (m0 + m) * NHOP - s0; for (let i = Math.max(0, -st); i < NFFT && st + i < out.length; i++) out[st + i] += nre[i] * nW[i];
  }
}

/* ---------- splines -> partials + noise ---------- */
let cap = 1 << 16, SEG = new Float32Array(cap * 8), FRM = new Uint32Array(cap);
let sP = new Float64Array(0), sA, sB, sN, sPan, sPh, sU, sX, sL;
function scratch(n) { if (sP.length < n) { n = n * 1.5 | 0; sP = new Float64Array(n); sA = new Float64Array(n); sB = new Float64Array(n); sN = new Float64Array(n); sPan = new Float64Array(n); sU = new Float64Array(n); sX = new Float64Array(n); sL = new Float64Array(n); sPh = new Float64Array(n); } }
// s0,s1: sample range, multiples of CTL. Partials are grouped by control frame, 8 floats each:
// phase(cycles) f0 f1(cycles/sample) a0 a1 gainL gainR phaseR(cycles)
export function buildPartials(L, strokes, s0, s1) {
  const c0 = s0 / CTL, F = (s1 - s0) / CTL, dt = CTL / SR; let n = 0, nl = null, nr = null;
  const V = Math.max(1, L.voices | 0 || 1), vg = 1 / Math.sqrt(V), FP = L.fp && FPS.get(L.fp), life = L.life ?? 1, NM0 = Math.floor(s0 / NHOP) - 1, NMF = FP ? Math.ceil((s1 - s0) / NHOP) + 3 : 0, NP = FP && [new Float32Array(NMF * NBN), new Float32Array(NMF * NBN)]; let anyFP = false;
  for (const s of strokes) {
    if (s.mute || s.pts.length < 2) continue;
    const ts = s.pts[0][0], tl = s.pts[s.pts.length - 1][0], atk = Math.max(.004, s.atk ?? L.atk ?? .02), rel = Math.max(.004, s.rel ?? L.rel ?? .05);
    const cs = Math.floor(ts / dt), ce = Math.min(Math.ceil((tl + rel) / dt), c0 + F); if (ce <= c0 || cs >= c0 + F) continue;
    let fp = s.pure ? null : FP, home = null, H = null, BL = 0, AJ = null; const choir = fp && fp.singers ? fp : null, line = home => { const u = new Map(harmonics(L, s).map(h => [h.k, h])); H = []; for (let k = 1; k <= home.K; k++) { const h = u.get(k); if (h) H.push({ k, mul: home.r ? home.r[k - 1] : k, db: h.db, l2: h.l2 }); } };
    if (fp && !choir) { let a = -200, p = s.pts[0][1]; for (const q of s.pts) a = Math.max(a, q[2]); a += s.gain || 0; home = nearest(fp.L[loudW(a) >= .5 ? 1 : 0], p); line(home); }
    const sid = strHash(s.id), len = ce - cs + 1, ext = len + 8, mid = choir ? s.pts.reduce((x, q) => x + q[1], 0) / s.pts.length : 0; scratch(ext + 1); // ext: the colour is set every 8 frames, so look that far past the end
    for (let v = 0; v < (s.pure ? 1 : V); v++) {
      const ev = strokeEval(L, s, v), vs = h32(sid, v), voices = s.pure ? 1 : V, det = voices > 1 ? gauss(vs, 21) * (L.detune || 0) / 100 * .6 : 0;
      const vpan = voices > 1 ? (L.spread || 0) * (2 * (v + .5) / voices - 1) * (h32(sid, 5) & 1 ? 1 : -1) : 0;
      // People do not start, stop or balance alike: spreads as measured in a 16-voice choir, scaled by "Natural movement".
      let t0 = ts, t1 = tl, own = 1;
      if (choir) { [fp, home] = cast(choir, sid, v, mid); line(home); const z = Math.min(2, life), d = .2 * (tl - ts); t0 += Math.min(.13 * z * rnd(vs, 61), d); t1 -= Math.min(.13 * z * rnd(vs, 62), d); own = db2a(1.8 * Math.min(1, z) * Math.max(-2, Math.min(2, gauss(vs, 63)))); }
      const HH = H || harmonics(L, s);
      if (fp && (!v || choir)) for (let i = 0; i < ext; i++) { const q = fpPos(fp.T, home, (cs + i) * dt - t0, fp.kind.endsWith('sus')); sU[i] = q[0]; sX[i] = q[1]; }
      let ph = rnd(vs, 31), fPrev = 0, anyN = false, anyB = false; const from = Math.max(0, c0 - cs);
      for (let i = 0; i < ext; i++) {
        const t = (cs + i) * dt, o = ev(t); if (fp) { const j = Math.min(home.F - 2, sU[i] | 0), g = sU[i] - j; o.p += life * (home.C[j] * (1 - g) + home.C[j + 1] * g) / 100; sL[i] = o.a; } const f = p2f(o.p + det) / SR; if (i) ph += (f + fPrev) * .5 * CTL; fPrev = f; ph -= Math.floor(ph);
        sPh[i] = ph; sP[i] = f; if (i > 0) { /* unwrapped increment is implied by f */ }
        let e = 0; if (t > t0) { e = Math.min(1, (t - t0) / atk); e = Math.sin(e * 1.5707963) ** 2 * own; if (t > t1) { const r = Math.max(0, 1 - (t - t1) / rel); e *= r * r * (3 - 2 * r); } }
        sA[i] = o.a > -110 ? db2a(o.a) * e : 0; sN[i] = o.breath; if (o.breath > 0) anyN = true;
        const b = o.bright + (L.dyn || 0) * (o.a + 30) / 10; sB[i] = b; if (b) anyB = true; sPan[i] = o.pan;
      }
      const basePan = (s.pan || 0) + vpan;
      if (fp) { // how the body colours this pitch and loudness, refreshed every few frames along the line (rounded, so every tile agrees)
        const n8 = (len >> 3) + 2, tmp = new Float32Array(Math.max(home.K, NBN)); BL = home.K; AJ = new Float32Array(n8 * BL); let lk = null; const from8 = from >> 3;
        for (let q = from8; q < n8; q++) { const i = Math.min(ext - 1, q * 8), p = Math.round(f2p(sP[i] * SR) * 40) / 40, a = Math.round(sL[i] * 4) / 4, key = p * 1e4 + a; if (key !== lk) { profile(fp, home, p, a, tmp, 'M', BL); lk = key; } AJ.set(tmp.subarray(0, BL), q * BL); }
        if (!v || choir) { // recorded noise, collected per band and turned into sound once per frame below
          anyFP = true; const ng = (L.fpn || 0); let nk = null;
          for (let m = 0; m < NMF; m++) { const i = Math.round(((NM0 + m + 1) * NHOP) / CTL) - cs; if (i < 0 || i >= len || !sA[i]) continue; const p = Math.round(f2p(sP[i] * SR) * 10) / 10, a = Math.round(sL[i] * 2) / 2, key = p * 1e4 + a; if (key !== nk) { profile(fp, home, p, a, tmp, 'MN', NBN); nk = key; } const j = Math.min(home.F - 2, sU[i] | 0), g = sU[i] - j, th = (Math.max(-1, Math.min(1, basePan + sPan[i])) + 1) * .7853981634, gl = 2 * Math.cos(th) ** 2, gr = 2 * Math.sin(th) ** 2, e2 = sA[i] * sA[i] * (choir ? vg * vg : 1); for (let b = 0; b < NBN; b++) { const d = home.N[b * home.F + j] * (1 - g) + home.N[b * home.F + j + 1] * g + (sX[i] ? home.sN[b] * sX[i] : 0) + tmp[b] + ng; if (d < -95) continue; const w = e2 * 10 ** (d / 10); NP[0][m * NBN + b] += w * gl; NP[1][m * NBN + b] += w * gr; } }
        }
      }
      const lev = (k, i) => { const j = Math.min(home.F - 2, sU[i] | 0), g = sU[i] - j, o = k * home.F; let d = home.H[o + j] * (1 - g) + home.H[o + j + 1] * g; if (life !== 1 && j > 40) d = home.M[k] + (d - home.M[k]) * life; const q = i >> 3, z = (i & 7) / 8, x = AJ[q * BL + k], y = AJ[(q + 1) * BL + k]; d += x + (y - x) * z + (sX[i] ? home.sH[k] * sX[i] : 0); return d < -92 ? 0 : 10 ** (d / 20); };
      for (const h of HH) {
        // harmonics keep their own exact phase: integrate again only when the multiplier is not an integer
        const g0 = db2a(h.db) * vg, h0 = rnd(vs, 40 + h.k), dR = (L.decor || 0) * (rnd(vs, 90 + h.k) - .5), whole = h.mul === h.k; let hp = 0, l1 = fp ? -1 : 1, li = -1;
        const start = whole ? from : 0;
        for (let i = start; i < len - 1; i++) {
          const f0 = sP[i] * h.mul, f1 = sP[i + 1] * h.mul; let p0;
          if (whole) p0 = sPh[i] * h.k + h0; else { p0 = hp + h0; hp += (f0 + f1) * .5 * CTL; hp -= Math.floor(hp); if (i < from) continue; }
          if (f0 > .46 || f0 < 2e-4) continue;
          let a0 = sA[i] * g0, a1 = sA[i + 1] * g0; if (fp) { a0 *= li === i ? l1 : lev(h.k - 1, i); l1 = lev(h.k - 1, i + 1); li = i + 1; a1 *= l1; }
          if (anyB && h.l2) { a0 *= db2a(sB[i] * h.l2); a1 *= db2a(sB[i + 1] * h.l2); }
          if (anyN) { a0 *= Math.sqrt(1 - sN[i]); a1 *= Math.sqrt(1 - sN[i + 1]); }
          if (a0 < 3e-6 && a1 < 3e-6) continue;
          if (n === cap) { cap *= 2; const S2 = new Float32Array(cap * 8), F2 = new Uint32Array(cap); S2.set(SEG); F2.set(FRM); SEG = S2; FRM = F2; }
          const th = (Math.max(-1, Math.min(1, basePan + sPan[i])) + 1) * .7853981634, j = n * 8;
          SEG[j] = p0 - Math.floor(p0); SEG[j + 1] = f0; SEG[j + 2] = f1; SEG[j + 3] = a0; SEG[j + 4] = a1; SEG[j + 5] = Math.cos(th) * 1.41421356; SEG[j + 6] = Math.sin(th) * 1.41421356; SEG[j + 7] = dR;
          FRM[n++] = cs + i - c0;
        }
        if (anyN && v === 0 && h.k <= 12 && !fp) { // breath: narrow-band noise riding on the same line
          nl ??= new Float32Array(s1 - s0); nr ??= new Float32Array(s1 - s0);
          const wid = Math.max(5, s.width ?? L.width ?? 60) / 1200, amp = db2a(h.db) * .70710678, warm = 24;
          let a1 = 0, a2 = 0, b1 = 0, b2 = 0, c1 = 0, c2 = 0, d1 = 0, d2 = 0, q = h32(vs, 700 + h.k), hp2 = 0;
          for (let i = Math.max(0, from - warm); i < len - 1; i++) {
            const f0 = sP[i] * h.mul, f1 = sP[i + 1] * h.mul; if (f0 > .47) continue;
            const B = f0 * (2 ** (wid / 2) - 2 ** (-wid / 2)), c = Math.min(1, 1 - Math.exp(-Math.max(B, 1e-4) * Math.PI * 1.55)), r = 1 - c, r2 = r * r;
            const nrm = 1 / Math.sqrt(c ** 4 * (1 + r2) / (1 - r2) ** 3 / 3);  // unit variance after two poles, uniform input
            let w = h32(q, cs + i) | 1; const out = (cs + i - c0) * CTL, on = out >= 0;
            let ph0 = (sPh[i] * h.k) % 1; const th = (Math.max(-1, Math.min(1, basePan + sPan[i])) + 1) * .7853981634, gl = Math.cos(th) * 1.41421356, gr = Math.sin(th) * 1.41421356;
            let A0 = sA[i] * Math.sqrt(sN[i]), A1 = sA[i + 1] * Math.sqrt(sN[i + 1]); if (anyB && h.l2) { A0 *= db2a(sB[i] * h.l2); A1 *= db2a(sB[i + 1] * h.l2); }
            A0 *= amp * nrm; A1 *= amp * nrm; const dA = (A1 - A0) / CTL;
            const an = 6.283185307 * ph0; let zr = Math.cos(an), zi = Math.sin(an); const wa = 6.283185307 * f0, dw = 6.283185307 * (f1 - f0) / CTL;
            let wr = Math.cos(wa + dw / 2), wi = Math.sin(wa + dw / 2); const rr = Math.cos(dw), ri = Math.sin(dw), U = 4.656612873e-10;
            for (let k = 0; k < CTL; k++) {
              w ^= w << 13; w ^= w >>> 17; w ^= w << 5; a1 += c * (w * U - a1); a2 += c * (a1 - a2);
              w ^= w << 13; w ^= w >>> 17; w ^= w << 5; b1 += c * (w * U - b1); b2 += c * (b1 - b2);
              w ^= w << 13; w ^= w >>> 17; w ^= w << 5; c1 += c * (w * U - c1); c2 += c * (c1 - c2);
              w ^= w << 13; w ^= w >>> 17; w ^= w << 5; d1 += c * (w * U - d1); d2 += c * (d1 - d2);
              if (on) { const g = A0 + dA * k; nl[out + k] += g * gl * (a2 * zr - b2 * zi); nr[out + k] += g * gr * (c2 * zr - d2 * zi); }
              let x = zr * wr - zi * wi; zi = zr * wi + zi * wr; zr = x; x = wr * rr - wi * ri; wi = wr * ri + wi * rr; wr = x;
            }
          }
        }
      }
    }
  }
  if (anyFP) { nl ??= new Float32Array(s1 - s0); nr ??= new Float32Array(s1 - s0); shapedNoise(NP, NMF, NM0, s0, nl, nr, h32(strHash(L.id || 'x'), 991)); }
  const idx = new Uint32Array(F + 1); for (let i = 0; i < n; i++) idx[FRM[i] + 1]++; for (let i = 0; i < F; i++) idx[i + 1] += idx[i];
  const pos = idx.slice(), seg = new Float32Array(Math.max(1, n) * 8);
  for (let i = 0; i < n; i++) { const d = pos[FRM[i]]++ * 8, j = i * 8; for (let k = 0; k < 8; k++) seg[d + k] = SEG[j + k]; }
  return { seg, idx, n, nl, nr };
}
export function synth(P, N) { // CPU version of the GPU oscillator pass
  const l = P.nl ? P.nl.slice() : new Float32Array(N), r = P.nr ? P.nr.slice() : new Float32Array(N), S = P.seg, W = 6.283185307179586;
  for (let f = 0; f < P.idx.length - 1; f++) for (let s = P.idx[f]; s < P.idx[f + 1]; s++) {
    const j = s * 8, w0 = W * S[j + 1], dw = W * (S[j + 2] - S[j + 1]) / CTL, a = S[j + 3], da = (S[j + 4] - a) / CTL, gl = S[j + 5], gr = S[j + 6], cr = Math.cos(W * S[j + 7]), sr = Math.sin(W * S[j + 7]), o = f * CTL;
    let zr = Math.cos(W * S[j]), zi = Math.sin(W * S[j]), wr = Math.cos(w0 + dw / 2), wi = Math.sin(w0 + dw / 2); const rr = Math.cos(dw), ri = Math.sin(dw);
    for (let k = 0; k < CTL; k++) {
      const g = a + da * k; l[o + k] += g * gl * zi; r[o + k] += g * gr * (zi * cr + zr * sr);
      let x = zr * wr - zi * wi; zi = zr * wi + zi * wr; zr = x; x = wr * rr - wi * ri; wi = wr * ri + wi * rr; wr = x;
    }
  }
  return { l, r };
}

/* ---------- FFT + spectrogram ---------- */
const plans = {};
export function fft(re, im) {
  const N = re.length; let pl = plans[N];
  if (!pl) { const c = new Float64Array(N / 2), s = new Float64Array(N / 2), rv = new Uint32Array(N), b = Math.log2(N); for (let i = 0; i < N / 2; i++) { c[i] = Math.cos(2 * Math.PI * i / N); s[i] = -Math.sin(2 * Math.PI * i / N); } for (let i = 0; i < N; i++) { let r = 0; for (let k = 0; k < b; k++) r |= (i >> k & 1) << (b - 1 - k); rv[i] = r; } pl = plans[N] = { c, s, rv }; }
  const { c, s, rv } = pl;
  for (let i = 0; i < N; i++) { const j = rv[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let h = 1; h < N; h <<= 1) { const st = N / (h * 2); for (let k = 0; k < h; k++) { const wr = c[k * st], wi = s[k * st]; for (let i = k; i < N; i += h * 2) { const j = i + h, tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr; re[j] = re[i] - tr; im[j] = im[i] - ti; re[i] += tr; im[i] += ti; } } }
}
export const bandsFor = focus => { // long windows for low notes, short for high
  const m = focus > 0 ? 2 : focus < 0 ? .5 : 1;
  return [[16384, 1024, P0, 50], [8192, 1024, 50, 74], [4096, 512, 74, 92], [2048, 512, 92, PMAX]].map(([N, hop, a, b]) => ({ N: N * m, hop, r0: (a - P0) * ROWS_PER, r1: (b - P0) * ROWS_PER }));
};
const wins = {}; const hann = N => wins[N] ??= Float64Array.from({ length: N }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / N));
const FR = {}, bufs = N => FR[N] ??= [new Float64Array(N), new Float64Array(N)];
function power(l, r, center, N, out) { // |L|^2+|R|^2 over 2, scaled so a sine of amplitude A peaks at A^2
  const [re, im] = bufs(N), w = hann(N), o = center - N / 2; for (let i = 0; i < N; i++) { const j = o + i, ok = j >= 0 && j < l.length; re[i] = ok ? l[j] * w[i] : 0; im[i] = ok ? r[j] * w[i] : 0; }
  fft(re, im); const q = 4 / (N * N), H = N / 2; for (let k = 0; k <= H; k++) { const m = (N - k) & (N - 1); out[k] = (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]) * q; }
}
// l,r hold the tile with MARGIN samples on each side. Result: NROWS*COLS bytes, row-major, dB from -120 to 0.
export function specTile(l, r, focus = 0) {
  const out = new Uint8Array(NROWS * COLS);
  for (const b of bandsFor(focus)) {
    const pw = new Float64Array(b.N / 2 + 1), step = b.hop / HOP;
    for (let c = 0; c < COLS; c += step) {
      power(l, r, MARGIN + c * HOP + b.hop / 2, b.N, pw);
      for (let y = b.r0; y < b.r1; y++) {
        const p = P0 + (y + .5) / ROWS_PER, k = p2f(p) * b.N / SR, k0 = p2f(p - .5 / ROWS_PER) * b.N / SR, k1 = p2f(p + .5 / ROWS_PER) * b.N / SR, i = Math.min(b.N / 2 - 1, Math.floor(k));
        let v = Math.log(pw[i] + 1e-13) * (1 - k + i) + Math.log(pw[i + 1] + 1e-13) * (k - i), mx = 0; for (let j = Math.ceil(k0); j <= k1 && j <= b.N / 2; j++) if (pw[j] > mx) mx = pw[j];
        if (mx) v = Math.max(v, Math.log(mx + 1e-13)); if (k > b.N / 2) v = -99;
        const q = Math.max(0, Math.min(255, (4.342944819 * v - DBMIN) / -DBMIN * 255)); for (let e = 0; e < step; e++) out[y * COLS + c + e] = q;
      }
    }
  }
  return out;
}

/* ---------- audio -> splines ---------- */
export const TH = 1024; // tracing hop
export const NBANDS = 54, NBW = 2, nbP = b => 26 + b * NBW;
export function tracePeaks(l, r, off, f0, f1, o) { // l[0] is sample `off`; frames f0..f1 at f*TH
  const bands = [[16384, 21, 62], [8192, 62, 86], [4096, 86, 128]], res = [], noise = new Float32Array((f1 - f0) * NBANDS), D = {};
  for (let f = f0; f < f1; f++) {
    const c = f * TH - off, pk = [];
    for (const [N, a, b] of bands) {
      const pw = D[N] ??= new Float64Array(N / 2 + 1); power(l, r, c, N, pw); const H = N / 2, lo = Math.max(3, Math.floor(p2f(a) * N / SR) - 1), hi = Math.min(H - 5, Math.ceil(p2f(b) * N / SR) + 1), thr = 10 ** (o.floor / 10), loc = [];
      for (let k = lo; k <= hi; k++) {
        const v = pw[k]; if (v < thr || v <= pw[k - 1] || v < pw[k + 1]) continue;
        const m0 = Math.min(pw[k - 2], pw[k - 3], pw[Math.max(0, k - 4)]), m1 = Math.min(pw[k + 2], pw[k + 3], pw[k + 4]); const pr = o.prom ?? 1.6; if (v < pr * m0 || v < pr * m1) continue;
        const A = Math.log(pw[k - 1] + 1e-20), B = Math.log(v), C = Math.log(pw[k + 1] + 1e-20), d = Math.max(-.5, Math.min(.5, .5 * (A - C) / (A - 2 * B + C)));
        loc.push([k + d, 4.342944819 * (B - .25 * (A - C) * d)]);
      }
      const strong = loc.slice().sort((x, y) => y[1] - x[1]).slice(0, 40);
      for (const q of loc) { // drop window side lobes of louder neighbours
        let ok = true; for (const s of strong) { if (s[1] <= q[1] + 20) break; const d = Math.abs(s[0] - q[0]); if (q[1] < s[1] - 27 - 18 * Math.log2(Math.max(1, d / 2.4))) { ok = false; break; } }
        const p = f2p(q[0] * SR / N); if (ok && p >= a && p < b && p >= o.p0 && p <= o.p1) pk.push(p, q[1]);
      }

      if (N !== 4096) for (let i = 0; i < NBANDS; i++) { // noise floor per band, from the quiet quartile of bins, so notes do not count
        const p = nbP(i); if (N === 16384 ? p >= 74 : p < 74) continue; const cb = p2f(p) * N / SR, bw = cb * (2 ** (NBW / 24) - 2 ** (-NBW / 24)), hw = Math.max(bw / 2, 8);
        const v = Array.from(pw.subarray(Math.max(2, Math.floor(cb - hw)), Math.min(H, Math.ceil(cb + hw)) + 1)).sort((x, y) => x - y); if (v.length < 4) continue;
        noise[(f - f0) * NBANDS + i] = v[v.length >> 2] / .48 * bw * 4 / 1.5; // as squared amplitude of a noise stroke
      }
    }
    if (o.range) { let mx = -200; for (let i = 1; i < pk.length; i += 2) mx = Math.max(mx, pk[i]); const q = []; for (let i = 0; i < pk.length; i += 2) if (pk[i + 1] > mx - o.range) q.push(pk[i], pk[i + 1]); res.push(Float32Array.from(q)); continue; }
    res.push(Float32Array.from(pk));
  }
  return { peaks: res, noise };
}
function rdp(tr, tp, ta, i0, i1, keep) {
  const st = [[i0, i1]]; keep[i0] = keep[i1] = 1;
  while (st.length) {
    const [a, b] = st.pop(); if (b - a < 2) continue; let m = 0, mi = -1; const A = tr[a], B = tr[b], h = B[0] - A[0];
    for (let i = a + 1; i < b; i++) { const u = (tr[i][0] - A[0]) / h, e = Math.max(Math.abs(tr[i][1] - A[1] - (B[1] - A[1]) * u) / tp, Math.abs(tr[i][2] - A[2] - (B[2] - A[2]) * u) / ta); if (e > m) { m = e; mi = i; } }
    if (m > 1) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
}
export const simplify = (pts, tp, ta) => { if (pts.length < 3) return pts; const k = new Uint8Array(pts.length); rdp(pts, tp, ta, 0, pts.length - 1, k); return pts.filter((_, i) => k[i]); };
// Thin a track so that the played (smooth) curve, not just straight lines, stays within tolerance.
export function fitTrack(q, tp, ta) {
  const n = q.length, keep = new Uint8Array(n); rdp(q, tp, ta, 0, n - 1, keep); let s;
  for (let it = 0; it < 8; it++) {
    s = q.filter((_, i) => keep[i]); const P = new Curve(s, 1, 'smooth'), A = new Curve(s, 2, 'smooth'); let add = 0, m = 0, mi = -1;
    for (let i = 0; i < n; i++) {
      if (keep[i]) { if (m > 1.25) { keep[mi] = 1; add++; } m = 0; continue; }
      const e = Math.max(Math.abs(q[i][1] - P.at(q[i][0])) / tp, Math.abs(q[i][2] - A.at(q[i][0])) / ta); if (e > m) { m = e; mi = i; }
    }
    if (!add) break;
  }
  return s;
}
const r4 = (x, d) => Math.round(x * d) / d;
// Link peaks into tracks, thin them to splines, and measure the wobble the splines leave out.
export function linkTracks(peaks, f0, o) {
  let act = [], done = []; const J = o.jump ?? .6, dt = TH / SR;
  peaks.forEach((pk, fi) => {
    const f = f0 + fi, c = [], n = pk.length / 2;
    for (let i = 0; i < n; i++) for (let k = 0; k < act.length; k++) { const T = act[k], d = Math.abs(pk[i * 2] - T.p); if (d < J) c.push([d / J + Math.abs(pk[i * 2 + 1] - T.a) / 25 + (f - T.f - 1) * .15, i, k]); }
    c.sort((a, b) => a[0] - b[0]); const ui = new Uint8Array(n), uk = new Uint8Array(act.length);
    for (const [, i, k] of c) if (!ui[i] && !uk[k]) { ui[i] = uk[k] = 1; const T = act[k]; T.p = pk[i * 2]; T.a = pk[i * 2 + 1]; T.f = f; T.pts.push([f * dt, T.p, T.a]); }
    act = act.filter(T => f - T.f <= 3 || (done.push(T), false));
    for (let i = 0; i < n; i++) if (!ui[i]) act.push({ p: pk[i * 2], a: pk[i * 2 + 1], f, pts: [[f * dt, pk[i * 2], pk[i * 2 + 1]]] });
  });
  done.push(...act); const out = [];
  for (const T of done) {
    const q = T.pts, d = q[q.length - 1][0] - q[0][0]; if (d < o.minLen) continue; let mx = -200; for (const x of q) mx = Math.max(mx, x[2]); if (mx < o.floor + 4) continue;
    if (o.wander) { let j = 0; for (let i = 1; i < q.length; i++) j += Math.abs(q[i][1] - q[i - 1][1]); if (100 * j / (q.length - 1) > o.wander) continue; } // jumps about like noise, so leave it to the noise layer
    const s = fitTrack(q, o.tolP / 100, o.tolA), P = new Curve(s, 1, 'smooth', 0, false), A = new Curve(s, 2, 'smooth', 0, true); let ep = 0, ea = 0, zp = 0, za = 0, lp = 0, la = 0, W = 0, mean = 0;
    for (const x of q) { const w = db2a(x[2]), dp = x[1] - P.at(x[0]), da = x[2] - A.at(x[0]); W += w; mean += w * x[1]; ep += w * dp * dp; ea += w * da * da; if (dp * lp < 0) zp++; if (da * la < 0) za++; lp = dp; la = da; }
    out.push({ pts: s.map(x => [r4(x[0], 1e3), r4(x[1], 1e3), r4(x[2], 10)]), mean: mean / W, w: W, ep: ep / W, ea: ea / W, zp: zp / 2 / d, za: za / 2 / d, d });
  }
  return out;
}
