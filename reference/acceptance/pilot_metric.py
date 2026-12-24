"""Synthetic end-of-window reference. No live identity, access or server tests."""
import json
from pathlib import Path

def metric(registered, events, org, arm):
    roster={}
    for r in registered:
        if r['org']!=org or r['arm']!=arm or r['author']==r['user']:
            continue
        if r['id'] in roster:
            raise ValueError('duplicate registration')
        roster[r['id']]=r
    done={}
    for e in events:
        k=e['id']
        if e['org']!=org or k not in roster:
            continue
        r=roster[k]
        if k in done and done[k]!=e:
            raise ValueError('conflicting final events')
        done[k]=e
    count=sum(e['passed'] is True and e['help'] is False and e['on_time'] is True
        and e['reviewer'] and e['reviewer'] not in (roster[k]['author'],roster[k]['user'])
        and e['used']==roster[k]['method'] for k,e in done.items() if e['reviewer'])
    return {'passed':count,'total':len(roster),'rate':count/len(roster) if roster else None}

def check_pilot():
    f=json.loads((Path(__file__).resolve().parents[1]/'fixtures/pilot.json').read_text(encoding='utf8'))
    r,e=f['registered'],f['results']
    def check(x):
        if not x:raise ValueError('pilot arithmetic mismatch')
    def run(events):return metric(r,events,'studio','agent')
    check(run(e)==dict(passed=2,total=4,rate=.5))
    check(run(e+e)==run(e))
    check(metric(r,e,'studio','empty')['rate'] is None)
    for change in [dict(on_time=False),dict(reviewer='lin'),dict(reviewer='zhou'),dict(used='other'),dict(org='guild')]:
        check(run([dict(e[0],**change)])['passed']==0)
    try:run(e+[dict(e[0],passed=False)])
    except ValueError:pass
    else:raise ValueError('conflicting event accepted')
    return run(e)
if __name__=='__main__':print(check_pilot())
