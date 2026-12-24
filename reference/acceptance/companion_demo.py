"""Synthetic state transitions. No network, credentials or real client integration."""
import json
from pathlib import Path
fixture=json.loads((Path(__file__).resolve().parents[1]/'fixtures/companion.json').read_text(encoding='utf8'))
def ensure(x):
    if not x: raise AssertionError('unexpected demo state')
def public_events(mode,choice,business,valid_context=True,active_consent=True):
    # No trace of rejected local suggestions is sent to the organization.
    if mode not in ('plugin','mcp'):raise ValueError('unknown channel')
    events=[]
    if choice=='share' and valid_context and active_consent:
        events.extend([{'event':'submitted','summary':fixture['confirmed_summary']},
                       {'event':'accepted_candidate','method_ref':'continuity@1'},
                       {'event':'verified_use',**fixture['authorized_use']}])
    if business:
        events.append({'event':'formal_receipt',**fixture['delivery']})
    return events
def simulate(s):
    out=public_events(s['mode'],s['choice'],s['business'])
    use=next((x for x in out if x['event']=='verified_use'),None)
    receipt=next((x for x in out if x['event']=='formal_receipt'),None)
    linked=bool(receipt and use and all(use[k]==receipt[k] for k in ('project','delivery_id','revision')))
    return {'local_suggestion':s['mode']=='plugin','organization_received':[x['event'] for x in out],
            'method_link':use['method_ref'] if linked else 'unknown'}
def ingest(state,received,org,source_valid=True):
    # org is derived from the authenticated connector in production.
    allowed=set(fixture['delivery'])
    if not source_valid or org!='studio' or received.get('project')!='story' or set(received)!=allowed:
        return 'rejected'
    if received['status'] not in ['accepted','withdrawn','rejected']:return 'rejected'
    k=(org,received['event_id'])
    if k in state['events']:return 'duplicate' if state['events'][k]==received else 'conflict'
    delivery=(org,received['project'],received['delivery_id'],received['revision'])
    prior=state['current'].get(delivery)
    if prior and prior['source_revision']==received['source_revision']:
        return 'duplicate' if dict(prior,event_id=received['event_id'])==received else 'conflict'
    state['events'][k]=dict(received)
    if prior and received['source_revision']<prior['source_revision']:return 'historical'
    state['current'][delivery]=dict(received)
    return 'applied'
def shortlist(rows,budget):
    eligible=[r for r in rows if r['org']=='studio' and r['authorized'] and r['valid'] and r['verified']]
    chosen=[]
    for r in sorted(eligible,key=lambda r:(-r['score'],r['id'])):
        if len(chosen)==3:break
        if 0<r['tokens']<=budget:chosen.append(r['id']);budget-=r['tokens']
    return chosen
def selftest():
    a,b,c=map(simulate,fixture['scenarios'])
    ensure(not a['local_suggestion'] and not a['organization_received'])
    ensure(b['local_suggestion'] and b['organization_received']==['formal_receipt'] and b['method_link']=='unknown')
    ensure(c['method_link']=='continuity@1' and len(c['organization_received'])==4)
    ensure(len(public_events('mcp','share',False))==3)
    ensure(not public_events('plugin','share',False,False))
    ensure(not public_events('plugin','share',False,True,False))
    ensure(public_events('plugin','private',True)==public_events('mcp','skip',True))
    d=fixture['delivery'];s={'events':{},'current':{}}
    ensure(ingest(s,d,'studio',False)=='rejected' and ingest(s,d,'guild')=='rejected')
    ensure(ingest(s,dict(d,transcript='private'),'studio')=='rejected')
    ensure(ingest(s,d,'studio')=='applied' and ingest(s,d,'studio')=='duplicate')
    ensure(ingest(s,dict(d,status='withdrawn'),'studio')=='conflict')
    ensure(ingest(s,dict(d,event_id='e-18',source_revision=2,status='withdrawn'),'studio')=='applied')
    ensure(ingest(s,dict(d,event_id='e-19'),'studio')=='historical')
    ensure(list(s['current'].values())[0]['status']=='withdrawn')
    rows=[dict(org='studio',authorized=True,valid=True,verified=True,score=10-i,tokens=10,id=i) for i in range(8)]
    rows[0]['org']='guild';rows[1]['authorized']=False;rows[2]['valid']=False;rows[3]['verified']=False
    ensure(shortlist(rows,99)==[4,5,6] and shortlist(rows,21)==[4,5] and not shortlist(rows,0))
    print('Companion examples PASS: local choices, entitlement, receipt ordering, recommendation limits')
if __name__=='__main__':
    selftest()
    for scenario in fixture['scenarios']:
        print(scenario['id'],json.dumps(simulate(scenario),ensure_ascii=False))
