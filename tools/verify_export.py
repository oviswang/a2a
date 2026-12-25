#!/usr/bin/env python3
"""Offline check of an organization package in Python, with the text of every general standard that its reviews rest on. Uses no network.
    python3 verify_export.py <package.zip> <org>
The checks are those of the read-only acceptance baseline, reference/acceptance/verify_export.py, which stays as it is. verify-export.mjs checks more."""
import importlib.util, json, re, sys
from pathlib import Path
from zipfile import ZipFile

sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location('baseline_verify_export', Path(__file__).resolve().parent.parent / 'reference/acceptance/verify_export.py')
baseline = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(baseline)
check = baseline.check
ONLY_SAMPLES = 'only complete synthetic v3 supported here'      # the last thing the baseline looks at, after every other check

def said(x):
    return isinstance(x, dict) and set(x) == {'zh', 'en'} and all(isinstance(t, str) and t.strip() for t in x.values())

def standards(path):
    """The standards in the package. Every one that a review names has to be there, and no other."""
    with ZipFile(path) as z:
        found = json.loads(z.read('manifest.json')).get('standards', [])
        named = {r['rubric'] for r in map(json.loads, z.read('feedback.jsonl').decode().split('\n')[:-1]) if 'rubric' in r}
    check(isinstance(found, list), 'bad standard')
    for s in found:
        check(isinstance(s, dict) and set(s) == {'ref', 'title', 'note', 'points'} and isinstance(s['ref'], str) and re.fullmatch(r'a2a:[a-z-]{1,60}@[1-9][0-9]{0,5}', s['ref']) is not None, 'bad standard')
        check(said(s['title']) and said(s['note']) and isinstance(s['points'], list) and s['points'] and all(map(said, s['points'])), 'bad standard')
    refs = [s['ref'] for s in found]
    check(len(set(refs)) == len(refs) and set(refs) == named, 'standards do not match the reviews')
    return found

def verify(path, org):
    """Number of versions, whether the figures were recomputed, and the standards."""
    recomputed = True
    try: baseline.verify(path, org)
    except ValueError as e:
        if str(e) != ONLY_SAMPLES: raise
        recomputed = False
    with ZipFile(path) as z: count = json.loads(z.read('manifest.json'))['version_count']
    return count, recomputed, standards(path)

def printable(s):
    return re.sub('[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]', '?', s)

if __name__ == '__main__':
    if len(sys.argv) != 3:
        print('usage: python3 verify_export.py <package.zip> <org>', file=sys.stderr); sys.exit(2)
    count, recomputed, found = verify(sys.argv[1], sys.argv[2])
    print('PASS export consistency, versions:', count)
    if not recomputed: print('Figures were not recomputed here. Use verify-export.mjs for that.')
    for s in found:
        for lang in ('zh', 'en'):
            print(printable(f"{s['ref']} {s['title'][lang]} - {s['note'][lang]}"))
            for n, p in enumerate(s['points'], 1): print(printable(f"  {n}. {p[lang]}"))
