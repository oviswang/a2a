"""Read-only validation of the v2 or complete synthetic v3 organization export format. Uses no network."""
from pathlib import PurePosixPath
from zipfile import ZipFile
from hashlib import sha256
import sys,json,re
def check(ok,why):
    if not ok: raise ValueError(why)
def verify(path,org):
    with ZipFile(path) as z:
        names=z.namelist()
        check(0<len(names)<=5000 and len(set(names))==len(names),'duplicate or excessive entries')
        check(sum(i.file_size for i in z.infolist())<=64*1024*1024,'demo verifier accepts up to 64 MiB')
        for n in names:
            p=PurePosixPath(n)
            check(not p.is_absolute() and '..' not in p.parts and str(p)==n and re.fullmatch('[a-zA-Z0-9._/-]+',n),'unsafe name')
        rows=z.read('SHA256SUMS').decode().splitlines()
        entries=dict()
        for row in rows:
            h,key=row.split('  ',1)
            check(key not in entries and key in names and key!='SHA256SUMS','duplicate or unknown digest')
            entries[key]=h
            check(h==sha256(z.read(key)).hexdigest(),'bad digest '+key)
        check(set(entries)==set(names)-{'SHA256SUMS'},'checksum coverage')
        m=json.loads(z.read('manifest.json'))
        check(m['org']==org and m['format'] in (2,3),'wrong org or version')
        items=m['versions']
        check(len(items)==m['version_count'] and len({(v['asset_id'],v['revision']) for v in items})==len(items),'bad count')
        expected={'manifest.json','feedback.jsonl','excluded.jsonl'}
        if m['format']==3:expected.add('evidence.json')
        for v in items:
            key=v['path']
            check(key.startswith('assets/') and key not in expected and v['digest']==entries[key] and v['org']==org and v['export_allowed'] is True,'invalid asset')
            expected.add(key)
        check(expected==set(entries),'unexpected payload')
        for key,field in [('feedback.jsonl','feedback_count'),('excluded.jsonl','excluded_count')]:
            data=[json.loads(k) for k in z.read(key).decode().splitlines()]
            check(len(data)==m[field] and all(r['org']==org for r in data),'invalid '+field)
        for v in items:
            row=json.loads(z.read(v['path']))
            check(all(row[k]==v[k] for k in ('asset_id','revision','org','export_allowed','rights','author_alias','kind')),'payload metadata mismatch')
        refs={v['asset_id']+'@'+str(v['revision']) for v in items}
        for cap in m['capabilities']:
            check(cap['org']==org and set(cap['required']+cap['evidence']+cap['optional']) <= refs,'bad reference')
        if m['format']==3:
            recompute(z,m,refs,org)
        return m['version_count']

def recompute(z,m,refs,org):
    from fractions import Fraction
    evidence=json.loads(z.read('evidence.json'))
    check(m['evidence_status']=='complete' and evidence['org']==org and evidence['synthetic'] is True,'only complete synthetic v3 supported here')
    batches=evidence['batches']
    check(len(batches)==m['batch_count'],'batch count mismatch')
    costs={}
    for b in batches:
        k=(b['source'],b['batch'])
        check(b['org']==org and b['method'] in refs and k not in costs,'batch mismatch')
        check(all(isinstance(b[x],str) and b[x].strip() for x in ['currency','definition','market','cohort','batch','source']),'context')
        check(all(type(b[x])==int and b[x]>=0 for x in ['total_fen','submitted','accepted','window_days','rework_min']),'invalid metrics')
        check(b['accepted']<=b['submitted'] and b['window_days']>0 and b['currency']=='CNY','denominator or units')
        costs[k]=Fraction(b['total_fen'],b['accepted']*100) if b['accepted'] else None
    for v in m['versions']:
        if v['kind']=='outcome':
            p=json.loads(z.read(v['path']))['payload']
            check((p['source'],p['batch']) in costs,'missing evidence')
    return costs
if __name__=='__main__':
    print('PASS export consistency, versions:',verify(sys.argv[1],sys.argv[2]))
