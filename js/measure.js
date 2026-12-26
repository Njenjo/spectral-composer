// Finds single notes in a recording and measures them into a footprint. Same method as tools/footprints/measure.py.
import { fft, SR, NBN, nbC } from './engine.js';
const steps = (a, n, d) => Array.from({ length: n }, (_, i) => +(a + i * d).toFixed(4)), clip = (x, a, b) => Math.min(b, Math.max(a, x)), hz = p => 440 * 2 ** ((p - 69) / 12), pit = f => 69 + 12 * Math.log2(f / 440);
export const SUST = [...steps(0, 40, .008), ...steps(.32, 93, .04)], STR = [...steps(0, 40, .008), ...steps(.32, 22, .04), ...steps(1.2, 23, .08), ...steps(3, 26, .2)];
const quant = (a, q) => { const s = Float64Array.from(a).sort(), x = (s.length - 1) * q, i = Math.floor(x); return s.length ? s[i] + ((s[i + 1] ?? s[i]) - s[i]) * (x - i) : 0; }, median = a => quant(a, .5);
export const HOP = .01; // seconds per pitch frame

/* ---------- pitch over time (YIN) ---------- */
const DS = SR / 2, W = 2048, LAG = Math.floor(DS / 27), YN = 4096;
export function halve(x) { // to 22 kHz, with a short low-pass
  const n = x.length >> 1, o = new Float32Array(n), c = [.5, .3045, 0, -.0745, 0, .0259, 0, -.0071]; for (let i = 0; i < n; i++) { let s = c[0] * x[2 * i]; for (let k = 1; k < 8; k++) if (c[k]) s += c[k] * ((x[2 * i - k] || 0) + (x[2 * i + k] || 0)); o[i] = s; } return o;
}
// y: 22 kHz sound. Frames a..b of HOP seconds -> pitch, how unlike a tone it is (0 = perfectly periodic), level in dB.
export function track(y, a, b, off = 0) {
  const n = b - a, P = new Float32Array(n), A = new Float32Array(n).fill(1), L = new Float32Array(n), re = new Float64Array(YN), im = new Float64Array(YN), cs = new Float64Array(W + LAG + 1), d = new Float64Array(LAG);
  for (let j = 0; j < n; j++) {
    const o = Math.round((a + j) * HOP * DS) - (W >> 1) - off; re.fill(0); im.fill(0); cs[0] = 0;
    for (let i = 0; i < W + LAG; i++) { const v = y[o + i] || 0; re[i] = v; if (i < W) im[i] = v; cs[i + 1] = cs[i] + v * v; }
    const e0 = cs[W]; L[j] = 10 * Math.log10(e0 / W + 1e-12); if (L[j] < -85) { P[j] = 0; continue; }
    // one transform holds both the frame (real) and its first window (imaginary): correlation = conj(B) * F
    fft(re, im); const cr = new Float64Array(YN), ci = new Float64Array(YN);
    for (let k = 0; k < YN; k++) { const m = (YN - k) & (YN - 1), fr = (re[k] + re[m]) / 2, fi = (im[k] - im[m]) / 2, br = (im[k] + im[m]) / 2, bi = (re[m] - re[k]) / 2; cr[k] = fr * br + fi * bi; ci[k] = -(fi * br - fr * bi); } // conjugated, so a forward transform inverts it
    fft(cr, ci); let run = 0; d[0] = 1; for (let t = 1; t < LAG; t++) { const q = Math.max(0, e0 + cs[W + t] - cs[t] - 2 * cr[t] / YN); run += q; d[t] = q * t / Math.max(run, 1e-12); }
    let k = 5; while (k < LAG - 1 && d[k] >= .12) k++; if (k >= LAG - 1) { k = 5; for (let t = 6; t < LAG - 1; t++) if (d[t] < d[k]) k = t; } while (k + 1 < LAG - 1 && d[k + 1] < d[k]) k++;
    const D = d[k - 1] - 2 * d[k] + d[k + 1]; P[j] = pit(DS / (k + (D > 0 ? .5 * (d[k - 1] - d[k + 1]) / D : 0))); A[j] = d[k];
  }
  return { P, A, L };
}

/* ---------- splitting into notes ---------- */
const smooth = (P, h) => { const o = new Float32Array(P.length), w = []; for (let i = 0; i < P.length; i++) { w.length = 0; for (let j = Math.max(0, i - h); j <= Math.min(P.length - 1, i + h); j++) w.push(P[j]); w.sort((x, y) => x - y); o[i] = w[w.length >> 1]; } return o; };
export function findNotes(x, { P, A, L }, minLen = .2) { // x: mono at 44.1 kHz -> [{a, b, p, db, sure}] in seconds
  const n = P.length; if (!n) return []; const top = quant(L, .99), bg = quant(L, .04), gate = Math.max(top - 45, Math.min(bg + 9, top - 14), -75), live = i => i >= 0 && i < n && L[i] > gate;
  // onsets: a sudden rise of the high-pitched part, so that a string plucked again while it still rings starts a new note
  const Hn = Math.round(SR * .005), m = Math.floor(x.length / Hn), hi = new Float32Array(m); for (let i = 0; i < m; i++) { let s = 0; for (let j = Math.max(1, i * Hn); j < (i + 1) * Hn; j++) { const v = x[j] - x[j - 1]; s += v * v; } hi[i] = 10 * Math.log10(s / Hn + 1e-13); }
  const hTop = quant(hi, .995), hit = new Uint8Array(n + 1); let last = -99; for (let i = 8; i < m - 3; i++) { let lo = 0; for (let j = 2; j < 8; j++) lo += hi[i - j]; const f = Math.round(i / 2); if ((hi[i] + hi[i + 1] + hi[i + 2]) / 3 - lo / 6 > 11 && hi[i] > hTop - 40 && f - last > 9 && f < n) { hit[f] = 1; last = f; } }
  // the most plausible sequence of semitones, where every change of note has a price
  const M = 88, S0 = 21, sm = smooth(P, 6), ok = i => A[i] < .25 && live(i); let sn = 0, cn = 0; for (let i = 0; i < n; i++) if (ok(i)) { sn += Math.sin(6.2831853 * sm[i]); cn += Math.cos(6.2831853 * sm[i]); }
  const tune = Math.atan2(sn, cn) / 6.2831853; let c = new Float64Array(M); const from = Array(n), path = new Int16Array(n).fill(-1);
  for (let i = 0; i < n; i++) { let b = 0; for (let s = 1; s < M; s++) if (c[s] < c[b]) b = s; const price = c[b] + (hit[i] ? 1.5 : 6), f = from[i] = new Uint8Array(M), v = ok(i); for (let s = 0; s < M; s++) { if (i && c[s] > price) { c[s] = price; f[s] = b; } else f[s] = s; c[s] += v ? Math.min(2.5, Math.abs(sm[i] - S0 - s - tune)) : 1.25; } }
  let s = c.indexOf(Math.min(...c)); for (let i = n - 1; i >= 0; i--) { path[i] = ok(i) ? s : -1; s = from[i][s]; }
  const out = []; let i = 0;
  while (i < n) {
    if (!live(i)) { i++; continue; }
    let e = i + 1, own = path[i], quiet = 0; const cont = i > 0 && live(i - 1) && !hit[i]; // one note: until silence, a new onset, or another pitch
    while (e < n) { quiet = live(e) ? 0 : quiet + 1; if (quiet > 4 || hit[e] && e - i > 5) break; if (path[e] >= 0) { if (own < 0) own = path[e]; else if (path[e] !== own) { let k = 0; for (let j = e; j < Math.min(n, e + 8); j++) k += path[j] === path[e]; if (k > 5) break; } } e++; }
    const end = e - quiet, v = []; for (let j = i; j < end; j++) if (path[j] === own && own >= 0) v.push(P[j]);
    if ((end - i) * HOP >= minLen) { const a = Math.max(0, i * HOP - .02), b = end * HOP, sure = v.length > Math.min(12, (end - i) * .3); let p = sure ? median(v) : null, q = 0; for (let j = i; j < end; j++) q = Math.max(q, L[j]); if (sure && octaveUp(x, a, b, p)) p -= 12; out.push({ a, b, p: p ?? strongest(x, a, b), db: q, sure, cont, rough: median(A.subarray(i, end)) }); }
    i = Math.max(end, i + 1);
  }
  // a noisy strike or a fading tail can look like a note of its own: give it back to the note it belongs to
  for (let j = 1; j < out.length; j++) { const u = out[j - 1], v = out[j]; if (!v.cont || v.a - u.b > .06) continue;
    if (u.b - u.a < .45 && !u.cont && u.rough > .03 && u.rough > 2.5 * v.rough) { v.a = u.a; v.db = Math.max(u.db, v.db); v.cont = u.cont; out.splice(--j, 1); } else if (v.db < u.db - 8 && v.rough > 1.5 * u.rough) { u.b = v.b; out.splice(j--, 1); } }
  return out.map(({ cont, rough, ...q }) => q);
}
export function look(x, { P, A, L }, a, b) { // pitch and level of a stretch marked by hand
  const i0 = Math.max(0, Math.round(a / HOP)), i1 = Math.min(P.length, Math.round(b / HOP)), v = []; let db = -120; for (let i = i0; i < i1; i++) { if (A[i] < .25) v.push(P[i]); db = Math.max(db, L[i]); }
  const sure = v.length > (i1 - i0) * .3; return { p: clip(sure ? median(v) : strongest(x, a, b), 21, 108), sure, db };
}
const mono = (x, c, N) => { const l = new Float32Array(N), a = c - (N >> 1); for (let i = 0; i < N; i++) l[i] = x[a + i] || 0; return power(l, l, N >> 1, N); };
function octaveUp(x, a, b, p) { // a clear tone at half the frequency, and between the first overtones: the real note is an octave lower
  if (p < 50) return false; const N = 16384, k = hz(p) * N / SR, Q = mono(x, Math.round((a + b) / 2 * SR), N), tone = h => { let m = 0; const s = []; for (let i = Math.floor((h - .3) * k); i < (h + .3) * k; i++) { s.push(Q[i]); if (Math.abs(i - h * k) <= Math.max(1.5, .03 * h * k)) m = Math.max(m, Q[i]); } return 10 * Math.log10(m / (median(s) + 1e-30) + 1e-30); };
  return tone(.5) > 30 && tone(1.5) > 20;
}
function strongest(x, a, b) { const N = 32768, Q = mono(x, Math.round((a + Math.min(.3, (b - a) / 2)) * SR), N); let k = 40; for (let i = 40; i < 6000; i++) if (Q[i] > Q[k]) k = i; return pit(k * SR / N); }

/* ---------- measuring one note ---------- */
const win = {}, hann = N => win[N] ??= Float64Array.from({ length: N }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / N));
function power(l, r, c, N) { // mean power spectrum of both channels around sample c
  const re = new Float64Array(N), im = new Float64Array(N), w = hann(N), a = c - (N >> 1); for (let i = Math.max(0, -a); i < N && a + i < l.length; i++) { re[i] = l[a + i] * w[i]; im[i] = r[a + i] * w[i]; }
  fft(re, im); const o = new Float64Array(N / 2 + 1); for (let k = 0; k <= N / 2; k++) { const m = (N - k) & (N - 1); o[k] = (re[k] ** 2 + im[k] ** 2 + re[m] ** 2 + im[m] ** 2) / 4; } return o;
}
function peak(P, f, hw, N) {
  const lo = Math.max(1, Math.floor((f - hw) * N / SR)), hi = Math.min(P.length - 2, Math.ceil((f + hw) * N / SR)); if (hi <= lo) return [f, 0]; let k = lo; for (let i = lo; i <= hi; i++) if (P[i] > P[k]) k = i;
  const a = Math.log(P[k - 1] + 1e-30), b = Math.log(P[k] + 1e-30), c = Math.log(P[k + 1] + 1e-30), D = a - 2 * b + c; return [(k + clip(D ? .5 * (a - c) / D : 0, -.5, .5)) * SR / N, P[k]];
}
function trim(l, r, kind, room = 0) { // starts just before the attack, above any hiss heard before it; end = where a held note is let go
  const n = l.length, e = new Float64Array(n); let s = 0; for (let i = 0; i < n + 110; i++) { if (i < n) s += (l[i] ** 2 + r[i] ** 2) / 2; if (i >= 220) s -= (l[i - 220] ** 2 + r[i - 220] ** 2) / 2; if (i >= 110) e[i - 110] = Math.max(0, s) / 220; }
  const srt = Float64Array.from(e).sort(), pk = srt[n - Math.max(1, Math.floor(n / 200))]; const gate = Math.max(pk * 10 ** -3.6, Math.min(room * 4, pk * .05)); let on = 0; while (on < n && e[on] <= gate) on++; const o = Math.max(0, on - 220), E = e.subarray(o), len = E.length; let end = len - 1, rel = 0;
  if (kind.endsWith('sus')) { const a = Math.floor(.2 * SR), m = median(E.subarray(a, a + Math.max(1, Math.floor(.5 * len)))) || pk; while (end > 0 && E[end] <= m * 10 ** -1.2) end--; let q = len - 1; while (q > end && E[q] <= m * 10 ** -3.2) q--; rel = (q - end) / SR; }
  return { l: l.subarray(o), r: r.subarray(o), end: end / SR, rel };
}
function findF0(l, r, label, end) { // the best fit within a semitone of the given pitch
  const N = label < 60 ? 32768 : 16384, P = power(l, r, Math.floor(Math.min(Math.max(.5, Math.min(1.2, end * .5)), Math.max(.1, end)) * SR), N); P.fill(0, 0, Math.floor(20 * N / SR)); let best = -1, bf = hz(label);
  for (let d = -1.2; d < 1.21; d += .1) { const f = hz(label + d); if (f < 25) continue; let s = 0; const K = Math.min(40, Math.floor(9000 / f)) || 1; for (let k = 1; k <= K; k++) { const h = Math.max(2, k * f * .012 * N / SR); for (let i = Math.max(0, Math.floor(k * f * N / SR - h)); i <= Math.floor(k * f * N / SR + h) && i < P.length; i++) s += P[i]; } if (s > best) { best = s; bf = f; } }
  const [f] = peak(P, bf, bf * .03, N); return Math.abs(12 * Math.log2(f / bf)) < .6 ? f : bf;
}
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
// l, r: one note at 44.1 kHz. label: its pitch. bg: the room between the notes (from background()), clean: take it out of the playing noise.
export function measure(L0, R0, label, kind, loud, bg, clean = true) {
  const { l, r, end, rel } = trim(L0, R0, kind, bg?.level), held = kind.endsWith('sus'), bell = kind.startsWith('bell'), T = (kind === 'sus' ? SUST : STR).filter((t, i) => i < 12 || t <= end - (held ? .06 : 0)), F = T.length; let f0, ratio, Nw = 4096;
  if (bell) {
    const N = 32768, P = power(l, r, N / 2 + (kind === 'bell' ? 2000 : Math.min(30000, Math.max(0, Math.floor(end * SR) - N))), N), Q = P.slice(); Q.fill(0, 0, Math.floor(Math.min(150, hz(label) * .45) * N / SR)); const mx = Q.reduce((a, b) => Math.max(a, b), 0), fr = [];
    for (let z = 0; z < 28; z++) { let k = 0; for (let i = 1; i < Q.length; i++) if (Q[i] > Q[k]) k = i; if (Q[k] < mx * 10 ** -6.2 || k < 2 || k > Q.length - 3) break; const [f] = peak(P, k * SR / N, 3 * SR / N, N), lv = P[k], w = Math.max(10, Math.floor(k * .035)); fr.push([f, lv]); Q.fill(0, Math.max(0, k - w), k + w + 1); for (let i = Math.floor(k * .88); i < k * 1.12 && i < Q.length; i++) if (Q[i] < lv * 10 ** -3.5) Q[i] = 0; }
    if (!fr.length) throw Error('No tone found'); const cand = fr.filter(([f, p]) => p > mx * 1e-3 && Math.abs(pit(f) - label) < 1).map(x => x[0]); f0 = cand.length ? cand[0] : hz(label); ratio = fr.map(x => x[0] / f0).sort((a, b) => a - b);
  } else {
    f0 = findF0(l, r, label, end); const K = Math.max(1, Math.floor(Math.min(f0 < 150 ? 96 : 64, 17500 / f0))); Nw = clip(2 ** Math.ceil(Math.log2((f0 > 90 ? 4.4 : 4) * SR / f0)), 512, 8192); ratio = Array.from({ length: K }, (_, i) => i + 1);
    if (kind === 'struck') { // strings are stiff: find where each overtone really is
      const N = f0 < 300 ? 32768 : 16384, P = power(l, r, N / 2 + 3000, N); f0 = peak(P, f0, f0 * .04, N)[0];
      if (K > 5) { const v = [2, 3, 4, 5, 6].map(k => peak(P, k * f0, k * f0 * .03, N)[0] / k), m = median(v); if (Math.abs(12 * Math.log2(m / f0)) > .06 && Math.max(...v) / Math.min(...v) < 1.012) f0 = m; } // the attack can hide a low string's fundamental
      const fk = [f0]; let st = f0; for (let k = 2; k <= K; k++) { const g = fk[k - 2] + st, [f, p] = peak(P, g, Math.min(.18 * f0, g * .02), N), a = Math.max(0, Math.floor((g - .45 * f0) * N / SR)), b = Math.floor((g + .45 * f0) * N / SR) + 1; if (b < P.length && p > median(P.subarray(a, b)) * 30 && Math.abs(f - g) < .15 * f0) { st = .7 * st + .3 * (f - fk[k - 2]); fk.push(f); } else fk.push(g); }
      ratio = fk.map(f => f / f0);
    }
  }
  const K = ratio.length, H = Array.from({ length: K }, () => new Float64Array(F)), NO = Array.from({ length: NBN }, () => new Float64Array(F)), C = new Float64Array(F), Nn = clip(2 ** Math.ceil(Math.log2(8 * SR / f0)), 1024, 8192), S2 = Nw * .375, S3 = Nn * .375, bn = SR / Nw, bq = SR / Nn, tn = Math.min(16384, Nw * 2); let prev = 0;
  for (let i = 0; i < F; i++) {
    const c = Math.floor(T[i] * SR + 1e-6), P = power(l, r, c, Nw);
    if (kind === 'sus') { const Nt = T[i] > .1 ? tn : Nw, Pt = Nt === Nw ? P : power(l, r, c, Nt); let n = 0, d = 0; for (let k = 0; k < Math.min(K, 10); k++) { const g = ratio[k] * f0 * 2 ** (prev / 1200), [f, p] = peak(Pt, g, Math.min(.3 * f0, g * .035), Nt), w = Math.sqrt(p) * Math.sqrt(k + 1); n += w; d += w * 1200 * Math.log2(f / (ratio[k] * f0)); } prev = clip(n ? d / n : 0, -150, 150); C[i] = prev; }
    const g = ratio.map(q => q * f0 * 2 ** (C[i] / 1200)), gap = g.map((v, k) => bell ? Math.min(k ? v - g[k - 1] : 1e9, k < K - 1 ? g[k + 1] - v : 1e9) : f0), hw = g.map((v, k) => Math.min(.46 * gap[k], bell ? .02 * v + 3 * bn : kind === 'sus' ? Math.max(2.3 * bn, v * .012) : 2.3 * bn));
    const Q = Nn === Nw ? P : power(l, r, c, Nn), mask = new Uint8Array(Q.length).fill(1); g.forEach((z, k) => { const h = Math.min(.33 * gap[k], Math.max((bell ? 6 : 3) * bq, z * (bell ? .03 : .014))); mask.fill(0, Math.max(0, Math.floor((z - h) / bq)), Math.max(0, Math.floor((z + h) / bq) + 2)); });
    const dens = new Float64Array(NBN); // noise between the overtones, a third of an octave at a time
    for (let b = 0; b < NBN; b++) { const fc = hz(nbC(b)), lo = fc * 2 ** (-1 / 6), hi = fc * 2 ** (1 / 6); let s = []; for (const wd of [1, 1.6, 2.6, 5]) { s = []; for (let k = Math.max(0, Math.ceil(lo / wd / bq)); k <= hi * wd / bq && k < Q.length; k++) if (mask[k]) s.push(Q[k]); if (s.length >= 5) break; } if (hi > SR / 2 * .97 || s.length < 3) continue; dens[b] = quant(s, .4) / .62; const room = bg && clean ? bg.bands[b] * Nn * .375 * SR / 2 : 0; NO[b][i] = 4 * Math.max(0, dens[b] - room) * (hi - lo) / bq / (Nn * S3); }
    const cs = new Float64Array(P.length + 1); for (let k = 0; k < P.length; k++) cs[k + 1] = cs[k] + P[k]; const at = x => { const j = Math.min(P.length - 1, Math.floor(x)); return cs[j] + (cs[j + 1] - cs[j]) * (x - j); };
    for (let k = 0; k < K; k++) { const lo = clip((g[k] - hw[k]) / bn, 0, P.length - 1), hi = clip((g[k] + hw[k]) / bn + 1, 0, P.length), E = Math.max(0, at(hi) - at(lo)), x = clip((pit(Math.max(g[k], 20)) - nbC(0)) / 4, 0, NBN - 1.0001), j = Math.floor(x), nd = (dens[j] + (dens[j + 1] - dens[j]) * (x - j)) * (S2 / S3); H[k][i] = Math.max(E - nd * (hi - lo), E * .02) * 4 / (Nw * S2); }
  }
  for (let b = 0; b < NBN; b++) if (hz(nbC(b)) < .45 * f0) for (let i = 0; i < F; i++) if (T[i] > .3) NO[b][i] = 0;
  const tot = T.map((_, i) => H.reduce((s, h) => s + h[i], 0) + NO.reduce((s, h) => s + h[i], 0)), late = tot.filter((_, i) => T[i] > .25), ref = held ? median(late.length > 2 ? late : tot) : tot.slice().sort((a, b) => b - a)[Math.max(2, Math.floor(F / 25)) - 1]; if (!(ref > 0)) throw Error('Nothing to measure');
  const dB = v => clip(10 * Math.log10(v / ref + 1e-14), -127, 12); let keep = []; if (bell) keep = H.map((_, k) => k).filter(k => dB(Math.max(...H[k])) > -78); else { let z = 0; for (let k = 0; k < K; k++) if (dB(Float64Array.from(H[k]).sort()[Math.max(0, F - 3)]) > -82) z = k; for (let k = 0; k <= z; k++) keep.push(k); }
  const pack = R => { const u = new Uint8Array(R.length * F); R.forEach((h, k) => { for (let i = 0; i < F; i++) u[k * F + i] = clip(Math.round((12 - dB(h[i])) * 1.83), 0, 255); }); return b64(u); };
  return { p: +pit(f0).toFixed(3), l: loud ? 1 : 0, K: keep.length, F, r: kind === 'sus' ? null : keep.map(k => +ratio[k].toFixed(4)), H: pack(keep.map(k => H[k])), N: pack(NO), C: b64(new Uint8Array(Int8Array.from(C, v => clip(Math.round(v), -127, 127)).buffer)), rel: +clip(rel, 0, 2).toFixed(3) };
}
// Room and microphone noise, from the quietest moments: {bands: power per Hz in each noise band, level: total power}, or null if it is never quiet.
export function background(l, r, L, notes) {
  const N = 4096, top = quant(L, .99), idle = i => { const t = i * HOP; return !notes.some(n => t > n.a - .12 && t < n.b + .25); }, c = []; for (let i = 6; i < L.length - 6; i += 4) if (idle(i) && L[i] < top - 18 && L[i] > -84) c.push(i); if (c.length < 6) return null;
  const S = Array.from({ length: NBN }, () => []), use = c.sort((a, b) => L[a] - L[b]).slice(0, Math.min(60, Math.ceil(c.length * .7))); for (const i of use) { const P = power(l, r, Math.round(i * HOP * SR), N); for (let b = 0; b < NBN; b++) { const f = hz(nbC(b)), s = []; for (let k = Math.ceil(f * 2 ** (-1 / 3) * N / SR); k <= f * 2 ** (1 / 3) * N / SR && k < P.length; k++) s.push(P[k]); if (s.length) S[b].push(quant(s, .4) / .62); } }
  return { bands: S.map(s => s.length ? median(s) / (N * .375 * SR / 2) : 0), level: 2 * median(use.map(i => 10 ** (L[i] / 10))) }; // L is measured at 22 kHz, which holds about half of a hiss
}
// Held, plucked or bell-like? Looks at how the level falls and whether the overtones line up.
export function kindOf(l, r, label) {
  const { l: x, r: y, end } = trim(l, r, 'struck'), lev = t => { let s = 0; const a = Math.floor(t * SR), n = Math.floor(.05 * SR); for (let i = a; i < a + n; i++) s += (x[i] || 0) ** 2 + (y[i] || 0) ** 2; return 10 * Math.log10(s / n + 1e-12); };
  const t = Math.min(end, 3), a = Math.max(lev(.03), lev(.08), lev(.13)), falls = a - lev(t * .5) > 4 && a - lev(t * .3) > 2 && lev(t * .5) - lev(t * .85) > 1;
  const N = 32768, P = power(x, y, Math.min(N / 2 + 1500, Math.max(1500, Math.floor(end * SR / 2))), N), f = findF0(x, y, label, end); let mx = 0; for (let k = 30; k < P.length; k++) mx = Math.max(mx, P[k]);
  // the main tone always fits, so look at the others: how much of them lines up, and whether the strongest does
  let all = 0, on = 0, top = 0, fits = true; for (let k = Math.max(13, Math.floor(.4 * f * N / SR)); k < Math.min(P.length - 13, 9000 * N / SR); k++) if (P[k] > mx * 1e-5) { let q = k - 12; while (q <= k + 12 && P[q] <= P[k]) q++; if (q <= k + 12) continue; const h = k * SR / N / f, v = 10 * Math.log10(P[k] / mx) + 50, ok = Math.abs(h - Math.round(h)) < .04 + .012 * h && h > .5; if (h > .75 && h < 1.5) continue; all += v; if (ok) on += v; if (P[k] > top) { top = P[k]; fits = ok; } }
  const share = all ? on / all : 1, odd = falls ? share < .57 || !fits : share < .5 && !fits;
  return odd ? falls ? 'bell' : 'bellsus' : falls ? 'struck' : 'sus';
}
