"""Tests voor app/analyse/analyse.py zonder audio: cues, cache en exports.

Draait met de Python van de analyse (data/analyse/venv), via tests/Test-PlaylistFlac.ps1:
    python -I tests/test_analyse.py
Schrijft alleen in een tijdelijke map. Drukt 'ok <n>' af, of de eerste fout.
"""
import io
import json
import os
import sys
import tempfile
import tokenize

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'app', 'analyse')
sys.path.insert(0, SRC)
sys.argv = ['analyse.py']
import analyse as a  # noqa: E402

n = 0


def check(name, got, want):
    global n
    if got != want:
        print(f'FOUT {name}: kreeg {got!r}, verwacht {want!r}')
        sys.exit(1)
    n += 1


# --- 1. alles moet ook op Python 3.10/3.11 lopen: geen f-string met hetzelfde
#        aanhalingsteken binnen een {...} (mag pas vanaf 3.12, PEP 701)
def nested_quotes(path):
    bad = []
    with open(path, encoding='utf-8') as fh:
        toks = list(tokenize.generate_tokens(fh.readline))
    if not hasattr(tokenize, 'FSTRING_START'):
        return bad                         # Python < 3.12: compileren had al gefaald
    stack = []
    for t in toks:
        if t.type == tokenize.FSTRING_START:
            q = t.string.lstrip('fFrRbB')[:1]
            if stack and stack[-1] == q:
                bad.append(t.start[0])
            stack.append(q)
        elif t.type == tokenize.FSTRING_END:
            stack.pop()
        elif t.type == tokenize.STRING and stack and t.string.lstrip('rRbBuU')[:1] == stack[-1]:
            bad.append(t.start[0])
    return bad


for f in ('analyse.py', 'naar_aiff.py'):
    check(f'Python 3.10: aanhalingstekens in f-strings, {f}', nested_quotes(os.path.join(SRC, f)), [])

# --- 2. cue-opties
o = a.parse_cue_opts('')
check('opties standaard', (o['laad'], o['mixin'], o['breaks'], o['drops'], o['uit'], o['uitn']), ('begin', 0, 2, 2, (32, 64), 2))
o = a.parse_cue_opts('laad=beat;mixin=16;breaks=9;drops=x;uit=16-32;uitn=1;onzin')
check('opties gelezen, fout = standaard', (o['laad'], o['mixin'], o['breaks'], o['drops'], o['uit'], o['uitn']), ('beat', 16, 2, 2, (16, 32), 1))

# --- 3. cues uit bouwstenen
B = dict(play=16, begin=0, end=768, downs=[[-3, 192], [-2.6, 448], [-1.5, 352], [-1.2, 608]],
         ups=[[3, 256], [2.8, 512], [1.8, 128], [1.3, 400]])
c = a.make_cues(B, a.parse_cue_opts(''), 0.0, 128)
check('standaardcues', c, [('laad', 0), ('break', 192), ('drop', 256), ('break', 448), ('drop', 512), ('uit-64', 704), ('uit-32', 736)])
check('fade-out = dichtst bij het einde', [a.cue_type(k, c) for k, _ in c], [3, 0, 0, 0, 0, 0, 2])
c = a.make_cues(B, a.parse_cue_opts('laad=beat;mixin=32;uit=16-32;uitn=1'), 0.0, 128)
check('beat, mix-in, alleen fade-out -16', [k for k, _ in c][:2] + [k for k, _ in c][-1:], ['laad', 'mixin', 'uit-16'])
check('laadpunt op de beat', c[0][1], 16)
check('fade-out -16 is type 2', a.cue_type('uit-16', c), 2)
c = a.make_cues(B, a.parse_cue_opts('breaks=4;drops=4;mixin=16'), 0.0, 128)
check('hoogstens 8 cues', len(c), 8)
check('geen cue binnen 4 beats van een andere', min(y[1] - x[1] for x, y in zip(c, c[1:])) >= 4, True)
c = a.make_cues(B, a.parse_cue_opts('breaks=0;drops=0;uitn=1'), 0.0, 128)
check('alleen laad en fade-out', [k for k, _ in c], ['laad', 'uit-32'])
check('geen bouwstenen, geen cues', a.make_cues(None, a.parse_cue_opts(''), 0.0, 128), [])
check('geen cue voor het begin van het bestand', [k for k, x in a.make_cues(dict(B, begin=-4, play=-4), a.parse_cue_opts(''), 0.0, 128) if x < 0], [])

# laadpunt op de maatstreep waar de track hoorbaar begint (anchor 0,5 s, 120 BPM: maat = 2 s)
check('load_beat: maat waarin het begint', a.load_beat(3.0, 0.5, 120), 4)
check('load_beat: 40 ms voor de maatstreep telt bij de maat erna', a.load_beat(2.46, 0.5, 120), 4)
check('load_beat: maatstreep voor 0 s -> eerste beat erna', a.load_beat(0.0, 0.5, 120), -1)

# --- 4. oude cache-regel (voor 1.7) -> bouwstenen
beat = 60 / 128
row = dict(bpm=128, anchor=0.1, cues=[('laad', 0.1 + 16 * beat), ('break', 0.1 + 192 * beat), ('drop', 0.1 + 256 * beat),
                                      ('uit-64', 0.1 + 704 * beat), ('uit-32', 0.1 + 736 * beat)])
b = a.basis_from_row(row, None)
check('oud: speelt = oud laadpunt, einde uit -32', (b['play'], b['begin'], b['end']), (16, 16, 768))
b = a.basis_from_row(row, 0.05)
check('oud + hoorbaar begin', (b['play'], b['begin']), (16, 0))
b = a.basis_from_row(dict(row, start=0.05), 0.05)
check('na 1.6.2: waar de beat begon is onbekend', b['play'], None)
r = dict(row, basis=a.basis_from_row(row, None))
check('cues_for in seconden', [k for k, _ in a.cues_for(r, a.parse_cue_opts('uit=16-32'))], ['laad', 'break', 'drop', 'uit-32', 'uit-16'])

# --- 5. cache: 2 seconden speling (FAT32), andere grootte = opnieuw
tmp = tempfile.mkdtemp(prefix='pf-ana-')
p = os.path.join(tmp, 'Track.flac')
with open(p, 'wb') as fh:
    fh.write(b'x' * 100)
cache = {}
a.to_cache(cache, p, dict(path=p, bpm=128.0, anchor=0.1, cues=[], basis=None), {'grid', 'cues'})
k = a.cache_key(p)
check('cache: zelfde bestand', a.from_cache(cache, p, {'grid', 'cues'}) is not None, True)
cache[k]['mtime'] -= 1.9
check('cache: 1,9 s verschoven telt als hetzelfde', a.from_cache(cache, p, {'grid', 'cues'}) is not None, True)
cache[k]['mtime'] -= 1.0
check('cache: 2,9 s verschoven = veranderd', a.from_cache(cache, p, {'grid', 'cues'}), None)
cache[k]['mtime'] += 2.9; cache[k]['size'] += 1
check('cache: andere grootte = veranderd', a.from_cache(cache, p, {'grid', 'cues'}), None)
cache[k]['size'] -= 1
check('cache: meer gevraagd dan gedaan = opnieuw', a.from_cache(cache, p, {'grid', 'cues', 'energie'}), None)

# --- 6. exports: een mislukte track hoort er niet in (zie main); de cues wel
nml = os.path.join(tmp, 'x.nml')
good = dict(path=p, bpm=128.0, anchor=0.1, key=None, cues=[('laad', 0.1), ('uit-32', 100.0)], duration=200.0)
a.CUE_OUT = a.CUE_NAMES
a.write_nml(nml, 'Test', [good], None)
x = open(nml, encoding='utf-8').read()
check('nml: laadpunt type 3', 'NAME="1 Laad" DISPL_ORDER="0" TYPE="3"' in x, True)
check('nml: fade-out type 2', 'NAME="2 Uitmix -32" DISPL_ORDER="0" TYPE="2"' in x, True)
xml = os.path.join(tmp, 'x.xml')
a.write_rekordbox(xml, 'Test', [good])
x = open(xml, encoding='utf-8').read()
check('rekordbox: fade-out paars', 'Name="Uitmix -32"' in x and 'Red="170" Green="114" Blue="255"' in x, True)

print(f'ok {n}')
