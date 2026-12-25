"""Build the fully permitted synthetic studio fixture only. No network needed."""
import json,hashlib,zipfile
from pathlib import Path
d=Path(__file__).resolve().parent
def dump(x):return (json.dumps(x,sort_keys=True,ensure_ascii=False)+'\n').encode()
def digest(x):return hashlib.sha256(x).hexdigest()
def put(path):
    cap=json.loads((d/'capability.json').read_text(encoding='utf8'))
    blobs={'feedback.jsonl':dump(dict(org='studio',ref='skill@1',note='相邻时误报')),
           'excluded.jsonl':dump(dict(org='studio',reason='raw_media_not_in_scope',ref='redacted-01'))}
    batches=json.loads((d/'trial.json').read_text(encoding='utf8'))['batches']
    blobs['evidence.json']=dump(dict(org='studio',synthetic=True,batches=batches))
    versions=[]
    for row in json.loads((d/'assets.json').read_text(encoding='utf8')):
        if row['org']!='studio' or not row['export_allowed']:raise ValueError('unexpected fixture')
        name='assets/{asset_id}/{revision}.json'.format(**row)
        blobs[name]=dump(row)
        v={k:row[k] for k in ('asset_id','revision','org','author_alias','rights','export_allowed','kind')}
        versions.append(dict(**v,path=name,digest=digest(blobs[name])))
    blobs['manifest.json']=dump(dict(org='studio',format=3,evidence_status="complete",batch_count=len(batches),snapshot_at='2026-12-24T00:00:00Z',scope='demo',capabilities=[cap],versions=versions,version_count=len(versions),feedback_count=1,excluded_count=1))
    blobs['SHA256SUMS']=''.join(digest(b)+'  '+k+'\n' for k,b in sorted(blobs.items())).encode()
    with zipfile.ZipFile(path,'w') as z:
        for k,b in sorted(blobs.items()):z.writestr(zipfile.ZipInfo(k),b)
if __name__=='__main__':put(d/'studio-export.zip')
