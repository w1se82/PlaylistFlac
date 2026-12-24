"""PlaylistFlac - coverart: welke tracks hebben geen cover, en er een in zetten.

Twee stappen, allebei vanuit de wachtrij (app\\lib\\covers.ps1):

  --zoek     leest de tracks (alleen lezen), zoekt voor tracks zonder cover een hoes
             bij Deezer of anders iTunes, en zet de plaatjes met voorstel.json in --map.
  --voegtoe  zet de gekozen covers in de bestanden. Dit is het enige stuk van
             PlaylistFlac dat muziekbestanden aanpast, en alleen als je daar zelf op
             klikt. Eerst gaat een kopie naar --backup. Daarna controleert hij dat de
             audio byte voor byte gelijk is gebleven en de andere tags ook; zo niet,
             dan zet hij de kopie terug.

Meldingen als JSON-regels op stdout, zoals naar_aiff.py.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import time
import unicodedata
import urllib.parse
import urllib.request

sys.stdout.reconfigure(encoding='utf-8')      # met -I telt PYTHONIOENCODING niet

EXTS = ('.flac','.mp3', '.wav', '.aif', '.aiff', '.m4a')
UA = 'PlaylistFlac-coverart/1.0'


def say(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def load_mutagen():
    import mutagen  # noqa: F401
    from mutagen.flac import FLAC, Picture  # noqa: F401
    from mutagen.id3 import APIC  # noqa: F401
    return True


# --- lezen ------------------------------------------------------------------

def has_cover(p):
    import mutagen
    from mutagen.flac import FLAC
    ext = os.path.splitext(p)[1].lower()
    if ext == '.flac':
        return bool(FLAC(p).pictures)
    a = mutagen.File(p)
    tags = getattr(a, 'tags', None) if a is not None else None
    if not tags:
        return False
    if ext == '.m4a':
        return 'covr' in tags
    return any(k.startswith('APIC') for k in tags.keys())


def first(tags, *keys):
    for k in keys:
        try:
            v = tags.get(k)
        except (KeyError, ValueError):
            v = None
        if v:
            v = v[0] if isinstance(v, list) else (v.text[0] if hasattr(v, 'text') and v.text else v)
            if str(v).strip():
                return str(v).strip()
    return ''


def artist_title(p):
    """Artiest en titel uit de tags, anders uit de bestandsnaam 'Artiest - Titel'."""
    import mutagen
    artist = title = ''
    try:
        a = mutagen.File(p)
        t = getattr(a, 'tags', None) if a is not None else None
        if t:
            artist = first(t, 'artist', 'ARTIST', 'TPE1', '\xa9ART')
            title = first(t, 'title', 'TITLE', 'TIT2', '\xa9nam')
    except Exception:
        pass
    stem = os.path.splitext(os.path.basename(p))[0]
    if artist and title.lower().startswith(artist.lower() + ' - '):
        title = title[len(artist) + 3:]                  # 'Artiest - Titel' in de titel-tag
    if not artist or not title:
        a2, _, t2 = stem.partition(' - ')
        artist, title = artist or a2, title or (t2 or stem)
    return artist, title


# --- zoeken -----------------------------------------------------------------

VERSIE = re.compile(r'\s*[\(\[][^\)\]]*\b(original|extended|radio|club|dirty|clean|edit|mix|version|remaster\w*)\b[^\)\]]*[\)\]]', re.I)


def norm(s):
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def base_title(title):
    t = re.sub(r'\s+-\s+[^-]*\b(mix|edit|version|remaster\w*)\s*$', '', title, flags=re.I)
    t = VERSIE.sub('', t)
    t = re.sub(r'\s*[\(\[]?\s*(feat|ft)\.? .*$', '', t, flags=re.I)
    return t.replace('_', ' ').strip() or title


def get(url, raw=False):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = r.read()
    return data if raw else json.loads(data.decode('utf-8'))


def score(artist, title, r_artist, r_title):
    """0 = geen match. Artiest moet kloppen, de titel (zonder versie) ook."""
    a, ra = norm(artist), norm(r_artist)
    first_a = a.split(' ')[0] if a else ''
    if not a or not ra or not (a in ra or ra in a or (first_a and first_a in ra)):
        return 0
    bt, rt = norm(base_title(title)), norm(r_title)
    if not bt or not (bt in rt or norm(base_title(r_title)) in bt):
        return 0
    s = 2
    # dezelfde remix of edit telt mee: woorden uit de versie die terugkomen
    extra = set(norm(title).split()) - set(bt.split()) - {'extended', 'original', 'mix', 'edit', 'radio', 'version', 'feat', 'ft'}
    s += len(extra & set(rt.split()))
    if 'remix' not in norm(title) and 'remix' in rt:
        s -= 1
    return s


def lookup(artist, title):
    """(bron, gevonden, url) of None."""
    q = f'{artist} {base_title(title)}'
    best = None
    try:
        d = get('https://api.deezer.com/search?q=' + urllib.parse.quote(q))
        for t in (d.get('data') or [])[:10]:
            s = score(artist, title, t['artist']['name'], t['title'])
            if s and (not best or s > best[0]):
                best = (s, 'Deezer', f"{t['artist']['name']} - {t['title']} [{t['album']['title']}]", t['album'].get('cover_xl'))
    except Exception:
        pass
    if not best or not best[3]:
        try:
            d = get('https://itunes.apple.com/search?entity=song&limit=10&term=' + urllib.parse.quote(q))
            for t in d.get('results') or []:
                s = score(artist, title, t.get('artistName', ''), t.get('trackName', ''))
                if s and (not best or s > best[0]) and t.get('artworkUrl100'):
                    best = (s, 'iTunes', f"{t['artistName']} - {t['trackName']} [{t.get('collectionName', '')}]",
                            t['artworkUrl100'].replace('100x100', '1000x1000'))
        except Exception:
            pass
    return best[1:] if best and best[3] else None


def cmd_zoek(args):
    files = [l.strip() for l in open(args.lijst, encoding='utf-8') if l.strip()]
    files = [f for f in files if f.lower().endswith(EXTS) and os.path.exists(f)]
    os.makedirs(args.map, exist_ok=True)
    for f in os.listdir(args.map):                       # oude voorstellen weg
        if re.fullmatch(r'\d{3}\.jpg', f):
            os.remove(os.path.join(args.map, f))
    say(t='start', n=len(files))
    tracks, met, nr = [], 0, 0
    for i, p in enumerate(files, 1):
        naam = os.path.basename(p)
        try:
            ok = has_cover(p)
        except Exception as e:
            say(t='fout', i=i, naam=naam, msg=str(e))
            continue
        if ok:
            met += 1
            say(t='track', i=i, naam=naam, cover=True)
            continue
        artist, title = artist_title(p)
        hit = lookup(artist, title)
        if not hit:                                      # tags rommelig: probeer de bestandsnaam
            a2, _, t2 = os.path.splitext(naam)[0].partition(' - ')
            if t2 and (a2, t2) != (artist, title):
                hit = lookup(a2, t2)
        item = dict(pad=p, naam=naam, zoek=f'{artist} - {title}', bron=None, gevonden=None, img=None)
        if hit:
            nr += 1
            img = f'{nr:03d}.jpg'
            try:
                data = get(hit[2], raw=True)
                if data[:3] != b'\xff\xd8\xff':
                    raise ValueError('geen jpeg')
                with open(os.path.join(args.map, img), 'wb') as fh:
                    fh.write(data)
                item.update(bron=hit[0], gevonden=hit[1], img=img)
            except Exception:
                nr -= 1
        tracks.append(item)
        say(t='track', i=i, naam=naam, cover=False, gevonden=item['gevonden'])
        time.sleep(0.15)                                 # Deezer: niet te snel achter elkaar
    voorstel = dict(datum=time.strftime('%Y-%m-%d %H:%M'), totaal=len(files), met=met, tracks=tracks)
    tmp = os.path.join(args.map, 'voorstel.json.tmp')
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(voorstel, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, os.path.join(args.map, 'voorstel.json'))
    say(t='klaar', n=len(files), met=met, zonder=len(tracks), gevonden=sum(1 for t in tracks if t['img']))


# --- toevoegen --------------------------------------------------------------

def audio_bytes(p):
    """De audio zonder tags, om voor en na te vergelijken."""
    b = open(p, 'rb').read()
    ext = os.path.splitext(p)[1].lower()
    if ext == '.flac':
        pos = 4
        while True:                                       # metadatablokken overslaan
            last, ln = b[pos] & 0x80, int.from_bytes(b[pos + 1:pos + 4], 'big')
            pos += 4 + ln
            if last:
                return b[pos:]
    if ext in ('.wav', '.aif', '.aiff'):
        pos, chunks = 12, []
        while pos + 8 <= len(b):                          # alleen het audiodeel telt
            cid = b[pos:pos + 4]
            ln = int.from_bytes(b[pos + 4:pos + 8], 'little' if ext == '.wav' else 'big')
            if cid in (b'data', b'SSND', b'fmt ', b'COMM'):
                chunks.append(b[pos + 8:pos + 8 + ln])
            pos += 8 + ln + (ln & 1)
        return b''.join(chunks)
    if b[:3] == b'ID3':                                   # mp3: ID3v2 ervoor, ID3v1 erachter
        sz = (b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]
        b = b[10 + sz + (10 if b[5] & 0x10 else 0):]
    if b[-128:-125] == b'TAG':
        b = b[:-128]
    return b


def tag_dump(p):
    import mutagen
    a = mutagen.File(p)
    tags = getattr(a, 'tags', None) if a is not None else None
    if not tags:
        return {}
    return {k: str(v) for k, v in tags.items() if not k.startswith('APIC') and k != 'covr'}


def embed(p, img):
    import mutagen
    from mutagen.flac import FLAC, Picture
    from mutagen.id3 import APIC
    ext = os.path.splitext(p)[1].lower()
    if ext == '.flac':
        a = FLAC(p)
        pic = Picture()
        pic.type, pic.mime, pic.desc, pic.data = 3, 'image/jpeg', 'Cover', img
        a.add_picture(pic)
        a.save()
        return
    if ext == '.m4a':
        from mutagen.mp4 import MP4, MP4Cover
        a = MP4(p)
        a['covr'] = [MP4Cover(img, imageformat=MP4Cover.FORMAT_JPEG)]
        a.save()
        return
    a = mutagen.File(p)
    if a.tags is None:
        a.add_tags()
    ver = a.tags.version[1] if getattr(a.tags, 'version', (2, 3))[1] in (3, 4) else 3
    a.tags.add(APIC(encoding=3, mime='image/jpeg', type=3, desc='Cover', data=img))
    if ext == '.mp3':
        a.save(v2_version=ver, v1=1)                       # ID3v1 alleen bijwerken; hieronder terug naar het origineel
    else:
        a.save(v2_version=ver)


def fix_cache(cache_path, p, old_stamp):
    """analyse-cache.json: de audio is gelijk, dus de analyse van deze track blijft gelden."""
    if not cache_path or not os.path.exists(cache_path):
        return
    try:
        with open(cache_path, encoding='utf-8') as fh:
            c = json.load(fh)
        k = os.path.normcase(os.path.abspath(p))
        e = c.get(k)
        if not e or e.get('size') != old_stamp[0] or abs((e.get('mtime') or 0) - old_stamp[1]) > 2.0:
            return
        st = os.stat(p)
        e['size'], e['mtime'] = st.st_size, st.st_mtime
        tmp = cache_path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as fh:
            json.dump(c, fh, ensure_ascii=False)
        os.replace(tmp, cache_path)
    except (OSError, ValueError):
        pass


def cmd_voegtoe(args):
    vp = os.path.join(args.map, 'voorstel.json')
    with open(vp, encoding='utf-8') as fh:
        voorstel = json.load(fh)
    keuze = set(args.img or [])
    todo = [t for t in voorstel['tracks'] if t.get('img') and t['img'] in keuze]
    os.makedirs(args.backup, exist_ok=True)
    say(t='start', n=len(todo), backup=args.backup)
    klaar, fout = [], 0
    for i, t in enumerate(todo, 1):
        p = t['pad']
        try:
            if not os.path.exists(p):
                raise FileNotFoundError('bestand staat er niet meer')
            if has_cover(p):                              # intussen al een cover gekregen
                klaar.append(t['img'])
                say(t='track', i=i, naam=t['naam'], status='had al')
                continue
            img = open(os.path.join(args.map, t['img']), 'rb').read()
            bk = os.path.join(args.backup, os.path.basename(p))
            if not os.path.exists(bk):
                shutil.copy2(p, bk)
            st = os.stat(p)
            voor_audio = hashlib.sha256(audio_bytes(p)).hexdigest()
            voor_tags = tag_dump(p)
            v1 = open(p, 'rb').read()[-128:]
            try:
                embed(p, img)
                if v1[:3] == b'TAG' and p.lower().endswith('.mp3'):
                    b = open(p, 'rb').read()
                    if b[-128:] != v1:
                        with open(p, 'r+b') as fh:        # oude ID3v1 terug, byte voor byte
                            fh.seek(len(b) - 128 if b[-128:-125] == b'TAG' else len(b))
                            fh.write(v1)
                if hashlib.sha256(audio_bytes(p)).hexdigest() != voor_audio:
                    raise ValueError('audio veranderd')
                if tag_dump(p) != voor_tags:
                    raise ValueError('tags veranderd')
                if not has_cover(p):
                    raise ValueError('cover niet gevonden na het schrijven')
            except Exception:
                shutil.copy2(bk, p)                        # terug naar het origineel
                raise
            fix_cache(args.cache, p, (st.st_size, st.st_mtime))
            klaar.append(t['img'])
            say(t='track', i=i, naam=t['naam'], status='ok')
        except Exception as e:
            fout += 1
            say(t='fout', i=i, naam=t['naam'], msg=str(e))
    # wat erin staat uit het voorstel halen
    voorstel['tracks'] = [t for t in voorstel['tracks'] if t.get('img') not in klaar]
    voorstel['met'] = voorstel.get('met', 0) + len(klaar)
    tmp = vp + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(voorstel, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, vp)
    say(t='klaar', n=len(todo), ok=len(klaar), fout=fout, backup=args.backup)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--zoek', action='store_true')
    ap.add_argument('--voegtoe', action='store_true')
    ap.add_argument('--lijst')
    ap.add_argument('--map')
    ap.add_argument('--backup')
    ap.add_argument('--cache')
    ap.add_argument('--img', nargs='*')
    ap.add_argument('--taal', default='nl')
    args = ap.parse_args()
    if args.check:
        load_mutagen()
        say(t='ok')
    elif args.zoek:
        cmd_zoek(args)
    elif args.voegtoe:
        cmd_voegtoe(args)
    else:
        ap.error('--check, --zoek of --voegtoe')


if __name__ == '__main__':
    sys.exit(main())
