"""Offline fixtures only. Service acceptance is separate."""
from pathlib import Path
import json,csv,sys,tempfile
from zipfile import ZipFile
from verify_export import verify
base=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(base/'fixtures'))
from make_export import put
def check(ok):
    if not ok:raise ValueError('fixture mismatch')
def read(path):return json.loads((base/path).read_text(encoding='utf8'))
def compare(a,b,c,d,old):
    if a>=b or c>=d:return None
    return max(a,c)<=min(b,d) if old else max(a,c)<min(b,d)
def metric(row):
    return row['total_fen']/100/row['accepted'] if row['accepted'] else None
def main():
    t=read('fixtures/trial.json')
    scores=[sum(compare(*case[:4],old)==case[4] for case in t['cases']) for old in [True,False]]
    check(scores==[4,5])
    costs=list(map(metric,t['batches']))
    check(costs==[50,45] and metric(dict(accepted=0)) is None)
    assets=read('fixtures/assets.json')
    schema=read('contracts/asset.schema.json')
    fields={p['properties']['kind']['const']:set(p['properties']['payload']['required']) for p in schema['oneOf']}
    check(len(fields)==10 and set(fields)=={r['kind'] for r in assets})
    for r in assets:check(set(r['payload'])==fields[r['kind']] and set(r)==set(schema['required']))
    rows=list(csv.DictReader((base/'acceptance/cases.csv').read_text(encoding='utf8').splitlines()))
    check(len({r['id'] for r in rows})==len(rows)==120)
    from check_v9 import run_checks
    run_checks(rows,base)
    from companion_demo import selftest
    selftest()
    from pilot_metric import check_pilot
    print('Synthetic non-author opportunities:',check_pilot())
    mapping=list(csv.DictReader((base/'contracts/asset-map.csv').read_text(encoding='utf8').splitlines()))
    check(len(mapping)==10 and {m['kind'] for m in mapping}==set(fields))
    for i,m in enumerate(mapping,1):
        check(m['id']==f'D{i:02}' and set(m['fields'].split(','))==fields[m['kind']])
        check({k:m[k] for k in ['id','action','expectation']} in rows)
    zpath=base/'fixtures/studio-export.zip'
    check(verify(zpath,'studio')==11)
    with ZipFile(zpath) as z: files={k:z.read(k) for k in z.namelist()}
    for s in ['GUILD-ONLY','LOCAL-DRAFT-ONLY']:check(s.encode() not in b''.join(files.values()))
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)/'sample.zip'
        put(p)
        check(p.read_bytes()==zpath.read_bytes())
        for op in ['remove','tamper','wrong_org']:
            with ZipFile(p,'w') as z:
                for k,b in files.items():
                    if k=='feedback.jsonl':
                        if op=='remove':continue
                        if op=='tamper':b+=b'x'
                    z.writestr(k,b)
            try:verify(p,'guild' if op=='wrong_org' else 'studio')
            except (ValueError,KeyError):pass
            else:raise ValueError(op)
    print('Offline PASS: types 10, versions 11, case definitions 120, scores',scores,'costs',costs,'+ rebuild and 3 rejection checks. No live service tested.')
if __name__=='__main__':main()
