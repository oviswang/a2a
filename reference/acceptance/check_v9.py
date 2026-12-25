"""Local policy examples only. These do not implement server authorization."""
import csv,json,itertools,tempfile,hashlib
from zipfile import ZipFile
from pathlib import Path
from verify_export import verify,recompute
def require(pred):
    if not pred: raise ValueError('V9 example assertion failed')
def substantive(v):
    if isinstance(v,list):return bool(v) and all(map(substantive,v))
    if isinstance(v,dict):return bool(v) and all(map(substantive,v.values()))
    return isinstance(v,str) and v.strip().casefold() not in ('','待补','暂无','todo','tbd','null','-')
def policy(*,known=True,hard_pass=True,independent=True,approved=True,
           unspent=1,adequate=True,noninferior=True,rights=True):
    if not rights or not hard_pass:return 'BLOCK'
    if not known or unspent<=0 or not adequate:return 'RETEST'
    if not independent or not approved or not noninferior:return 'HOLD'
    return 'ELIGIBLE_FOR_MANUAL_DECISION'
def matrix(n):
    return list(itertools.product(('env1','env2'),range(n),('M0','M1','M2','M3'),range(3)))
def run_checks(rows,base):
    plan=list(csv.DictReader((base/'acceptance/plan.csv').read_text(encoding='utf8').splitlines()))
    require(len(plan)==120 and {v['id'] for v in plan}=={v['id'] for v in rows})
    require(all(v['status']=='NOT_RUN' and v['stage'] in ['S0','S1','S2','S3','S4'] for v in plan))
    for target in json.loads((base/'fixtures/assets.json').read_text(encoding='utf8')):
        require(substantive(target['payload']))
        for bad in ('待补','',' TBD ',None):
            require(not substantive({x:bad for x in target['payload']}))
    require(policy()=='ELIGIBLE_FOR_MANUAL_DECISION')
    for k in ['known','hard_pass','independent','approved','adequate','noninferior','rights','unspent']:
        require(policy(**{k:False}) in ('BLOCK','RETEST','HOLD'))
    require(len(set(matrix(3)))==72 and len(set(matrix(5)))==120)
    with ZipFile(base/'fixtures/studio-export.zip') as z:
        files={n:z.read(n) for n in z.namelist()}
        costs=recompute(z,json.loads(files['manifest.json']),{'skill@1','skill@2'},'studio')
        require(list(costs.values())==[50,45])
    for op in ['drop','wrong_method','wrong_org','zero','overflow']:
        tmpfiles=dict(files)
        evidence=json.loads(files['evidence.json'])
        batch=evidence['batches'][1]
        if op=='drop':evidence['batches'].pop()
        if op=='wrong_method':batch['method']='bad@99'
        if op=='wrong_org':batch['org']='guild'
        if op=='zero':batch['accepted']=0
        if op=='overflow':batch['accepted']=21
        tmpfiles['evidence.json']=json.dumps(evidence).encode()
        tmpfiles['SHA256SUMS']=''.join(hashlib.sha256(b).hexdigest()+'  '+k+'\n' for k,b in tmpfiles.items() if k!='SHA256SUMS').encode()
        with tempfile.TemporaryDirectory() as d:
            f=Path(d)/'t.zip'
            with ZipFile(f,'w') as z:
                for k,b in tmpfiles.items():z.writestr(k,b)
            if op=='zero':
                verify(f,'studio')
                with ZipFile(f) as z:require(list(recompute(z,json.loads(files['manifest.json']),{'skill@1','skill@2'},'studio').values())[1] is None)
            else:
                try:verify(f,'studio')
                except ValueError:pass
                else:raise ValueError(op)
    print('V9.1 examples PASS: placeholders, decision safeguards, M allocation, v3 offline costs and rejection examples')
