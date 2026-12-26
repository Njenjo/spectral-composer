"""Measure instrument footprints from single-note recordings: overtone levels over time, pitch movement, partial positions, noise."""
import numpy as np,os,sys,json,base64,glob,re,struct
from concurrent.futures import ProcessPoolExecutor
from scipy.signal import resample_poly
SR=44100; NBN=27; nbp=lambda b:28+4*b
FORCE=dict(choir=0,organ=-12); WIDE=dict(choir=.05,strings_lo=.018,strings_mid=.018,strings_hi=.018)
KIND=dict(harp='struck',piano='struck',guitar='struck',chime='bell',glock='bell',glass='bellsus')
SUST=np.r_[np.arange(0,.32,.008),np.arange(.32,4.001,.04)]; STR=np.r_[np.arange(0,.32,.008),np.arange(.32,1.2,.04),np.arange(1.2,3,.08),np.arange(3,8.01,.2)]
def load(p):
    b=open(p,'rb').read(); i=12; f=None
    while i<len(b)-8:
        k=b[i:i+4]; n=struct.unpack('<I',b[i+4:i+8])[0]
        if k==b'fmt ': f=struct.unpack('<HHIIHH',b[i+8:i+24]); sub=struct.unpack('<H',b[i+32:i+34])[0] if f[0]==0xFFFE else f[0]
        if k==b'data': d=b[i+8:i+8+n]; break
        i+=8+n+(n&1)
    ch,sr,bits=f[1],f[2],f[5]; w=bits//8; d=d[:len(d)//(w*ch)*w*ch]
    if sub==3: x=np.frombuffer(d,'<f4' if bits==32 else '<f8').astype(float)
    elif bits==24: a=np.frombuffer(d,np.uint8).reshape(-1,3).astype(np.int32); x=((a[:,0]|a[:,1]<<8|a[:,2]<<16)<<8>>8)/8388608.
    else: x=np.frombuffer(d,'<i%d'%w)/float(2**(bits-1))
    x=x.reshape(-1,ch)[:,:2]
    if x.shape[1]==1: x=np.repeat(x,2,1)
    if sr!=SR:
        from math import gcd; g=gcd(sr,SR); x=resample_poly(x,SR//g,sr//g,axis=0)
    return x
def trim(x,kind):
    e=np.convolve((x**2).mean(1),np.ones(220)/220,'same'); pk=np.sort(e)[-max(1,len(e)//200)]; on=np.argmax(e>pk*(10**-3.6)); x=x[max(0,on-220):]; e=e[max(0,on-220):]
    if kind in('sus','bellsus'):
        m=np.median(e[int(.2*SR):int(.2*SR)+max(1,int(.5*len(e)))]); ab=np.nonzero(e>m*10**-1.2)[0]; end=ab[-1]; q=np.nonzero(e>m*10**-3.2)[0][-1]; rel=(q-end)/SR
    else: end=len(e)-1; rel=0
    return x,end/SR,rel
def spec(x,c,N):
    w=np.hanning(N+1)[:N]; a=c-N//2; s=np.zeros((N,2)); i0=max(0,a); i1=min(len(x),a+N)
    if i1>i0: s[i0-a:i1-a]=x[i0:i1]
    return (np.abs(np.fft.rfft(s*w[:,None],axis=0))**2).mean(1), (w**2).sum()
def peak(P,fq,hw,N):
    lo=max(1,int((fq-hw)*N/SR)); hi=min(len(P)-2,int(np.ceil((fq+hw)*N/SR)))
    if hi<=lo: return fq,0
    k=lo+P[lo:hi+1].argmax(); a,b,c=np.log(P[k-1:k+2]+1e-30); d=.5*(a-c)/(a-2*b+c) if a-2*b+c else 0; return (k+np.clip(d,-.5,.5))*SR/N,P[k]
def f0find(x,label,end,force=None):
    N=32768 if label<60 else 16384; c=int(min(max(.5,min(1.2,end*.5)),max(.1,end))*SR); P,_=spec(x,c,N); P=P.copy(); P[:int(20*N/SR)]=0; tot=P.sum(); best=[]
    for o in(-24,-12,0,12,24):
        for d in np.arange(-1.2,1.21,.1):
            f=440*2**((label+o+d-69)/12)
            if f<25: continue
            ks=np.arange(1,min(40,int(9000/f))+1); s=0
            for k in ks:
                h=max(2,k*f*.012*N/SR); s+=P[int(k*f*N/SR-h):int(k*f*N/SR+h)+1].sum()
            cov=min(.9,(len(ks)*2*max(2,f*.012*N/SR*len(ks)/2))/(9000*N/SR)); best.append((s/tot,f,o))
    if force is not None: best=[b for b in best if b[2]==force]
    top=max(b[0] for b in best); hi=max(b[2] for b in best if b[0]>top*.93); r=max((b for b in best if b[2]==hi)); f,_=peak(P,r[1],r[1]*.03,N); return (f if abs(12*np.log2(f/r[1]))<.6 else r[1]),hi
def octave(a):
    inst,path=a; kind=KIND.get(inst,'sus')
    if kind[:4]=='bell': return None
    x,end,_=trim(load(path),kind); return f0find(x,int(re.search(r'_(\d+)\.wav',path)[1]),end)[1]
def measure(a):
    inst,path,force=a; kind=KIND.get(inst,'sus'); m=re.search(r'([at])(\d)_(\d+)\.wav',path); role,lay,label=m[1],int(m[2]),int(m[3]); x=load(path); x,end,rel=trim(x,kind); T=(SUST if kind=='sus' else STR); T=T[T<=max(.6,end-(.06 if kind in('sus','bellsus') else 0))]
    if kind in('bell','bellsus'):
        N=32768; P,_=spec(x,N//2+(2000 if kind=='bell' else 30000),N); fr=[]; Q=P.copy(); Q[:int(150*N/SR)]=0; mx=Q.max(); f0=None
        for _ in range(28):
            k=Q.argmax()
            if Q[k]<mx*10**-6.2 or k<2 or k>len(Q)-3: break
            f,_=peak(P,k*SR/N,3*SR/N,N); fr.append((f,P[k])); w=max(10,int(k*.035)); lv=P[k]; Q[max(0,k-w):k+w+1]=0; kk=np.arange(len(Q)); Q[(np.abs(kk-k)<k*.12)&(Q<lv*10**-3.5)]=0   # skirts of a strong partial are not partials
        # nominal pitch: a strong partial whose pitch class matches the label
        cand=[f for f,p in fr if p>mx*10**-3 and abs((12*np.log2(f/440)+69-label+6)%12-6)<1]; f0=min(cand or [fr[0][0]]); ratio=np.array(sorted(f/f0 for f,_ in fr)); octv=round((12*np.log2(f0/440)+69-label)/12)*12; Nw=4096; cents=np.zeros(len(T))
    else:
        f0,octv=f0find(x,label,end,force); K=int(min(96 if f0<150 else 64,17500/f0)); ratio=np.arange(1,K+1.); wide=WIDE.get(inst,.012); Nw=int(np.clip(2**np.ceil(np.log2((4.4 if f0>90 else 4)*SR/f0)),512,8192)); cents=np.zeros(len(T))
        if kind=='struck':
            NL=32768 if f0<300 else 16384; P,_=spec(x,NL//2+3000,NL); f,_=peak(P,f0,f0*.04,NL)
            if inst=='guitar': f=float(np.median([peak(P,k*f0,k*f0*.03,NL)[0]/k for k in range(2,7)]))   # the attack can hide a low string's fundamental, its overtones are clear
            f0=f; fk=[f0]; st=f0
            for k in range(2,K+1):
                g=fk[-1]+st; f,p=peak(P,g,min(.18*f0,g*.02),NL); lo=int((g-.45*f0)*NL/SR); hi=int((g+.45*f0)*NL/SR)+1; med=np.median(P[max(0,lo):hi]) if hi<len(P) else 1
                if p>med*30 and abs(f-g)<.15*f0: st=.7*st+.3*(f-fk[-1]); fk.append(f)
                else: fk.append(g)
            ratio=np.array(fk)/f0
    sw=0
    if kind=='sus': # how far each overtone is smeared by vibrato and by several players, in cents
        NL=32768; P,_=spec(x,int(min(1.5,end*.5)*SR),NL); v=[]
        for k in range(1,9):
            g=k*f0; lo,hi=int(g*2**(-130/1200)*NL/SR),int(g*2**(130/1200)*NL/SR)+1; q=P[lo:hi].copy(); q-=np.quantile(q,.2); q=np.maximum(q,0); fr=np.arange(lo,hi)*SR/NL
            if g>9000 or hi-lo<12 or q.sum()<=0: continue
            c=1200*np.log2(fr/g); mu=(q*c).sum()/q.sum(); va=(q*(c-mu)**2).sum()/q.sum()-(1200*np.log2(1+.9*SR/NL/g))**2; v.append((max(va,0)**.5,P[lo:hi].max()))
        sw=float(np.average([a for a,_ in v],weights=[b**.5 for _,b in v])) if v else 0
    K=len(ratio); fq=ratio*f0; H=np.zeros((K,len(T))); NO=np.zeros((NBN,len(T))); Nn=int(np.clip(2**np.ceil(np.log2(8*SR/f0)),1024,8192)); prev=0.
    trackN=min(16384,Nw*2)
    for i,t in enumerate(T):
        c=int(t*SR); P,S2=spec(x,c,Nw)
        if kind=='sus':
            Pt,_=spec(x,c,trackN if t>.1 else Nw); Nt=trackN if t>.1 else Nw; n=0; d=0
            for k in range(min(K,10)):
                g=fq[k]*2**(prev/1200); f,p=peak(Pt,g,min(.3*f0,g*.035),Nt); w=p**.5*(k+1)**.5; n+=w; d+=w*1200*np.log2(f/fq[k])
            prev=np.clip(d/n if n else 0,-150,150); cents[i]=prev
        g=fq*2**(cents[i]/1200); bn=SR/Nw; gap=np.minimum(np.r_[np.diff(g),1e9],np.r_[1e9,np.diff(g)]) if kind[:4]=='bell' else np.full(K,f0); hw=np.minimum(.46*gap,(.02*g+3*bn) if kind[:4]=='bell' else np.maximum(2.3*bn,g*wide if kind=='sus' else 2.3*bn))
        Q,S3=(P,S2) if Nn==Nw else spec(x,c,Nn); bq=SR/Nn; fb=np.arange(len(Q))*bq; mask=np.ones(len(Q),bool)
        for z,h in zip(g,np.minimum(.33*gap,np.maximum((6 if kind[:4]=='bell' else 3)*bq,g*(wide*1.15 if kind=='sus' else .03 if kind[:4]=='bell' else .014)))): mask[max(0,int((z-h)/bq)):int((z+h)/bq)+2]=False
        dens=np.zeros(NBN)
        for b in range(NBN):
            fc=440*2**((nbp(b)-69)/12); lo,hi=fc*2**(-1/6),fc*2**(1/6)
            for wd in(1,1.6,2.6,5):
                s=mask&(fb>=lo/wd)&(fb<=hi*wd)
                if s.sum()>=5: break
            if hi>SR/2*.97 or s.sum()<3: continue
            dens[b]=np.quantile(Q[s],.4)/.62; NO[b,i]=2*2*dens[b]*(hi-lo)/bq/(Nn*S3)     # as squared sine amplitude
        nd=np.interp(np.log(np.maximum(g,20)),np.log(440*2**((nbp(np.arange(NBN))-69)/12)),dens)*(S2/S3)
        cs=np.r_[0,np.cumsum(P)]; lo=np.clip(((g-hw)/bn),0,len(P)-1); hi=np.clip(((g+hw)/bn+1),0,len(P)); fi=np.arange(len(cs)); E=np.interp(hi,fi,cs)-np.interp(lo,fi,cs)
        H[:,i]=np.maximum(E-nd*(hi-lo),E*.02)*4/(Nw*S2)
    fb=440*2**((nbp(np.arange(NBN))-69)/12); NO[np.ix_(fb<.45*f0,T>.3)]=0   # below the note only the attack belongs to the instrument, the rest is room rumble
    tot=H.sum(0)+NO.sum(0); ref=np.median(tot[(T>.25)]) if kind in('sus','bellsus') else np.sort(tot)[-max(2,len(T)//25)]
    db=lambda A:np.clip(10*np.log10(A/ref+1e-14),-127,0+12)
    Hd,Nd=db(H),db(NO); keep=[k for k in range(K) if Hd[k].max()>-78] if kind[:4]=='bell' else list(range(max([k for k in range(K) if np.sort(Hd[k])[-3]>-82],default=0)+1)); Hd=Hd[keep]; ratio=ratio[keep]
    if inst=='organ': ratio=ratio*.5; f0*=2
    q=lambda D:base64.b64encode(np.clip(np.round((12-D)*1.83),0,255).astype(np.uint8).tobytes()).decode()
    return inst,role,dict(p=round(float(12*np.log2(f0/440)+69),3),l=lay,K=len(keep),F=len(T),rel=round(float(np.clip(rel,0,2)),3),sd=round(float(np.std(cents[T>.4])) if (T>.4).any() else 0,1),nz=round(float(10*np.log10(np.median(NO.sum(0)/np.maximum(tot,1e-20))+1e-12)),1),lab=label,oct=octv,sw=round(sw,1),
        r=None if kind=='sus' and inst!='organ' else [round(float(v),4) for v in ratio],H=q(Hd),N=q(Nd),C=base64.b64encode(np.clip(np.round(cents),-127,127).astype(np.int8).tobytes()).decode())
if __name__=='__main__':
    J=[(os.path.basename(os.path.dirname(p)),p) for p in sorted(glob.glob('notes/*/*.wav'))]; out={}
    with ProcessPoolExecutor(10) as ex:
        oc={}; [oc.setdefault(i,[]).append(o) for (i,_),o in zip(J,ex.map(octave,J,chunksize=3))]
        maj={i:(max(set(v),key=v.count) if v[0] is not None else None) for i,v in oc.items()}; print({i:(maj[i],f'{v.count(maj[i])}/{len(v)}') for i,v in oc.items()}); maj.update(FORCE); J=[(i,p,maj[i]) for i,p in J]
        for (inst,role,d),(_,p,_f) in zip(ex.map(measure,J,chunksize=3),J): d['file']=os.path.basename(p); d['role']=role; out.setdefault(inst,[]).append(d)
    json.dump(out,open('measured.json','w'))
    for k,v in out.items():
        print(k,'octave shifts',sorted({d['oct'] for d in v}),'| tuning err',sorted(round(d['p']-d['lab']-d['oct'],2) for d in v)[::max(1,len(v)//6)],'| partials',min(d['K'] for d in v),'-',max(d['K'] for d in v),'| wobble ct',np.median([d['sd'] for d in v]),'| smear ct',np.median([d['sw'] for d in v]),'| noise dB',np.median([d['nz'] for d in v]),'| rel',np.median([d['rel'] for d in v]),'| frames',min(d['F'] for d in v))
    print(os.path.getsize('measured.json')//1024,'KB')
