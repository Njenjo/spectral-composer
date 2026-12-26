"""Download the single notes the footprints are measured from (about 700 MB, into ./notes), or only the instruments named as arguments. See CREDITS.md for sources and licences."""
import urllib.request,urllib.parse,os,re,sys,json,zipfile,io,concurrent.futures as cf
REPO={'VSCO-2-CE':'sgossner/VSCO-2-CE','VCSL':'sgossner/VCSL','karoryfer-bigcat.cello':'sfzinstruments/karoryfer-bigcat.cello','shinyguitar':'sfzinstruments/karoryfer.shinyguitar'}
tree={n:[x['path'] for x in json.load(urllib.request.urlopen(f'https://api.github.com/repos/{r}/git/trees/master?recursive=1'))['tree'] if x['type']=='blob'] for n,r in REPO.items()}
raw={'VSCO-2-CE':'https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/','VCSL':'https://raw.githubusercontent.com/sgossner/VCSL/master/','karoryfer-bigcat.cello':'https://raw.githubusercontent.com/sfzinstruments/karoryfer-bigcat.cello/master/','shinyguitar':'https://raw.githubusercontent.com/sfzinstruments/karoryfer.shinyguitar/master/'}
PC=dict(C=0,D=2,E=4,F=5,G=7,A=9,B=11)
def pitch(n):
    m=re.search(r'(?:^|_)([A-Ga-g])(#|b|s)?(-?\d)(?=[_.])',n); return PC[m[1].upper()]+{'#':1,'s':1,'b':-1,None:0}[m[2]]+12*(int(m[3])+1) if m else None
I=[] # instrument, lib, folder, soft regex, loud regex, octave shift, wanted pitches (sounding), held-out pitches
def add(inst,lib,folder,soft,loud,octv,want,test):
    fs=[f for f in tree[lib] if f.startswith(folder+'/') and '/' not in f[len(folder)+1:]]
    for lay,rx in((0,soft),(1,loud)):
        if not rx: continue
        c={}; [c.setdefault(pitch(os.path.basename(f))+12*octv,f) for f in fs if re.search(rx,os.path.basename(f)) and pitch(os.path.basename(f)) is not None]
        used=set()
        for role,ps in(('t',test),('a',want)):
            for p in ps:
                if not c: continue
                q=min(c,key=lambda x:abs(x-p))
                if abs(q-p)<=2 and q not in used: used.add(q); I.append((inst,lay,role,q,raw[lib]+urllib.parse.quote(c[q])))
V='VSCO-2-CE'
add('violin',V,'Strings/Solo Violin/Arco Vib','_p\\.','_f\\.',0,[55,57,64,67,72,76,81,84,91,96],[60,69,79])
add('cello','karoryfer-bigcat.cello','Samples/sus','_p_g','_f_g',1,[36,39,45,48,54,57,60,66,69,72],[42,51,63])
add('bass',V,'Strings/Solo Contrabass/SusVib','v1_','v3_',1,[28,31,34,38,42,45,49,56],[30,40,52])
add('strings_lo',V,'Strings/Cello Section/susvib','v1_1','v3_1',1,[36,40,43,47,53,57],[38,50])
add('strings_mid',V,'Strings/Viola Section/susvib','v1_1','v2_1',1,[59,65],[62])
add('strings_hi',V,'Strings/Violin Section/susVib','v1\\.','v2\\.',1,[69,72,79,83,86],[76])
add('flute',V,'Woodwinds/Flute/susvib',None,'v1_1',1,[60,64,72,76,84,88,96],[69,81])
add('clarinet',V,'Woodwinds/Clarinet/susLong','v1_','v3_',1,[50,53,58,65,70,77,82,86],[62,74])
add('oboe',V,'Woodwinds/Oboe/Vib','v1_','v3_',1,[58,65,70,74,77,86,89],[62,82])
add('bassoon',V,'Woodwinds/Bassoon/sus','v1_','v2_',1,[34,41,45,48,55,63,69,72],[37,60])
add('horn',V,'Brass/F Horn/sus','v1_','v3_',1,[36,39,46,50,57,60],[43,53])
add('harp',V,'Strings/Harp',None,'_m?f\\.|_mp\\.',1,[40,43,47,53,57,60,67,71,77,81,88,95],[50,64,74])
add('guitar','shinyguitar','Samples/acoustic','_vl2_rr1_','_vl4_rr1_',0,[37,40,42,45,51,54,57,60,66,69,72,78,81,84],[48,63,75])
P='VCSL'
add('piano',P,'Chordophones/Zithers/Grand Piano, Steinway B/Sus','vl2_','vl4_',0,[24,30,36,42,48,54,60,66,72,78,84,90,96,102],[40,58,74])
add('organ',P,'Aerophones/Edge-blown Aerophones/Pipe Organ/Loud',None,'Open',1,[36,42,48,54,60,66,72,78,84,90,96],[45,63,81])
add('chime',P,'Idiophones/Struck Idiophones/Hand Chimes',None,'main',1,[60,64,68,72,76,80,84,88,92,96],[66,74,86])
add('glock',P,'Idiophones/Struck Idiophones/Glockenspiel','medium','loud',1,[79,84,91,96,103,108],[])
add('glass',P,'Idiophones/Friction Idiophones/Wine Glasses/Sustains/Slow',None,'Slow',0,[63,66,70,74],[])
def get(x):
    inst,lay,role,q,u=x; d=f'notes/{inst}'; os.makedirs(d,exist_ok=True); f=f'{d}/{role}{lay}_{q}.wav'
    if not os.path.exists(f):
        for k in range(3):
            try: b=urllib.request.urlopen(u,timeout=60).read(); break
            except Exception as e:
                if k==2: return f'FAIL {u} {e}'
        open(f,'wb').write(b)
    return os.path.getsize(f)
class R(io.RawIOBase):
    def __init__(s,u): s.u=u; s.p=0; r=urllib.request.urlopen(urllib.request.Request(u,headers={'Range':'bytes=0-0'})); s.u=r.geturl(); s.n=int(r.headers['Content-Range'].split('/')[1])
    def seekable(s): return True
    def readable(s): return True
    def tell(s): return s.p
    def seek(s,o,w=0): s.p=[o,s.p+o,s.n+o][w]; return s.p
    def readinto(s,b):
        e=min(s.n,s.p+len(b))
        if e<=s.p: return 0
        d=urllib.request.urlopen(urllib.request.Request(s.u,headers={'Range':f'bytes={s.p}-{e-1}'}),timeout=60).read(); b[:len(d)]=d; s.p+=len(d); return len(d)
def choir(part):
    want={'B':([45,48,52],[50]),'T':([55,59],[57]),'A':([62,66],[64]),'S':([70,74,78],[76])}[part]; z=zipfile.ZipFile(io.BufferedReader(R(f'https://github.com/thepok/epic-choir/releases/download/v1.0/epic-choir-v1.0-{part}.zip'),1<<19)); out=[]; os.makedirs('notes/choir',exist_ok=True)
    for lay,dy in((0,'p'),(1,'f')):
        c={pitch(os.path.basename(i.filename)):i for i in z.infolist() if f'_ah_{dy}_' in i.filename and i.filename.endswith('.wav')}; used=set()
        for role,ps in(('t',want[1]),('a',want[0])):
            for p in ps:
                q=min(c,key=lambda x:abs(x-p))
                if q in used: continue
                used.add(q); b=z.read(c[q]); open(f'notes/choir/{role}{lay}_{q}.wav','wb').write(b); out.append(len(b))
    return sum(out)
if __name__=='__main__':
    only=set(sys.argv[1:])
    with cf.ThreadPoolExecutor(12) as ex:
        ch=[ex.submit(choir,p) for p in 'SATB' if not only or 'choir' in only]; r=list(ex.map(get,[x for x in I if not only or x[0] in only])); bad=[x for x in r if isinstance(x,str)]; print(len(r),'files',sum(x for x in r if not isinstance(x,str))//1048576,'MB',bad); print('choir MB',sum(c.result() for c in ch)//1048576)
