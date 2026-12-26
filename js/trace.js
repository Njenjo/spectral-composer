// Auto-trace: audio layer -> spline layers, plus noise strokes for whatever the splines leave unexplained.
import { S, E, call, newLayer, uid, touch, render, layer, commit, emit, dropLayer, clamp } from './core.js';
const { TH, SR, TILE_N, COLS, NROWS, P0, ROWS_PER } = E;
export const DETAIL = {
  sketch: { floor: -66, range: 30, minLen: .5, tolP: 18, tolA: 5, prom: 2.2, wander: 5 }, balanced: { floor: -78, range: 42, minLen: .3, tolP: 12, tolA: 3.5, prom: 1.6, wander: 8 }, faithful: { floor: -84, range: 54, minLen: .14, tolP: 8, tolA: 2.5, prom: 1.5, wander: 14 }
};
async function peaksOf(L, t0, t1, o, progress) {
  const b = L._buf, off0 = Math.round(L.offset * SR), f0 = Math.max(0, Math.floor((t0 * SR - off0) / TH)), f1 = Math.min(Math.floor(b.length / TH), Math.ceil((t1 * SR - off0) / TH)), ch = 80, js = []; let d = 0;
  const l = b.getChannelData(0), r = b.getChannelData(Math.min(1, b.numberOfChannels - 1));
  for (let f = f0; f < f1; f += ch) { const e = Math.min(f1, f + ch), a = Math.max(0, f * TH - 8192), z = Math.min(b.length, e * TH + 8192), x = l.slice(a, z), y = r.slice(a, z); js.push(call({ op: 'peaks', l: x, r: y, off: a, f0: f, f1: e, o }, [x.buffer, y.buffer]).then(R => (progress?.(++d * ch / (f1 - f0)), R))); }
  const R = await Promise.all(js); return { peaks: R.flatMap(x => x.peaks), noise: R.flatMap(x => Array.from({ length: x.peaks.length }, (_, i) => x.noise.subarray(i * E.NBANDS, (i + 1) * E.NBANDS))), f0, shift: L.offset };
}
const moved = (pts, s) => s ? pts.map(p => [p[0] + s, ...p.slice(1)]) : pts;
// One click on a ridge: follow it in both directions.
export async function traceAt(L, t, p, tolP) {
  const o = { floor: -96, range: 0, minLen: .08, tolP, tolA: 2.5, prom: 1.4, p0: p - 9, p1: p + 9, jump: .5 }; let w = 6;
  const { peaks, f0, shift } = await peaksOf(L, Math.max(0, t - w), t + w, o), R = await call({ op: 'link', peaks, f0, o }); let best = null, bd = 1.2;
  for (const x of R.tracks) { const q = moved(x.pts, shift); if (q[0][0] > t + .15 || q[q.length - 1][0] < t - .15) continue; const d = Math.abs(new E.Curve(q, 1, 'smooth').at(t) - p); if (d < bd) { bd = d; best = q; } } return best;
}
const BW = 2, BLO = 26, NB = 54, SUB = 4, bp = i => BLO + i * BW, dbc = [];
const boxes = spec => { const o = new Float64Array(NB * SUB), w = COLS / SUB; for (let b = 0; b < NB; b++) { const r0 = (bp(b) - BW / 2 - P0) * ROWS_PER; for (let c = 0; c < SUB; c++) { let q = 0; for (let y = 0; y < BW * ROWS_PER; y++) for (let x = 0; x < w; x++) { const v = spec[(r0 + y) * COLS + c * w + x]; q += v ? dbc[v] : 0; } o[b * SUB + c] = q / (BW * ROWS_PER * w); } } return o; };
for (let i = 0; i < 256; i++) dbc[i] = 10 ** ((i / 255 * 120 - 120) / 10);
export async function autoTrace(src, opt, progress = () => { }) {
  const o = { p0: P0, p1: 128, ...DETAIL[opt.detail || 'balanced'], ...opt.o }, t0 = opt.t0 ?? 0, t1 = opt.t1 ?? S.proj.dur; progress(0, 'Finding lines');
  const { peaks, noise, f0, shift } = await peaksOf(src, t0, t1, o, x => progress(x * .35, 'Finding lines')); progress(.37, 'Fitting splines'); const R = await call({ op: 'link', peaks, f0, o });
  const REG = opt.split ? [['Bass', 0, 48], ['Low strings', 48, 60], ['Middle', 60, 72], ['Upper', 72, 84], ['Overtones', 84, 140]] : [['Traced lines', 0, 140]], made = [];
  for (const [name, a, b] of REG) {
    const T = R.tracks.filter(x => x.mean >= a && x.mean < b); if (!T.length) continue; const w = T.reduce((s, x) => s + x.w, 0), av = k => T.reduce((s, x) => s + x.w * x[k], 0) / w, L = newLayer('synth', { name: opt.split ? name : src.name + ' lines', reverb: 0, atk: .03, rel: .06, decor: opt.decor ?? .78, src: null, floor: -80, ceil: -14, gamma: 1.5 });
    L.strokes = T.map(x => ({ id: uid(), pts: moved(x.pts, shift) }));
    // the wobble that thinning removed, put back as adjustable distortion
    if (opt.wobble) L.mods = [{ id: uid(), type: 'smooth', target: 'pitch', amount: +(100 * Math.sqrt(av('ep')) * 2).toFixed(1), rate: +clamp(av('zp') * 1.5, .5, 8).toFixed(1), rough: .3, together: 0, delay: 0, follow: 0, seed: 1, on: true }, { id: uid(), type: 'smooth', target: 'loud', amount: +(Math.sqrt(av('ea')) * 2).toFixed(1), rate: +clamp(av('za') * 1.5, .5, 8).toFixed(1), rough: .3, together: 0, delay: 0, follow: 0, seed: 2, on: true }];
    made.push(L);
  }
  if (!made.length) throw Error('Nothing found above this level. Lower the threshold and try again.');
  made.forEach((L, i) => { L.color = ['#ff5d8f', '#ff7a59', '#f9c74f', '#90e06e', '#4cc9f0'][i % 5]; touch(L); });
  if (opt.noise) {
    // Render the lines, compare with the source, and let filtered noise carry the difference.
    const k0 = Math.max(0, Math.floor(t0 * SR / TILE_N)), k1 = Math.ceil(t1 * SR / TILE_N), nk = k1 - k0, get = async (L, ks) => { const o = Array(ks.length); let i = 0, d = 0; await Promise.all(Array.from({ length: 10 }, async () => { while (i < ks.length) { const q = i++, x = await render(L, ks[q], 0); o[q] = x.spec ? boxes(x.spec) : new Float64Array(NB * SUB); d++; } })); return o; }, ks = Array.from({ length: nk }, (_, i) => k0 + i);
    const N = newLayer('synth', { name: opt.split ? 'Bow noise and air' : src.name + ' noise', color: '#8fa8ff', reverb: 0, decor: 1, atk: .02, rel: .05, floor: -88, ceil: -18, opacity: .5, gamma: 1.7 }), cal = newLayer('synth', { id: uid(), atk: .004 });
    cal.strokes = Array.from({ length: NB }, (_, b) => ({ id: 'c' + b, pts: [[-1, bp(b), -30], [TILE_N / SR * NB / 9 + 3, bp(b), -30]], breath: 1, width: BW * 100, pure: true, mute: b % 3 !== 0 }));
    const cg = new Float64Array(NB); for (let g = 0; g < 3; g++) { cal.strokes = cal.strokes.map((s, b) => ({ ...s, mute: b % 3 !== g })); touch(cal); const C = await get(cal, [1, 2, 3]); for (let b = g; b < NB; b += 3) { let q = 0; for (const c of C) for (let i = 0; i < SUB; i++) q += c[b * SUB + i]; cg[b] = q / (3 * SUB) / 1e-3; } } dropLayer(cal.id); // box power per unit noise power
    progress(.45, 'Reading the source'); const ref = await get(src, ks), lines = ks.map(() => new Float64Array(NB * SUB)); for (const L of made) { progress(.5 + .25 * made.indexOf(L) / made.length, 'Hearing what the lines miss'); (await get(L, ks)).forEach((x, i) => { for (let j = 0; j < x.length; j++) lines[i][j] += x[j]; }); }
    // Noise gets what the lines miss, but never more than the floor measured between the notes.
    const step = TILE_N / SR / SUB, cap = ks.map(() => new Float64Array(NB * SUB)), cn = ks.map(() => new Float64Array(SUB));
    noise.forEach((x, f) => { const t = (f0 + f) * TH / SR + shift, q = Math.floor(t / step) - k0 * SUB, i = Math.floor(q / SUB); if (q < 0 || i >= nk) return; const c = q % SUB; cn[i][c]++; for (let b = 0; b < NB; b++) cap[i][b * SUB + c] += x[b]; });
    const pw = ks.map((_, i) => { const o = new Float64Array(NB * SUB); for (let j = 0; j < o.length; j++) o[j] = Math.min(Math.max(ref[i][j] - lines[i][j], ref[i][j] * .02) / cg[j / SUB | 0], cap[i][j] / Math.max(1, cn[i][j % SUB])); return o; });
    progress(.85, 'Adding the noise floor'); for (let b = 0; b < NB; b++) { const q = []; for (let i = 0; i < nk; i++) for (let c = 0; c < SUB; c++) q.push([+(((k0 + i) * SUB + c + .5) * step).toFixed(3), bp(b), +clamp(10 * Math.log10(pw[i][b * SUB + c] + 1e-13), -118, 0).toFixed(1)]); if (Math.max(...q.map(x => x[2])) > -100) N.strokes.push({ id: 'air' + b, pts: E.simplify(q, 1, 1.5), breath: 1, width: BW * 100, pure: true }); }
    N.strokes = N.strokes.map(s => ({ ...s, id: uid() })); touch(N); made.push(N);
  }
  progress(1, 'Done'); S.proj.layers.push(...made); S.lid = made[0].id; S.sel.clear(); if (opt.hide) { src.mute = true; src.visible = false; } commit('auto-trace'); emit('project'); emit('mix'); return { tracks: R.tracks.length, points: made.reduce((s, L) => s + L.strokes.reduce((a, x) => a + x.pts.length, 0), 0) };
}
// How close do the audible drawn layers come to an audio layer? Mean dB error over half-second, two-semitone boxes.
export async function score(src, mixTile) {
  const n = Math.ceil((src._buf.length / SR + src.offset) * SR / TILE_N); let e = 0, m = 0, e2 = 0, m2 = 0, bias = 0; const oct = {};
  let kk = 0; await Promise.all(Array.from({ length: 6 }, async () => { while (kk < n) { const k = kk++, [a, b] = await Promise.all([render(src, k, 0), mixTile(k)]); if (!a.spec || !b.spec) continue; const A = boxes(a.spec), B = boxes(b.spec), mx = 10 * Math.log10(Math.max(...A)); for (let i = 0; i < A.length; i++) { const x = 10 * Math.log10(A[i] + 1e-13), y = 10 * Math.log10(B[i] + 1e-13), d = y - x; if (x > mx - 35) { e += Math.abs(d); m++; const z = oct['C' + (Math.floor(bp(i / SUB | 0) / 12) - 1)] ??= [0, 0]; z[0] += Math.abs(d); z[1]++; } if (x > mx - 60 && x > -110) { e2 += Math.abs(d); bias += d; m2++; } } } }));
  return { loudParts: +(e / m).toFixed(2), everything: +(e2 / m2).toFixed(2), bias: +(bias / m2).toFixed(2), byOctave: Object.fromEntries(Object.entries(oct).map(([k, z]) => [k, +(z[0] / z[1]).toFixed(1)])) };
}
