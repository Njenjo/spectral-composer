"""VocalSet -> footprints/choir.json: every singer measured on their own, so each voice of the choir is another person.
Usage: python choir.py <output folder>. Downloads about 170 MB into ./vocalset. See CREDITS.md for source and licence.

Per singer: the movement of a voice (attack, unsteadiness, slight vibrato) comes from long notes sung straight, which move like
choir singers do; the vowel colour at each pitch, soft and loud, comes from scales, arpeggios and long notes."""
import numpy as np,os,sys,re,io,json,time,glob,base64,struct,zipfile,tempfile,threading,urllib.request
from concurrent.futures import ProcessPoolExecutor,ThreadPoolExecutor
from scipy.signal import resample_poly
from scipy.ndimage import median_filter
from measure import load,measure,SR,SUST,NBN
URL='https://zenodo.org/api/records/1442513/files/VocalSet11.zip/content'; HOP=.01
class R(io.RawIOBase): # a remote zip, read piece by piece
    def __init__(s,u): s.u=u; s.p=0; s.n=int(urllib.request.urlopen(urllib.request.Request(u,headers={'Range':'bytes=0-0'}),timeout=60).headers['Content-Range'].split('/')[1])
    def seekable(s): return True
    def readable(s): return True
    def tell(s): return s.p
    def seek(s,o,w=0): s.p=[o,s.p+o,s.n+o][w]; return s.p
    def readinto(s,b):
        e=min(s.n,s.p+len(b))
        if e<=s.p: return 0
        for k in range(8):
            try: d=urllib.request.urlopen(urllib.request.Request(s.u,headers={'Range':f'bytes={s.p}-{e-1}'}),timeout=60).read(); break
            except OSError as x: # the server limits how often it may be asked
                if k==7: raise
                time.sleep(int((getattr(x,'headers',None) or {}).get('Retry-After') or 15*(k+1)))
        b[:len(d)]=d; s.p+=len(d); return len(d)
def fetch():
    rx=re.compile(r'^FULL/((?:fe)?male\d+)/(long_tones|scales|arpeggios)/(straight|forte|pp|slow_forte|slow_piano)/([^/]+)_a\.wav$'); L=threading.local()
    if len(glob.glob('vocalset/*/*.wav'))>=258: return
    names=[n for n in zipfile.ZipFile(io.BufferedReader(R(URL),1<<18)).namelist() if rx.match(n)]
    def get(n):
        m=rx.match(n); o=f"vocalset/{m[1].replace('female','f').replace('male','m')}/{m[2]}_{m[3]}_{m[4]}.wav"
        if os.path.exists(o): return
        if not hasattr(L,'z'): L.z=zipfile.ZipFile(io.BufferedReader(R(URL),1<<20))
        b=L.z.read(n); os.makedirs(os.path.dirname(o),exist_ok=True); open(o,'wb').write(b)
    with ThreadPoolExecutor(2) as ex: list(ex.map(get,names))
def yin(x,lo=65,hi=1200):
    sr=SR//2; y=resample_poly(x,1,2); W=1024; mx=sr//lo; n=int(len(y)/sr/HOP); y=np.r_[np.zeros(W),y,np.zeros(W+mx+4096)]; N=4096; out=np.zeros(n); ap=np.ones(n); en=np.zeros(n)
    for a in range(0,n,2000):
        i=(np.arange(a,min(n,a+2000))*HOP*sr).astype(int)+W//2; F=y[i[:,None]+np.arange(W+mx)]; r=np.fft.irfft(np.conj(np.fft.rfft(F[:,:W],N))*np.fft.rfft(F,N),N)[:,:mx]; c=np.cumsum(np.c_[np.zeros(len(i)),F**2],1); e=c[:,W:W+mx]-c[:,:mx]; d=e[:,:1]+e-2*r; d[:,0]=0; cm=d*np.arange(mx)/np.maximum(np.cumsum(d,1),1e-9); cm[:,0]=1
        for j,q in enumerate(cm):
            m=int(sr/hi); s=q[m:]; k=np.nonzero(s<.12)[0]; k=k[0] if len(k) else s.argmin()
            while k+1<len(s) and s[k+1]<s[k]: k+=1
            k+=m; D=q[k-1]-2*q[k]+q[k+1] if k<mx-1 else 0; out[a+j]=sr/(k+(.5*(q[k-1]-q[k+1])/D if D>0 else 0)); ap[a+j]=q[k]; en[a+j]=e[j,0]/W
    return 12*np.log2(np.maximum(out,1)/440)+69,ap,10*np.log10(en+1e-12)
def notes(x,minlen,J):
    """(start, end, pitch, starts from quiet) of every sung note: Viterbi over semitones, J = cost of changing note."""
    p,ap,en=yin(x); ok=(ap<.25)&(en>np.quantile(en,.95)-32); n=len(p); sm=median_filter(p,21); S=np.arange(33,90); off=np.angle(np.exp(2j*np.pi*sm[ok]).mean())/(2*np.pi) if ok.any() else 0
    E=np.where(ok[:,None],np.minimum(np.abs(sm[:,None]-S-off),2.5),1.25); c=E[0].copy(); bp=np.zeros((n,len(S)),int)
    for i in range(1,n): b=c.argmin(); st=c[b]+J; sw=c>st; bp[i]=np.where(sw,b,np.arange(len(S))); c=np.where(sw,st,c)+E[i]
    s=c.argmin(); path=np.zeros(n,int)
    for i in range(n-1,-1,-1): path[i]=s; s=bp[i,s]
    path[~ok]=-1; out=[]; i=0
    while i<n:
        if path[i]<0: i+=1; continue
        e=j=i
        while j<n and j-e<6 and path[j] in(-1,path[i]): e=j if path[j]>=0 else e; j+=1
        if (e+1-i)*HOP>=minlen: g=p[i:e+1][ok[i:e+1]]; b=en[max(0,i-10):max(0,i-3)]; out.append((i*HOP,(e+1)*HOP,float(np.median(g)),not len(b) or b.max()<np.median(en[i:e+1])-12))
        i=e+1
    return out
def save(f,x): b=x.astype('<f4').tobytes(); open(f,'wb').write(b'RIFF'+struct.pack('<I',36+len(b))+b'WAVEfmt '+struct.pack('<IHHIIHH',16,3,1,SR,SR*4,4,32)+b'data'+struct.pack('<I',len(b))+b)
dec=lambda s,F:12-np.frombuffer(base64.b64decode(s),np.uint8).reshape(-1,F)/1.83
q=lambda D:base64.b64encode(np.clip(np.round((12-np.asarray(D))*1.83),0,255).astype(np.uint8).tobytes()).decode()
def octave_up(x,p):
    """True for a loud note whose second overtone was taken for the pitch: there is a clear tone at half the frequency (40 dB and more above its surroundings, against 20 at most for breath)."""
    N=16384; m=len(x)//2; y=x[max(0,m-N//2):m+N//2]; P=np.abs(np.fft.rfft(y*np.hanning(len(y)),N))**2; b=440*2**((p-69)/12)*N/SR; return P[int(b*.485):int(b*.515)+2].max()>1000*np.median(P[int(b*.2):int(b*.8)])
def takes(f):
    who=os.path.basename(os.path.dirname(f)); long,straight,loud='long_tones' in f,'_straight_' in f,'forte' in f; home=[]; col=[]
    if straight and not long: return who,home,col
    x=load(f).mean(1)
    with tempfile.TemporaryDirectory() as tmp:
        for a,b,p,clean in notes(x,1.2 if long else .42,15. if long else 6.):
            if p>70 and octave_up(x[int(a*SR):int(b*SR)],p): p-=12
            if p>80.5: continue # above any choir part
            w=f'{tmp}/a0_{round(p)}.wav'; save(w,np.r_[np.zeros(400),x[int(max(0,a-(.03 if clean else 0))*SR):int((b+(.08 if straight else 0))*SR)],np.zeros(4000)])
            try: m=measure(('singer',w,0))[2]
            except (ValueError,IndexError): continue
            if abs(m['p']-p)>.8: continue
            if straight: home.append((clean,{k:m[k] for k in('p','l','K','F','r','H','N','C')})); continue
            T=SUST[:m['F']]; t=(T>.12)&(T<b-a-.08)
            if t.sum()<4: continue
            H,N=[(10**(dec(m[k],m['F'])[:,t]/10)).mean(1) for k in('H','N')]; s=H.sum()+N.sum(); col.append((int(loud),p,H/s,N/s))
    return who,home,col
def attack(h,c):
    """Give a long note that was slid into the attack of a note that was started from silence (same harmonic frequencies)."""
    F,G=h['F'],c['F']; n=int((SUST<.25).sum()); r=2**((h['p']-c['p'])/12)
    for k,K,K2 in(('H',h['K'],c['K']),('N',NBN,NBN)):
        A,B=dec(h[k],F).copy(),dec(c[k],G); m=(SUST[:min(F,G)]>.2)&(SUST[:min(F,G)]<.6)
        for i in range(K): b=B[min(K2-1,max(0,round((i+1)*r)-1) if k=='H' else i)]; A[i,:n]=A[i,:len(m)][m].mean()+np.minimum(b[:n]-b[:len(m)][m].mean(),3)
        h[k]=q(A)
    C,D=[np.frombuffer(base64.b64decode(z['C']),np.int8).astype(float) for z in(h,c)]; C[:n]=D[:n]-D[n:].mean()+C[n:].mean(); h['C']=base64.b64encode(np.clip(np.round(C),-127,127).astype(np.int8).tobytes()).decode()
def build(drop=()):
    """drop: semitones to leave out, to test how well they are predicted from their neighbours."""
    S={}
    with ProcessPoolExecutor(10) as ex:
        for who,h,c in ex.map(takes,sorted(glob.glob('vocalset/*/*.wav'))): s=S.setdefault(who,([],[])); s[0].extend(h); s[1].extend(c)
    out=[]; every=[h for s in S.values() for c,h in s[0] if c]
    for who,(home,col) in S.items():
        C=[]; own=[h for c,h in home if c] or every
        for c,h in home:
            if not c: attack(h,min(own,key=lambda z:abs(z['p']-h['p'])))
        home=[h for _,h in home]
        for l in(0,1): # one colour per semitone, averaged over all takes of it
            for z in sorted({round(c[1]) for c in col if c[0]==l}-set(drop)):
                g=[c for c in col if c[0]==l and round(c[1])==z]; K=max(len(c[2]) for c in g); H=np.mean([np.pad(c[2],(0,K-len(c[2]))) for c in g],0); N=np.mean([c[3] for c in g],0); C.append(dict(p=round(float(np.mean([c[1] for c in g])),2),l=l,M=q(10*np.log10(H+1e-10)),N=q(10*np.log10(N+1e-10))))
        if home and C: out.append(dict(id=who,a=sorted(home,key=lambda h:h['p']),c=C))
    return dict(kind='sus',t=[round(float(t),4) for t in SUST],singers=out)
if __name__=='__main__':
    fetch(); J=build(); json.dump(J,open(sys.argv[1]+'/choir.json','w'),separators=(',',':'))
    for s in J['singers']: P=[[c['p'] for c in s['c'] if c['l']==l] for l in(0,1)]; print(s['id'],'long notes',[h['p'] for h in s['a']],'| colours soft',len(P[0]),'loud',len(P[1]),'| range',min(P[0]+P[1]),'to',max(P[0]+P[1]))
    print(os.path.getsize(sys.argv[1]+'/choir.json')//1024,'KB')
