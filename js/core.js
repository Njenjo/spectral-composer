// Project state, undo, and the tile renderer that keeps audio + spectrograms in step with the splines.
import * as E from './engine.js'; import { initGPU } from './gpu.js';
export { E };
const hs = {}; export const on = (n, f) => (hs[n] ??= []).push(f), emit = (n, a) => (hs[n] || []).forEach(f => f(a));
export const uid = () => Math.random().toString(36).slice(2, 9);
export const clone = o => JSON.parse(JSON.stringify(o)), clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const COLORS = ['#ff7a59', '#4cc9f0', '#f9c74f', '#90e06e', '#c792ea', '#ff5d8f', '#5ee6c5', '#8fa8ff'];
export const S = {
  proj: null, lid: null, sel: new Set(), pts: new Set(), tool: 'draw', view: { t0: 0, t1: 20, y0: 30, y1: 100 }, loop: null, playing: false, pos: 0,
  o: { level: -24, smooth: 40, curve: 'smooth', snap: 'off', brush: 40, strength: 50, tsnap: 'off', hear: true, traceTol: 8, lane: 2, noiseWidthFromBox: true }, gpu: null, busy: 0
};
export function newLayer(type, p = {}) {
  const n = S.proj ? S.proj.layers.length : 0;
  return { id: uid(), name: type === 'audio' ? 'Audio' : 'Drawing ' + (n + 1), type, color: COLORS[n % COLORS.length], visible: true, opacity: 1, cmap: type === 'audio' ? 'ice' : 'tint', blend: 'screen', floor: -85, ceil: -20, gamma: 1.3, lines: true, lineOp: .9,
    mute: false, solo: false, gain: 0, pan: 0, lowcut: 20, highcut: 20000, reverb: type === 'audio' ? 0 : .15, offset: 0, src: null,
    voices: 1, detune: 10, spread: .5, decor: .3, harm: { count: 1, tilt: -9, odd: 0, inharm: 0, bars: Array(24).fill(0) }, dyn: 0, breath: 0, width: 60, atk: .04, rel: .15, mess: 1, mods: [], fp: null, fpn: 0, life: 1, strokes: [], ...p };
}
export const newProject = () => ({ v: 1, name: 'Untitled', dur: 30, layers: [], master: { gain: 0, size: 2.6, damp: .5 }, key: { root: 4, scale: 'minor' }, grid: { bpm: 60, off: 0, div: 1 }, focus: 0 });
export const layer = (id = S.lid) => S.proj.layers.find(l => l.id === id);
const maps = new WeakMap(); export const smap = L => { let m = maps.get(L.strokes); if (!m) maps.set(L.strokes, m = new Map(L.strokes.map(s => [s.id, s]))); return m; };
export const selStrokes = () => { const L = layer(); if (!L) return []; const m = smap(L); return [...S.sel].map(i => m.get(i)).filter(Boolean); };
export function putStrokes(L, list) { const m = new Map(list.map(s => [s.id, s])); const a = L.strokes.map(s => { const r = m.get(s.id); if (r) m.delete(s.id); return r || s; }); L.strokes = a.concat([...m.values()]); touch(L); }
export function delStrokes(L, ids) { L.strokes = L.strokes.filter(s => !ids.has(s.id)); for (const i of ids) S.sel.delete(i); S.pts.clear(); touch(L); }
export const cleanPts = p => { p = p.slice().sort((a, b) => a[0] - b[0]); const o = []; for (const q of p) { if (o.length && q[0] - o[o.length - 1][0] < .002) continue; o.push(q); } if (o.length === 1) o.push([o[0][0] + .05, ...o[0].slice(1)]); return o; };

/* ---------- undo ---------- */
const H = { past: [], future: [], now: null };
const strip = L => { const o = {}; for (const k in L) if (k[0] !== '_') o[k] = k === 'strokes' ? L.strokes : (typeof L[k] === 'object' && L[k] ? clone(L[k]) : L[k]); return o; };
const snap = () => ({ layers: S.proj.layers.map(strip), rest: clone({ ...S.proj, layers: 0 }), lid: S.lid });
export function commit(label) { if (H.now) { H.past.push(H.now); if (H.past.length > 150) H.past.shift(); } H.now = snap(); H.now.label = label; H.future = []; S.dirty = true; emit('history'); }
function restore(h) {
  const old = new Map(S.proj.layers.map(l => [l.id, l])); const c = { ...h.rest };
  c.layers = h.layers.map(x => { const o = old.get(x.id), n = strip(x); if (!o) return n; for (const k in o) if (k[0] !== '_') delete o[k]; return Object.assign(o, n); });
  for (const [id, l] of old) if (!c.layers.includes(l)) dropLayer(id); S.proj = c; if (!layer(h.lid)) S.lid = c.layers[0]?.id; else S.lid = h.lid; S.sel.clear(); S.pts.clear();
  c.layers.forEach(l => { if (l.type === 'audio' && !l._buf && bufs.has(l.src)) l._buf = bufs.get(l.src); touch(l); }); emit('project'); emit('mix');
}
export function undo() { if (!H.past.length) return; H.future.push(H.now); H.now = H.past.pop(); restore(H.now); emit('history'); }
export function redo() { if (!H.future.length) return; H.past.push(H.now); H.now = H.future.pop(); restore(H.now); emit('history'); }
export const canUndo = () => H.past.length > 0, canRedo = () => H.future.length > 0;

/* ---------- workers ---------- */
const NW = clamp((navigator.hardwareConcurrency || 8) - 3, 2, 9), W = [], load = [], cb = new Map(); let job = 0;
for (let i = 0; i < NW; i++) { const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); W.push(w); load.push(0); w.onmessage = ({ data: d }) => { const c = cb.get(d.job); if (d.err) console.error(d.err); if (!c) return; cb.delete(d.job); load[i]--; c(d); }; }
const all = m => W.forEach(w => w.postMessage(m));
export function call(m, tr) { let i = 0; for (let k = 1; k < NW; k++) if (load[k] < load[i]) i = k; load[i]++; return new Promise(f => { m.job = ++job; cb.set(job, f); W[i].postMessage(m, tr || []); }); }
export const workers = NW;

const PK = ['id', 'voices', 'detune', 'spread', 'decor', 'harm', 'dyn', 'breath', 'width', 'atk', 'rel', 'mess', 'mods', 'fp', 'fpn', 'life'];
// Instrument footprints are loaded once, when a layer first needs one.
export const ranges = {}; const fps = {};
const useFp = (n, data) => { const p = (data.a || data.singers.flatMap(s => s.c)).map(a => a.p); ranges[n] = [Math.min(...p), Math.max(...p)]; E.setFootprint(n, data); all({ op: 'fp', name: n, data }); return data; };
export const needFp = n => fps[n] ??= fetch(`${n.startsWith('my-') ? 'instruments' : 'footprints'}/${encodeURIComponent(n)}.json`).then(r => { if (!r.ok) throw Error('Missing instrument: ' + n); return r.json(); }).then(data => useFp(n, data)).catch(e => { delete fps[n]; throw e; });
// Instruments you made: files in instruments/, known by an id that stays the same when they are renamed.
export let own = []; export async function loadOwn() { try { own = (await (await fetch('/api/list')).json()).instruments || []; } catch { own = []; } }
export const isInstrument = d => !!d && ['sus', 'struck', 'bell', 'bellsus'].includes(d.kind) && Array.isArray(d.t) && Array.isArray(d.a) && d.a.length > 0 && d.a.every(n => Number.isFinite(n.p) && n.F > 3 && n.F <= d.t.length && n.K > 0 && [n.H, n.N, n.C].every(s => typeof s === 'string'));
export async function saveOwn(id, data) {
  id ??= 'my-' + (data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'sound') + '-' + uid().slice(0, 5); await saveFile('instruments', id + '.json', JSON.stringify(data)); fps[id] = Promise.resolve(useFp(id, data)); await loadOwn();
  for (const L of S.proj?.layers || []) if (L.fp === id) { L._all = (L._all || 0) + 1; touch(L); } return id;
}
export async function deleteOwn(id) { const r = await fetch('/api/delete/instruments/' + encodeURIComponent(id + '.json'), { method: 'POST', headers: { 'X-Spectral': '1' } }); if (!r.ok) throw Error('Could not delete it (' + r.status + ')'); delete fps[id]; await loadOwn(); }
export const bufs = new Map(); // decoded audio by source path
// Call after any change to a layer: works out what changed, tells the workers, marks affected tiles.
export function touch(L) {
  L._all ??= 1; L._rev ??= {}; L._sent ??= new Map();
  if (L.type === 'audio') { const k = L.offset + '|' + L.src; if (k !== L._k) { L._k = k; L._all++; } emit('dirty'); return; }
  const P = {}; for (const k of PK) P[k] = L[k]; const pj = JSON.stringify(P); if (pj !== L._pj) { L._pj = pj; L._all++; all({ op: 'layer', layer: JSON.parse(pj) }); }
  const mark = s => { const a = Math.floor((s.pts[0][0] - .4) * E.SR / E.TILE_N - .19), b = Math.floor((E.strokeEnd(L, s) + .4) * E.SR / E.TILE_N + .19); for (let k = Math.max(0, a); k <= b; k++) L._rev[k] = (L._rev[k] || 0) + 1; };
  if (L._arr !== L.strokes) {
    const m = smap(L), up = [], del = []; for (const [i, s] of L._sent) { const n = m.get(i); if (n !== s) { mark(s); if (!n) { del.push(i); L._sent.delete(i); } } }
    for (const s of L.strokes) if (L._sent.get(s.id) !== s) { mark(s); up.push(s); L._sent.set(s.id, s); }
    if (up.length || del.length) all({ op: 'strokes', id: L.id, up, del }); L._arr = L.strokes;
  }
  emit('dirty'); pump();
}
export function dropLayer(id) { all({ op: 'drop', id }); for (const [k, e] of T) if (e.id === id) { emit('freetile', e); T.delete(k); } }

/* ---------- tiles ---------- */
export const T = new Map(); let clock = 0; const KEEP = 420;
export const tile = (L, k) => { const key = L.id + ':' + k; let e = T.get(key); if (!e) T.set(key, e = { id: L.id, k, rev: -1, l: null, r: null, spec: null, tex: null, empty: false, used: 0 }); e.used = ++clock; return e; };
export const revOf = (L, k) => (L._all || 0) + (L._rev?.[k] || 0);
export const nTiles = () => Math.ceil(S.proj.dur * E.SR / E.TILE_N);
export const pcmSlice = (b, ch, start, n) => { const d = b.getChannelData(Math.min(ch, b.numberOfChannels - 1)), o = new Float32Array(n), a = Math.max(0, start), z = Math.min(d.length, start + n); if (z > a) o.set(d.subarray(a, z), a - start); return o; };
const PADN = E.TILE_N + 2 * E.MARGIN;
export async function render(L, k, focus = S.proj.focus) { // -> {l,r,spec} or {empty}
  const g = S.gpu && !S.gpu.lost ? S.gpu : null;
  if (L.type === 'audio') {
    if (!L._buf) return { empty: true }; const s0 = k * E.TILE_N - E.MARGIN - Math.round(L.offset * E.SR); if (s0 > L._buf.length || s0 + PADN < 0) return { empty: true };
    const l = pcmSlice(L._buf, 0, s0, PADN), r = pcmSlice(L._buf, 1, s0, PADN); return g ? g.tile({ n: 0, nl: l, nr: r }, focus) : call({ op: 'tile', l, r, k, focus }, [l.buffer, r.buffer]);
  }
  const P = await call({ op: 'tile', id: L.id, k, focus, gpu: !!g }); if (P.empty || P.gone || P.err || !g) return P; return g.tile(P, focus);
}
let inflight = 0, wantAudio = () => []; export const setWantAudio = f => wantAudio = f;
function start(L, k) {
  const e = tile(L, k); if (e.busy) return; const rev = revOf(L, k); e.busy = true; inflight++; S.busy = inflight;
  render(L, k).then(R => { e.busy = false; e.rev = rev; if (R.err) return; e.empty = !!R.empty; e.l = R.l || null; e.r = R.r || null; e.spec = R.spec || null; e.fresh = true; emit('tile', e); }).catch(x => { console.error(x); e.busy = false; e.rev = rev; }).finally(() => { inflight--; S.busy = inflight; pump(); emit('dirty'); });
}
export const audible = L => !L.mute && (L.solo || !S.proj.layers.some(x => x.solo));
export const stale = (L, k, audio) => { const e = T.get(L.id + ':' + k); return !e || (!e.busy && (e.rev !== revOf(L, k) || (audio && !e.empty && !e.l))); };
export function pump() {
  if (!S.proj || S.hold) return; const lim = NW + 3; if (inflight >= lim) return;
  for (const [L, k] of wantAudio()) { if (stale(L, k, true)) start(L, k); if (inflight >= lim) return; }
  const n = nTiles(), a = clamp(Math.floor(S.view.t0 * E.SR / E.TILE_N), 0, n), b = clamp(Math.ceil(S.view.t1 * E.SR / E.TILE_N), 0, n), Ls = S.proj.layers.filter(l => l.visible).sort((x, y) => (y.id === S.lid) - (x.id === S.lid));
  for (const L of Ls) for (let k = a; k < b; k++) { if (stale(L, k)) start(L, k); if (inflight >= lim) return; }
  for (const L of Ls) for (let k = 0; k < n; k++) { if (stale(L, k)) start(L, k); if (inflight >= lim) return; }
  let c = 0; for (const e of T.values()) if (e.l) c++; if (c > KEEP) { const v = [...T.values()].filter(e => e.l).sort((x, y) => x.used - y.used); for (let i = 0; i < c - KEEP; i++) v[i].l = v[i].r = null; }
}
export const refocus = () => { S.proj.layers.forEach(l => l._all = (l._all || 0) + 1); pump(); emit('dirty'); };

on('project', () => pump());

/* ---------- files ---------- */
export const toast = (m, bad) => emit('toast', { m, bad });
export async function saveFile(dir, name, blob) { const r = await fetch(`/api/save/${dir}/${encodeURIComponent(name)}`, { method: 'POST', headers: { 'X-Spectral': '1' }, body: blob }); if (!r.ok) throw Error('Could not write ' + name + ' (' + r.status + ')'); return (await r.json()).path; }
export const safeName = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'Untitled';
export const projectJSON = () => JSON.stringify({ ...S.proj, layers: S.proj.layers.map(strip) }, (k, v) => typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v);
let dctx; export const decode = ab => (dctx ??= new OfflineAudioContext(2, E.SR, E.SR)).decodeAudioData(ab);
export async function loadBuf(src) { if (!bufs.has(src)) { const r = await fetch(src.split('/').map(encodeURIComponent).join('/')); if (!r.ok) throw Error('Missing audio file: ' + src); bufs.set(src, await decode(await r.arrayBuffer())); } return bufs.get(src); }
export async function openProject(p) {
  if (!p || p.v !== 1 || !Array.isArray(p.layers)) throw Error('This is not a Spectral Composer project'); emit('stop');
  if (S.proj) S.proj.layers.forEach(l => dropLayer(l.id)); const d = newProject(); S.proj = { ...d, ...p, master: { ...d.master, ...p.master }, grid: { ...d.grid, ...p.grid }, key: { ...d.key, ...p.key } };
  S.proj.layers = p.layers.map(l => { const n = { ...newLayer(l.type), ...l }; n.harm = { ...newLayer('synth').harm, ...l.harm }; return n; });
  for (const l of S.proj.layers) if (l.type === 'audio' && l.src) try { l._buf = await loadBuf(l.src); } catch (e) { toast(e.message, true); }
  for (const l of S.proj.layers) if (l.fp) try { await needFp(l.fp); } catch (e) { toast(e.message, true); }
  S.lid = (S.proj.layers.find(l => l.type === 'synth') || S.proj.layers[0])?.id; S.sel.clear(); S.pts.clear(); S.loop = null; S.pos = 0; H.past = []; H.future = []; H.now = null;
  S.proj.layers.forEach(touch); commit('open'); S.dirty = false; emit('project'); emit('mix'); emit('fit');
}
export async function boot() { try { S.gpu = await initGPU(); } catch (e) { console.warn('GPU off:', e); S.gpu = null; } emit('gpu'); }
