// Playback: rendered tiles are scheduled back to back per layer, through live gain/pan/filter/reverb nodes.
import { S, E, T, audible, tile, revOf, render, pump, setWantAudio, on, emit, nTiles, clamp } from './core.js';
let ctx = null, G = null, P = null, timer = 0;
const TD = E.TILE_N / E.SR, db = E.db2a;
function impulse(c, m) { // room: noise tail, highs die sooner with more damping
  const n = Math.max(1, Math.round(m.size * E.SR)), b = c.createBuffer(2, n, E.SR); for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); let y = 0, e = 0; for (let i = 0; i < n; i++) { const t = i / n, a = clamp(1 - m.damp * (.25 + t * .72), .03, 1), x = Math.random() * 2 - 1; y += a * (x - y); d[i] = y * Math.exp(-6.9 * t) * Math.min(1, i / 700) / Math.sqrt(a); e += d[i] * d[i]; } const g = 1 / Math.sqrt(e); for (let i = 0; i < n; i++) d[i] *= g; } return b;
}
function chain(c, L, dest) { const i = c.createGain(), hp = c.createBiquadFilter(), lp = c.createBiquadFilter(), pan = c.createStereoPanner(), g = c.createGain(); hp.type = 'highpass'; lp.type = 'lowpass'; hp.Q.value = lp.Q.value = -3; i.connect(hp).connect(lp).connect(pan).connect(g).connect(dest); const N = { i, hp, lp, pan, g }; setChain(N, L); return N; }
function setChain(N, L) { N.hp.frequency.value = L.lowcut; N.lp.frequency.value = Math.min(21500, L.highcut); N.pan.pan.value = L.pan; N.g.gain.value = db(L.gain); }
function graph() {
  G = { m: ctx.createGain(), rv: ctx.createConvolver(), an: ctx.createAnalyser(), L: new Map() }; G.rv.normalize = false; G.an.fftSize = 2048; G.rv.connect(G.m); G.m.connect(G.an).connect(ctx.destination); G.rk = '';
}
export function applyMix() {
  if (!ctx) return; const m = S.proj.master; G.m.gain.value = db(m.gain); const rk = m.size + '|' + m.damp; if (rk !== G.rk) { G.rk = rk; G.rv.buffer = impulse(ctx, m); }
  const ids = new Set(); for (const L of S.proj.layers) { ids.add(L.id); let n = G.L.get(L.id); if (!n) { n = chain(ctx, L, G.m); n.send = ctx.createGain(); n.g.connect(n.send).connect(G.rv); n.gate = n.i; n.src = new Map(); G.L.set(L.id, n); } setChain(n, L); n.i.gain.setTargetAtTime(audible(L) ? 1 : 0, ctx.currentTime, .012); n.send.gain.value = L.reverb; }
  for (const [id, n] of G.L) if (!ids.has(id)) { n.g.disconnect(); n.send.disconnect(); n.src.forEach(s => s.n.stop()); G.L.delete(id); }
}
const ensure = async () => { if (!ctx) { ctx = new AudioContext({ sampleRate: E.SR, latencyHint: 'interactive' }); graph(); } if (ctx.state !== 'running') await ctx.resume(); applyMix(); };
export const now = () => P ? Math.max(P.t0, P.t0 + ctx.currentTime - P.at - (ctx.outputLatency || 0)) : S.pos;
function playBuf(n, key, buf, startT, rev) { // startT: project time of buffer start
  const c = ctx.currentTime, at = P.at + startT - P.t0, old = n.src.get(key), t = Math.max(c + .015, at), off = t - at; if (off >= buf.duration) return;
  const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = buf; s.connect(g).connect(n.i); const mid = off > 0; if (mid) { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + .012); }
  s.start(t, off); if (old) { old.g.gain.setValueAtTime(1, t); old.g.gain.linearRampToValueAtTime(0, t + .012); old.n.stop(t + .02); } n.src.set(key, { n: s, g, rev });
}
function sched() {
  if (!P) return; const t = P.t0 + ctx.currentTime - P.at, end = S.loop ? S.loop[1] : S.proj.dur;
  if (t >= end) { if (S.loop) return play(S.loop[0]); return stop(true); }
  for (const L of S.proj.layers) {
    const n = G.L.get(L.id); if (!n || !audible(L)) continue;
    if (L.type === 'audio') { if (L._buf && n.src.get('a')?.rev !== L._k) playBuf(n, 'a', L._buf, L.offset, L._k); continue; }
    const k0 = Math.max(0, Math.floor(t / TD)), k1 = Math.min(nTiles(), Math.ceil((t + 1.6) / TD) + 0);
    for (let k = k0; k < k1; k++) {
      const e = tile(L, k), o = n.src.get(k); if (e.rev < 0) continue;
      if (e.empty) { if (o) { o.g.gain.setTargetAtTime(0, ctx.currentTime, .01); n.src.delete(k); } continue; }
      if (!e.l || o?.rev === e.rev) continue; const b = ctx.createBuffer(2, E.TILE_N, E.SR); b.copyToChannel(e.l, 0); b.copyToChannel(e.r, 1); playBuf(n, k, b, k * TD, e.rev);
    }
  }
  pump();
}
setWantAudio(() => { const o = []; if (!S.proj) return o; const t = P ? P.t0 + ctx.currentTime - P.at : S.pos, a = Math.max(0, Math.floor(t / TD)), b = Math.min(nTiles(), a + (P ? 5 : 2)); for (let k = a; k < b; k++) for (const L of S.proj.layers) if (L.type === 'synth' && audible(L)) o.push([L, k]); return o; });
const kill = () => G?.L.forEach(n => { n.src.forEach(s => { try { s.g.gain.setTargetAtTime(0, ctx.currentTime, .006); s.n.stop(ctx.currentTime + .05); } catch { } }); n.src.clear(); });
export async function play(from = S.pos) { await ensure(); kill(); clearInterval(timer); if (from >= S.proj.dur - .05) from = 0; P = { t0: from, at: ctx.currentTime + .09 }; S.playing = true; timer = setInterval(sched, 50); pump(); sched(); emit('transport'); }
export function stop(end) { if (!P) return; const t = now(); kill(); clearInterval(timer); P = null; S.playing = false; S.pos = end ? 0 : t; emit('transport'); }
export const toggle = () => P ? stop() : play();
export function seek(t) { S.pos = clamp(t, 0, S.proj.dur); if (P) play(S.pos); emit('transport'); }
let au = null; export const hushAudition = () => { if (au) { au.g.gain.setTargetAtTime(0, ctx.currentTime, .01); au.s.stop(ctx.currentTime + .08); au = null; } };
export async function audition(l, r) { stop(); await ensure(); hushAudition(); const b = ctx.createBuffer(2, l.length, E.SR), s = ctx.createBufferSource(), g = ctx.createGain(); b.copyToChannel(l, 0); b.copyToChannel(r, 1); s.buffer = b; s.connect(g).connect(ctx.destination); s.start(); const me = au = { s, g }; s.onended = () => { if (au === me) au = null; }; } // a short sound outside the project
let bz = null; export async function beep(p, level = -24) { // hear the pitch under the cursor
  if (!S.o.hear) return; await ensure(); const f = E.p2f(p), c = ctx.currentTime; if (!bz) { const o = ctx.createOscillator(), g = ctx.createGain(); g.gain.value = 0; o.connect(g).connect(ctx.destination); o.start(); bz = { o, g }; bz.o.frequency.value = f; } bz.o.frequency.setTargetAtTime(f, c, .012); bz.g.gain.setTargetAtTime(db(Math.min(-14, level + 4)), c, .015);
}
export const hush = () => bz?.g.gain.setTargetAtTime(0, ctx.currentTime, .03);
const pk = new Float32Array(2048); export const peak = () => { if (!P) return 0; G.an.getFloatTimeDomainData(pk); let m = 0; for (const v of pk) m = Math.max(m, Math.abs(v)); return m; };
on('mix', applyMix); on('stop', () => stop()); on('layerbuf', () => P && sched());

export async function mixdown(progress, layers = S.proj.layers.filter(audible), t0 = 0, t1 = S.proj.dur, dry1 = false) {
  const n = Math.round((t1 - t0) * E.SR), tail = dry1 ? 0 : Math.round(S.proj.master.size * E.SR * .7), N = n + tail, dry = [new Float32Array(N), new Float32Array(N)], wet = [new Float32Array(N), new Float32Array(N)]; let done = 0;
  const k0 = Math.floor(t0 / TD), k1 = Math.ceil(t1 / TD), tot = layers.length * (k1 - k0);
  for (const L of layers) {
    const oc = new OfflineAudioContext(2, N, E.SR), c = chain(oc, L, oc.destination);
    const add = (buf, t, off = 0) => { const s = oc.createBufferSource(); s.buffer = buf; s.connect(c.i); const at = t - t0; at >= 0 ? s.start(at) : -at < buf.duration && s.start(0, -at); };
    if (L.type === 'audio') { if (L._buf) add(L._buf, L.offset); done += k1 - k0; }
    else { let k = k0; const run = async () => { while (k < k1) { const q = k++, e = T.get(L.id + ':' + q); let R = e && e.rev === revOf(L, q) && (e.empty || e.l) ? e : await render(L, q); if (R.l) { const b = oc.createBuffer(2, E.TILE_N, E.SR); b.copyToChannel(R.l, 0); b.copyToChannel(R.r, 1); add(b, q * TD); } progress?.(++done / tot); } }; await Promise.all(Array.from({ length: 10 }, run)); }
    const R = await oc.startRendering(); for (let ch = 0; ch < 2; ch++) { const d = R.getChannelData(ch), D = dry[ch], X = wet[ch], rv = L.reverb; for (let i = 0; i < N; i++) { D[i] += d[i]; if (rv) X[i] += d[i] * rv; } }
  }
  if (dry1) return { l: dry[0], r: dry[1] };
  const oc = new OfflineAudioContext(2, N, E.SR), m = oc.createGain(), rv = oc.createConvolver(); rv.normalize = false; rv.buffer = impulse(oc, S.proj.master); m.gain.value = db(S.proj.master.gain); m.connect(oc.destination); rv.connect(m);
  for (const [A, d] of [[dry, m], [wet, rv]]) { const b = oc.createBuffer(2, N, E.SR); b.copyToChannel(A[0], 0); b.copyToChannel(A[1], 1); const s = oc.createBufferSource(); s.buffer = b; s.connect(d); s.start(); }
  const R = await oc.startRendering(); return { l: R.getChannelData(0), r: R.getChannelData(1) };
}
export function wav({ l, r }, bits = 24) { // 24-bit PCM, or 32-bit float
  const n = l.length, B = bits / 8, ab = new ArrayBuffer(44 + n * 2 * B), v = new DataView(ab), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0))); w(0, 'RIFF'); v.setUint32(4, 36 + n * 2 * B, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, 2, true); v.setUint32(24, E.SR, true); v.setUint32(28, E.SR * 2 * B, true); v.setUint16(32, 2 * B, true); v.setUint16(34, bits, true); w(36, 'data'); v.setUint32(40, n * 2 * B, true);
  let o = 44; for (let i = 0; i < n; i++) for (const c of [l, r]) { if (bits === 32) { v.setFloat32(o, c[i], true); o += 4; } else { const q = Math.round(clamp(c[i], -1, 1) * 8388607); v.setUint16(o, q & 65535, true); v.setUint8(o + 2, q >> 16 & 255); o += 3; } } return new Blob([ab], { type: 'audio/wav' });
}
