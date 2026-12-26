import * as E from './engine.js'; import * as M from './measure.js';
const layers = new Map();
const f32 = (a, x) => a || new Float32Array(x);
onmessage = ({ data: m }) => {
  try {
    if (m.op === 'layer') { const l = layers.get(m.layer.id); layers.set(m.layer.id, { p: m.layer, s: l ? l.s : new Map() }); return; }
    if (m.op === 'strokes') { const l = layers.get(m.id); if (m.reset) l.s.clear(); for (const s of m.up || []) l.s.set(s.id, s); for (const d of m.del || []) l.s.delete(d); return; }
    if (m.op === 'fp') { E.setFootprint(m.name, m.data); return; }
    if (m.op === 'drop') { layers.delete(m.id); return; }
    const out = { job: m.job }, tr = [];
    if (m.op === 'tile') {
      const s0 = m.k * E.TILE_N - E.MARGIN, s1 = (m.k + 1) * E.TILE_N + E.MARGIN, N = s1 - s0; let l, r;
      if (m.l) { l = m.l; r = m.r; if (m.gpu) { Object.assign(out, { nl: l, nr: r, n: 0 }); postMessage(out, [l.buffer, r.buffer]); return; } }
      else {
        const L = layers.get(m.id); if (!L) { out.gone = true; postMessage(out); return; }
        const a = s0 / E.SR, b = s1 / E.SR, list = []; for (const s of L.s.values()) if (s.pts[0][0] < b && E.strokeEnd(L.p, s) > a) list.push(s);
        if (!list.length) { out.empty = true; postMessage(out); return; }
        const P = E.buildPartials(L.p, list, s0, s1);
        if (m.gpu) { Object.assign(out, P); tr.push(P.seg.buffer, P.idx.buffer); if (P.nl) tr.push(P.nl.buffer, P.nr.buffer); postMessage(out, tr); return; }
        ({ l, r } = E.synth(P, N));
      }
      out.spec = E.specTile(l, r, m.focus); tr.push(out.spec.buffer); out.l = l.slice(E.MARGIN, E.MARGIN + E.TILE_N); out.r = r.slice(E.MARGIN, E.MARGIN + E.TILE_N); tr.push(out.l.buffer, out.r.buffer);
    } else if (m.op === 'peaks') { const R = E.tracePeaks(m.l, m.r, m.off, m.f0, m.f1, m.o); Object.assign(out, R); tr.push(R.noise.buffer); }
    else if (m.op === 'track') { Object.assign(out, M.track(m.y, m.a, m.b, m.off)); tr.push(out.P.buffer, out.A.buffer, out.L.buffer); }
    else if (m.op === 'notes') out.notes = M.findNotes(m.x, m.tr);
    else if (m.op === 'kind') out.kind = M.kindOf(m.l, m.r, m.p);
    else if (m.op === 'measure') out.note = M.measure(m.l, m.r, m.p, m.kind, m.loud, m.bg, m.clean);
    else if (m.op === 'link') { out.tracks = E.linkTracks(m.peaks, m.f0, m.o); }
    postMessage(out, tr);
  } catch (e) { postMessage({ job: m.job, err: String(e && e.stack || e) }); }
};
