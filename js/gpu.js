// WebGPU: oscillator bank + multi-resolution spectrogram for one tile at a time.
import { CTL, TILE_N, MARGIN, COLS, NROWS, HOP, SR, P0, ROWS_PER, bandsFor } from './engine.js';
const N = TILE_N + 2 * MARGIN, F = N / CTL, MAXFFT = 86 * 32768;
const SYN = `
struct S{ph:f32,f0:f32,f1:f32,a0:f32,a1:f32,gl:f32,gr:f32,dr:f32}
@group(0)@binding(0) var<storage,read> seg:array<S>;
@group(0)@binding(1) var<storage,read> idx:array<u32>;
@group(0)@binding(2) var<storage,read> pcm:array<f32>;
@group(0)@binding(3) var<storage,read_write> out:array<vec2f>;
const W=6.283185307;
@compute @workgroup_size(${CTL}) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_id) q:vec3u){
  let k=f32(q.x); let i=g.x*${CTL}u+q.x; var v=vec2f(pcm[i],pcm[i+${N}u]);
  for(var j=idx[g.x];j<idx[g.x+1u];j++){ let s=seg[j];
    let c=fract(s.ph+fract(s.f0*k)+(s.f1-s.f0)*k*k*${1 / (2 * CTL)}); let a=mix(s.a0,s.a1,k*${1 / CTL});
    v+=a*vec2f(s.gl*sin(W*c),s.gr*sin(W*fract(c+s.dr))); }
  out[i]=v; }`;
const FFT = `
struct U{n:u32,ns:u32,cols:u32,hop:u32,r0:u32,r1:u32,step:u32,pad:u32}
@group(0)@binding(0) var<uniform> u:U;
@group(0)@binding(1) var<storage,read> a:array<vec2f>;
@group(0)@binding(2) var<storage,read_write> b:array<vec2f>;
const PI=3.14159265359;
@compute @workgroup_size(64) fn window(@builtin(global_invocation_id) g:vec3u,@builtin(num_workgroups) nw:vec3u){
  let i=g.x+g.y*nw.x*64u; if(i>=u.n*u.cols){return;} let c=i/u.n; let k=i%u.n;
  let w=.5-.5*cos(2.*PI*(f32(k)+.5)/f32(u.n)); b[i]=a[${MARGIN}u+c*u.hop+u.hop/2u-u.n/2u+k]*w; }
@compute @workgroup_size(64) fn stage(@builtin(global_invocation_id) g:vec3u,@builtin(num_workgroups) nw:vec3u){
  let i=g.x+g.y*nw.x*64u; let h=u.n/2u; if(i>=h*u.cols){return;} let o=(i/h)*u.n; let j=i%h; let k=j%u.ns;
  let an=-PI*f32(k)/f32(u.ns); let t=vec2f(cos(an),sin(an)); let x=a[o+j]; let y0=a[o+j+h]; let y=vec2f(y0.x*t.x-y0.y*t.y,y0.x*t.y+y0.y*t.x);
  let d=o+(j/u.ns)*2u*u.ns+k; b[d]=x+y; b[d+u.ns]=x-y; }`;
const MAPR = `
struct U{n:u32,ns:u32,cols:u32,hop:u32,r0:u32,r1:u32,step:u32,pad:u32}
@group(0)@binding(0) var<uniform> u:U;
@group(0)@binding(1) var<storage,read> a:array<vec2f>;
@group(0)@binding(2) var<storage,read_write> sp:array<u32>;
fn pw(o:u32,k:u32)->f32{ let m=(u.n-k)&(u.n-1u); let x=a[o+k]; let y=a[o+m]; return (dot(x,x)+dot(y,y))*4./(f32(u.n)*f32(u.n)); }
fn bin(p:f32)->f32{ return 440.*exp2((p-69.)/12.)*f32(u.n)/${SR}.; }
fn val(row:u32,col:u32)->u32{
  let o=(col/u.step)*u.n; let p=${P0}.+(f32(row)+.5)/${ROWS_PER}.; let H=u.n/2u; let k=bin(p); if(k>f32(H)-1.){return 0u;}
  let k0=u32(ceil(bin(p-${.5 / ROWS_PER}))); let k1=min(H,u32(floor(bin(p+${.5 / ROWS_PER})))); let i=u32(k); let t=k-f32(i);
  var v=mix(log(pw(o,i)+1e-13),log(pw(o,i+1u)+1e-13),t); var m=0.; for(var j=k0;j<=k1;j++){ m=max(m,pw(o,j)); } if(m>0.){ v=max(v,log(m+1e-13)); }
  return u32(clamp((4.342944819*v+120.)/120.*255.,0.,255.)); }
@compute @workgroup_size(43) fn main(@builtin(global_invocation_id) g:vec3u){ // one u32 = 4 columns
  let row=u.r0+g.y; if(row>=u.r1){return;} let c=g.x*4u; sp[row*${COLS / 4}u+g.x]=val(row,c)|(val(row,c+1u)<<8u)|(val(row,c+2u)<<16u)|(val(row,c+3u)<<24u); }`;
export async function initGPU() {
  if (!navigator.gpu) return null;
  const ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!ad) return null;
  const dev = await ad.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: Math.min(ad.limits.maxStorageBufferBindingSize, 1 << 29), maxBufferSize: Math.min(ad.limits.maxBufferSize, 1 << 29) } });
  const B = GPUBufferUsage, buf = (size, usage) => dev.createBuffer({ size, usage }), mod = c => dev.createShaderModule({ code: c });
  const mSyn = mod(SYN), mF = mod(FFT), mM = mod(MAPR); for (const m of [mSyn, mF, mM]) { const e = (await m.getCompilationInfo()).messages.filter(x => x.type === 'error'); if (e.length) throw Error(e.map(x => x.lineNum + ': ' + x.message).join('\n')); }
  const pipe = (module, entryPoint, layout = 'auto') => dev.createComputePipeline({ layout, compute: { module, entryPoint } });
  const ro = { type: 'read-only-storage' }, bgl = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: 4, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } }, { binding: 1, visibility: 4, buffer: ro }, { binding: 2, visibility: 4, buffer: { type: 'storage' } }] }), lay = dev.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const pS = pipe(mSyn, 'main'), pW = pipe(mF, 'window', lay), pF = pipe(mF, 'stage', lay), pM = pipe(mM, 'main', lay);
  let segB = buf(1 << 20, B.STORAGE | B.COPY_DST); const idxB = buf((F + 1) * 4, B.STORAGE | B.COPY_DST), pcmB = buf(N * 8, B.STORAGE | B.COPY_DST), outB = buf(N * 8, B.STORAGE | B.COPY_SRC);
  const x = buf(MAXFFT * 8, B.STORAGE), y = buf(MAXFFT * 8, B.STORAGE), spB = buf(NROWS * COLS, B.STORAGE | B.COPY_SRC), uni = buf(256 * 64 * 3, B.UNIFORM | B.COPY_DST);
  const bg = (a, b) => dev.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: uni, size: 32 } }, { binding: 1, resource: { buffer: a } }, { binding: 2, resource: { buffer: b } }] });
  const gIn = bg(outB, x), gXY = bg(x, y), gYX = bg(y, x), gXS = bg(x, spB), gYS = bg(y, spB), plan = {}; let off = 0;
  for (const fo of [-1, 0, 1]) plan[fo] = bandsFor(fo).map(b => {
    const st = Math.log2(b.N), cols = COLS * HOP / b.hop, o0 = off; for (let s = 0; s <= st; s++) { dev.queue.writeBuffer(uni, off * 256, new Uint32Array([b.N, 1 << s, cols, b.hop, b.r0, b.r1, b.hop / HOP, 0])); off++; } return { ...b, st, cols, o0 };
  });
  const zero = new Float32Array(N * 2), pool = []; let sBG = null, chain = Promise.resolve(), lost = false; dev.lost.then(() => lost = true);
  const synBG = () => dev.createBindGroup({ layout: pS.getBindGroupLayout(0), entries: [segB, idxB, pcmB, outB].map((b, i) => ({ binding: i, resource: { buffer: b } })) });
  const wg = (p, inv) => { const n = Math.ceil(inv / 64), w = Math.min(n, 32768); p.dispatchWorkgroups(w, Math.ceil(n / w)); };
  function tile(P, focus) {
    if (P.n * 32 > segB.size) { segB.destroy(); segB = buf(Math.ceil(P.n * 48 / 32) * 32, B.STORAGE | B.COPY_DST); sBG = null; } sBG ??= synBG();
    if (P.n) dev.queue.writeBuffer(segB, 0, P.seg, 0, P.n * 8); dev.queue.writeBuffer(idxB, 0, P.idx || new Uint32Array(F + 1));
    if (P.nl) { dev.queue.writeBuffer(pcmB, 0, P.nl); dev.queue.writeBuffer(pcmB, N * 4, P.nr); } else dev.queue.writeBuffer(pcmB, 0, zero);
    const e = dev.createCommandEncoder(), p = e.beginComputePass(); p.setPipeline(pS); p.setBindGroup(0, sBG); p.dispatchWorkgroups(F);
    for (const b of plan[focus]) {
      p.setPipeline(pW); p.setBindGroup(0, gIn, [b.o0 * 256]); wg(p, b.N * b.cols); p.setPipeline(pF);
      for (let s = 0; s < b.st; s++) { p.setBindGroup(0, s % 2 ? gYX : gXY, [(b.o0 + s) * 256]); wg(p, b.N / 2 * b.cols); }
      p.setPipeline(pM); p.setBindGroup(0, b.st % 2 ? gYS : gXS, [b.o0 * 256]); p.dispatchWorkgroups(1, b.r1 - b.r0);
    }
    p.end(); const A = TILE_N * 8, rb = pool.pop() || buf(A + NROWS * COLS, B.COPY_DST | B.MAP_READ); e.copyBufferToBuffer(outB, MARGIN * 8, rb, 0, A); e.copyBufferToBuffer(spB, 0, rb, A, NROWS * COLS); dev.queue.submit([e.finish()]);
    return rb.mapAsync(1).then(() => {
      const m = rb.getMappedRange(), q = new Float32Array(m, 0, TILE_N * 2), l = new Float32Array(TILE_N), r = new Float32Array(TILE_N); for (let i = 0; i < TILE_N; i++) { l[i] = q[2 * i]; r[i] = q[2 * i + 1]; }
      const spec = new Uint8Array(m.slice(A)); rb.unmap(); pool.push(rb); return { l, r, spec };
    });
  }
  return { name: ad.info?.description || ad.info?.vendor || 'GPU', tile, get lost() { return lost; } };
}
