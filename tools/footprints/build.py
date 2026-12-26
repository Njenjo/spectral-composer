"""measured.json -> one footprint file per instrument. Held-out notes (role "t") are left out."""
import json,sys; from measure import KIND,SUST,STR
out=sys.argv[1]; M=json.load(open('measured.json')); G=dict(strings=['strings_lo','strings_mid','strings_hi']); [G.setdefault(k,[k]) for k in M if not k.startswith('strings_')]; G={k:v for k,v in G.items() if v[0] in M}
for name,parts in G.items():
    kind=KIND.get(name,'sus'); J=dict(kind=kind,t=[round(float(t),4) for t in (SUST if kind=='sus' else STR)],a=[{k:d[k] for k in('p','l','K','F','r','H','N','C')} for p in parts for d in M[p] if d['role']=='a'])
    if name in('strings','choir'): J['blend']=1
    json.dump(J,open(f'{out}/{name}.json','w'),separators=(',',':'))
