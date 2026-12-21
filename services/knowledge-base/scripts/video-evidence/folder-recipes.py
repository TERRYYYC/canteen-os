#!/usr/bin/env python3
"""Read one imported Douyin folder with on-device video, speech, OCR and recipe models.

The SQLite API owns collection membership. Raw media and analysis checkpoints
stay outside Git. A successful model reading still enters the inbox as a draft.
"""
import argparse
import collections
import csv
from difflib import SequenceMatcher
from datetime import datetime, timezone
import fcntl
import hashlib
from gallery import read_note
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata
from urllib.parse import urlencode
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
ZH = re.compile('[\u3400-\u9fff]')
VERSION = 'mac-reading-7'


def dump(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False, encoding='utf-8') as out:
        json.dump(value, out, ensure_ascii=False)
    os.replace(out.name, path)


def load(path):
    return json.loads(path.read_text())


def command(args, payload=None, timeout=1800):
    run = subprocess.run([str(a) for a in args], input=payload, capture_output=True, text=True, timeout=timeout)
    if run.returncode:
        # Only return the acquisition/preparation stage or model diagnostic. Raw
        # platform responses and transient media URLs do not belong in reports.
        try:
            info = json.loads(run.stdout)
            detail = str(info.get('stage',info.get('status','failed'))) + ' ' + str(info.get('errorType',''))
        except ValueError:
            if len(args)>1 and Path(str(args[1])).name == 'prepare.py':
                try:
                    detail = json.loads(run.stderr)['error']
                except (ValueError, KeyError):
                    detail = 'evidence preparation failed'
            else:
                detail = run.stderr[-500:] if Path(args[0]).name == 'node' else 'exit ' + str(run.returncode)
        raise ValueError(Path(str(args[0])).name + ': ' + detail)
    return json.loads(run.stdout)


def folder_items(base, folder):
    items, cursor = [], None
    while True:
        query = {'folder':folder, 'limit':100}
        if cursor:
            query['cursor'] = cursor
        req = Request(base+'/api/v1/favorites/items?'+urlencode(query), headers={'X-KB-Client':'agent'})
        with urlopen(req, timeout=20) as response:
            page = json.load(response)
        items.extend(page['items'])
        cursor = page.get('nextCursor')
        if not cursor:
            return items


def observations(manifest):
    parent = manifest.parent
    result = []
    asr = load(parent/'asr.json')['result']['segments'] if (parent/'asr.json').exists() else []
    for i, row in enumerate(asr):
        phrase = row['text'].strip()
        if phrase:
            result.append(dict(id='s'+str(i), kind='spoken', startMs=round(1000*row['start']),
                               endMs=round(1000*row['end']), text=phrase))
    # Preserve the complete OCR in the manifest. Keep separate lines here so a
    # bottle label above the stove cannot become part of the narrator's sentence.
    last = {}
    for i, frame in enumerate(load(parent/'ocr.json')):
        for number,line in enumerate(frame['lines']):
            phrase = line['text'].strip()
            if not ZH.search(phrase):
                continue
            previous = last.get(phrase)
            if previous and frame['timeMs']-previous['endMs'] <= 600:
                previous['endMs'] = frame['timeMs']
                continue
            entry = dict(id=f't{i}_{number}',kind='subtitle',startMs=frame['timeMs'],endMs=frame['timeMs'],text=phrase)
            last[phrase] = entry
            result.append(entry)
    return sorted(result, key=lambda row:row['startMs'])


def contact_sheet(parent, frames, target):
    from PIL import Image, ImageDraw, ImageOps
    count = min(8,len(frames))
    if not count:
        return
    sheet = Image.new('RGB',(4*240,((count+3)//4)*210),'white')
    draw = ImageDraw.Draw(sheet)
    for index in range(count):
        frame = frames[round(index*(len(frames)-1)/max(1,count-1))]
        with Image.open(parent/frame['path']) as im:
            tile = ImageOps.contain(im,(240,185))
            x,y = index%4*240,index//4*210
            sheet.paste(tile,(x,y))
            draw.text((x,y+185),str(frame['timeMs'])+'ms',fill='black')
    sheet.save(target)


def resolve_observations(reading, rows):
    """Resolve each quoted phrase in its source window, independent of model numbering."""
    def normalize(value):
        return ''.join(re.findall(r'[\w]', unicodedata.normalize('NFKC', value))).lower()

    texts = [(normalize(row['text']),row['id']) for row in rows]

    def resolve(refs):
        found=[]
        for ref in refs:
            ref=str(ref).strip()
            quote=normalize(ref)
            if len(quote)>=2 and not quote.isdigit():
                # A full line may also occur inside a later, longer line.
                # Only fall back to substring search for a partial quote.
                exact = [key for text,key in texts if quote==text]
                found.extend(exact or (key for text,key in texts if quote in text))
        return list(dict.fromkeys(found))[:12]

    reading['titleRefs'] = resolve(reading['titleRefs'])
    by_id = {r['id']:r for r in rows}
    for fields in (reading['ingredients'],reading['steps']):
        repeated = collections.defaultdict(list)
        for field in fields:
            ids = field['refs'] = resolve(field['refs'])
            if len(ids)>1:
                repeated[field.get('name'),field.get('amount'),field.get('action'),tuple(sorted(ids))].append(field)
        # An exact quote can recur in a later step. Match identical claims to
        # distinct occurrences, keeping speech and captions together.
        for duplicates in repeated.values():
            if len(duplicates)<2:
                continue
            ids = duplicates[0]['refs']
            events = _event_groups([(None,[k]) for k in ids],by_id)
            if len(events)==1:
                continue
            if len(events)!=len(duplicates):
                raise ValueError('重复引句与原片用次不符，需核对原片')
            for field,(refs,_) in zip(duplicates,events):
                field['refs'] = [k for k in by_id if k in refs]
    return reading


def reader_observations(raw):
    speech = [r for r in raw if r['kind']=='spoken']
    captions = [r for r in raw if r['kind']=='subtitle']
    # Recover brief caption lines that agree with speech. The second pass
    # retains stable screen text and captions in gaps between spoken phrases.
    selected = {r['id']:r for r in speech}
    for r in speech:
        near = [c for c in captions if c['startMs'] <= r['endMs']+500 and c['endMs'] >= r['startMs']-500]
        if not near:
            continue
        score = lambda c:SequenceMatcher(None,r['text'],c['text']).ratio()
        caption = max(near,key=score)
        if score(caption) >= 0.24:
            selected[caption['id']] = caption
    for c in captions:
        # At 2 Hz, unchanged text in two sampled frames is evidence in its own
        # right: a dosage card may occupy several rows while unrelated audio plays.
        if c['endMs']-c['startMs']>=450 or not any(r['startMs']<=c['endMs'] and r['endMs']>=c['startMs'] for r in speech):
            selected[c['id']]=c
    return sorted(selected.values(),key=lambda r:r['startMs'])


def read_segments(manifest, directory, reader, title_hint=None):
    raw = observations(manifest)
    frames = load(manifest.parent/'frames.json')
    duration = load(manifest)['source']['durationMs']
    readings = []
    cleaned = reader_observations(raw)
    windows = []
    start = 0
    while start < duration:
        end = min(duration,start+180000)
        while end-start>15000 and sum(len(r['text'])+10 for r in cleaned if start<=r['startMs']<end)>4800:
            end = start+(end-start)//2
        windows.append((start,end))
        start=end
    for start,end in windows:
        rows = [r for r in cleaned if start<=r['startMs']<end]
        part = directory/f'part-{start}.json'
        if part.exists():
            readings.append((load(part), {r['id'] for r in rows}))
            continue
        sheet = directory/f'frames-{start}.jpg'
        contact_sheet(manifest.parent,[f for f in frames if start <= f['timeMs'] < end],sheet)
        body = ('读完本段。refs 须逐字复制能证明本字段的短句，保留原字，方便回查。不要引用背景包装。'
                '不能将背景包装误当食材；勺数、时间、火候按原话。菜名取能核实的最具体名称。'
                '先写完整材料（含调味），后按实际顺序完整写做法，每步含食材和动作。\n')
        body += '【字幕】和【口播】分别标注。屏幕上并列的配方请逐行阅读。遇到背景歌，按画中做法阅读。引句不含标签。\n'
        if title_hint:
            # A catalog caption helps identify the dish. Only timed observations
            # are passed into resolve_observations and can support a field.
            hint = ' '.join(title_hint.split())[:140]
            body += f'收藏卡片的定位线索（不可作引文）：{hint}。菜名仍须出现在原片中。\n'
        body += ('同一食材分次使用时逐次列出各自用量和对应动作的原句。'
                 '同一处口播与字幕的用量冲突时，分别引用两种读数，不要猜哪一个对。'
                 '口播与字幕同处但字不同时，看清画面再取词；不要把两种听写列为两种食材。'
                 '从动作句提取食材，成串调味分项列出且都引用该句；无法判断的字词不要猜。\n')
        body += '\n'.join(('【字幕】' if r['kind']=='subtitle' else '【口播】')+r['text'] for r in rows)
        reading = command([reader],json.dumps({'text':body,'image':str(sheet) if sheet.exists() else None}),timeout=240)
        reading = resolve_observations(reading, rows)
        dump(part, reading)
        readings.append((reading,{r['id'] for r in rows}))
    return raw,readings


def _compact(text):
    return ''.join(unicodedata.normalize('NFKC',text).split())


def _same_event(left, right, allow_drift=True):
    # Allow speech one sample (2 Hz) of drift against subtitles. Unlocated
    # mentions cannot establish distinct additions.
    if not all('startMs' in row and 'endMs' in row for row in (left,right)):
        return True
    if allow_drift and {left.get('kind'),right.get('kind')}=={'spoken','subtitle'}:
        return left['startMs'] <= right['endMs']+500 and right['startMs'] <= left['endMs']+500
    # Same-track segments are half-open. A single OCR sample is still a point.
    def end(row):
        return max(row['endMs'],row['startMs']+1)
    return left['startMs'] < end(right) and right['startMs'] < end(left)


def _same_use(left, right, observations):
    # A caption cannot bridge two disjoint utterances. Multiple captions
    # can, however, describe the same utterance without overlapping each other.
    a = [observations[k] for k in left if observations[k].get('kind')=='spoken']
    b = [observations[k] for k in right if observations[k].get('kind')=='spoken']
    if a and b:
        return any(_same_event(x,y) for x in a for y in b)
    return any(_same_event(observations[a],observations[b]) for a in left for b in right)


def _matching_events(groups, ids, observations, timed=True):
    # Compare all channels when looking for corroboration or a conflict.
    # Direct citations and actual overlap outrank the 2 Hz drift allowance.
    matches = [i for i,(refs,_) in enumerate(groups) if refs.intersection(ids)]
    if not matches and timed:
        for drift in (False,True):
            matches = [i for i,(refs,_) in enumerate(groups)
                       if any(_same_event(observations[a],observations[b],drift) for a in refs for b in ids)]
            if matches:
                break
    return matches


# Source comparison only. Never supply a dose to a candidate from this
# pattern and never convert between units to reconcile a disagreement.
_NUMBER = r'(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百千万零〇半]+)'
_DOSE = (r'(?:大约|大概|约|近|至少|至多|差不多)?(?:' + _NUMBER + r'(?:[-~至到]' + _NUMBER + r')?'
         r'(?:千克|公斤|毫升|克|斤|两|升|[大小]?(?:杯|勺|匙|碗|把|撮)|茶匙|汤匙|滴|颗|只|个|根|块|片|段|瓣|条|张|罐|包|瓶|%|倍|成|kg|g|ml|L)'
         r'(?:左右|上下|以上|以下|以内|多)?|适量|少许|一点|若干)')


_COOKING_VERBS = re.compile('烧油|燒油|烧开|燒開|控干|控乾|打散|打蓉|炝锅|熗鍋|慢烘|揭开锅盖|揭開鍋蓋|晾凉|晾涼|来点|來點|下锅|下鍋|出锅|出鍋|收汁|煎|煮|蒸|烤|炒|炸|焖|燜|炖|燉|泡|洗|切|拌|搅|攪|加|放|倒|入|翻|捞|撈|撒|刷|淋|腌|醃|压|壓|剥|剝|煸|煨|摊|攤|煲|烫|燙|焯|揉|擀|夹|夾|挤|擠|盛|裝|装|沥|瀝|捏|煸|剁')


def _event_groups(mentions, observations):
    # Establish the spoken intervals before attaching any caption-only
    # claims. Otherwise drift can win just because a subtitle arrived first.
    def source_order(mention):
        amount,ids = mention
        caption_only = all(observations[k].get('kind')=='subtitle' for k in ids)
        return caption_only,min(observations[k].get('startMs',0) for k in ids),sorted(ids),amount or ''

    groups = []
    for amount,ids in sorted(mentions,key=source_order):
        refs = set(ids)
        amounts = {_compact(amount):amount} if amount else {}
        for i in reversed(_matching_events(groups,ids,observations)):
            if not _same_use(groups[i][0],refs,observations):
                continue
            prior_refs,prior_amounts = groups.pop(i)
            refs.update(prior_refs)
            amounts.update(prior_amounts)
        groups.append((refs,amounts))
    return sorted(groups,key=lambda group:min(observations[k].get('startMs',0) for k in group[0]))


def _use_groups(name, groups, steps, observations):
    """Keep separately evidenced additions, not each reference in an ingredient list or recap."""
    if len(groups)==1:
        return groups

    # A later use of the prepared garlic need not be another quantity of
    # garlic. Split only when a distinct operation supports each addition.
    distinct = set()
    for step in steps:
        matches = _matching_events(groups,step['evidenceIds'],observations,timed=name in step['action'])
        if len(matches)==1:
            distinct.add(matches[0])
    uses = [i for i,(refs,amounts) in enumerate(groups)
            if i in distinct and (amounts or any(re.search('[另再][取加放]',observations[k]['text'])
                                                 for k in refs))]
    # An explicit second addition does not supply a missing first amount.
    if uses and min(distinct)<uses[0]:
        uses.insert(0,min(distinct))
    uses = [groups[i] for i in uses]
    all_amounts = {k:v for _,amounts in groups for k,v in amounts.items()}
    if uses and all_amounts.keys()=={k for _,amounts in uses for k in amounts}:
        return uses
    # A lone recap can corroborate a dose. A conflicting one is reviewed
    # together with the action, not silently added or chosen by input order.
    return [(set().union(*(refs for refs,_ in groups)),all_amounts)]


def _ingredient_uses(name, mentions, steps, observations):
    label = re.escape(_compact(name))
    dose = re.compile(r'(?:^|[,。;、:取用加放把将先]|加入|放入|倒入|准备)'
                      r'(?:'+label+'(?P<pause>,)?[:为共用]?[(]?('+_DOSE+')|('+_DOSE+')的?'+label+')')
    # Check even an omitted channel. Unrelated numbers and ingredients
    # with a shared suffix (such as 油 and 酱油) are not competing quantities.
    groups = _event_groups(mentions,observations)
    named = {}
    ambiguous = set()
    nearby = [set() for _ in groups]
    for key,obs in observations.items():
        text = _compact(obs['text'])
        found = []
        for match in dose.finditer(text):
            found.append(match[2] or match[3])
            # A pause can start a new item ("大蒜，15克生姜"). Keep that
            # number for conflict detection but do not use it as proof.
            tail = text[match.end():]
            if match['pause'] and re.match(r'\w',tail) and not _COOKING_VERBS.match(tail):
                ambiguous.add(key)
        if found:
            named[key] = found
            for i in _matching_events(groups,[key],observations):
                nearby[i].add(key)

    def checked_row(refs, amounts, sources):
        # A nearby number may describe a different ingredient in the same
        # utterance. Require a complete name-and-dose match in a cited row.
        supported = all(any(a in named.get(k,()) for k in refs-ambiguous) for a in amounts)
        checked = set(amounts).union(*(named[k] for k in sources))
        # Two doses inside one utterance cannot be split by timestamp. Keep
        # their multiplicity even when their wording and quantities agree.
        repeated = any(len(named[k])>1 for k in sources)
        pending = repeated or not supported or len(checked)>1 or (not amounts and bool(checked))
        if pending:
            refs = refs.union(sources)
        amount = None if pending else next(iter(amounts.values()),None)
        row = dict(name=name,rawQuantity=amount,quantityState='stated' if amount else 'not_stated',
                   evidenceIds=[k for k in observations if k in refs])
        if pending:
            reason = '同段多次用量需核对原片：' if repeated else '用量需核对原片：'
            row.update(quantityState='not_checked', uncertainty=dict(kind='amount',
                       text=reason+' / '.join(sorted(checked))))
        return row

    # A blank model amount is not evidence that the source was silent. Only
    # discard recaps once every cited event has passed its own source check.
    rows = [checked_row(refs,amounts,sources) for (refs,amounts),sources in zip(groups,nearby)]
    if len(rows)==1 or any(row['quantityState']=='not_checked' for row in rows):
        return rows
    return [checked_row(refs,amounts,()) for refs,amounts in _use_groups(name,groups,steps,observations)]


def combine(raw, readings, source):
    observations_by_id = {r['id']:r for r in raw}
    ingredients, steps, titles = collections.defaultdict(list),[],[]
    uncited_ingredients, uncited_steps = set(), set()
    for part, allowed in readings:
        def valid(refs):
            return list(dict.fromkeys(ref for ref in refs if ref in allowed))
        title = part['title'].strip()
        refs = valid(part['titleRefs'])
        if title and refs and title not in ['未提及','未知','无','未说明','未明确']:
            titles.append((title,refs))
        for row in part['ingredients']:
            refs = valid(row['refs'])
            name = row['name'].strip()
            if not refs or not name:
                if name:
                    uncited_ingredients.add(name)
                continue
            amount = row['amount'].strip()
            is_measure = re.search(r'[克斤两公斤毫升杯勺匙碗把撮滴颗只个根块片段瓣条张罐包瓶%％倍成]|适量|少许|一点|若干|\d\s*(?:kg|g|ml|L)',amount)
            ingredients[name].append((amount if is_measure else None,refs))
        for row in part['steps']:
            refs = valid(row['refs'])
            action = row['action'].strip()
            if action and not refs:
                uncited_steps.add(action)
            if refs and action and not any(s['action']==action and _same_use(s['evidenceIds'],refs,observations_by_id)
                                           for s in steps):
                steps.append(dict(order=len(steps)+1,action=action,evidenceIds=refs))
    missing_names = sorted(uncited_ingredients - ingredients.keys())
    missing_actions = sorted(uncited_steps - {s['action'] for s in steps})
    if missing_names:
        raise ValueError('食材没有原文：'+missing_names[0])
    if missing_actions:
        raise ValueError('步骤没有原文：'+missing_actions[0])
    if not titles or not ingredients or not steps:
        raise ValueError('needs_source_reading: insufficient evidence for recipe title, ingredients or method')
    if all('startMs' in r for r in raw):
        steps.sort(key=lambda step:min(observations_by_id[k]['startMs'] for k in step['evidenceIds']))
        for order, step in enumerate(steps, 1):
            step['order'] = order
    uses = [row for name,mentions in ingredients.items() for row in _ingredient_uses(name,mentions,steps,observations_by_id)]
    if all('startMs' in r for r in raw):
        uses.sort(key=lambda row:min(observations_by_id[k]['startMs'] for k in row['evidenceIds']))
    title,refs = titles[0]
    return dict(status='needs_human_review',classification='recipe',sourceSha256=source['sha256'],title=title,titleEvidenceIds=refs,
                ingredients=uses,steps=steps,approvedForMenu=False,approvedForProcurement=False,
                unresolved=['本机模型整理的候选，食材名称、字幕误识和用量请对照原片核实。'])


def capture_rows(raw):
    if len(raw)<=1000:
        return raw
    # Compact adjacent observations of the same type, preserving words and
    # elapsed time over the complete clip. Exact per-frame artifacts stay local.
    rows = []
    for kind in ('spoken','subtitle'):
        group = [r for r in raw if r['kind']==kind]
        batch = max(1,(len(group)+479)//480)
        for offset in range(0,len(group),batch):
            chunk=group[offset:offset+batch]
            rows.append(dict(id=f'{kind}_{offset}',kind=kind,startMs=chunk[0]['startMs'],
                             endMs=max(r['endMs'] for r in chunk),text=' / '.join(r['text'] for r in chunk)))
    return sorted(rows,key=lambda r:r['startMs'])


def title_issue(title, cited_rows, raw):
    def words(value):
        return ''.join(re.findall(r'\w', unicodedata.normalize('NFKC', value))).casefold()

    name = words(title)
    matches = [row for row in cited_rows if name and name in words(row['text'])]
    if not matches:
        return '菜名缺少对应原文：' + title
    if len(name) < 3 or any(row.get('kind') != 'spoken' for row in matches):
        return None

    # A short dish-name caption can disambiguate one wrongly transcribed character.
    for row in matches:
        captions = [words(other['text']) for other in raw if other.get('kind') == 'subtitle'
                    and other['endMs'] >= row['startMs'] and other['startMs'] <= row['endMs']]
        if any(name in caption for caption in captions):
            return None
        if any(len(caption) == len(name) and sum(a != b for a,b in zip(caption,name)) == 1 for caption in captions):
            return '口播和同期字幕的菜名不同：' + title
    return None


def audit(candidate,raw,author=None):
    """Ambiguous model output remains a local suggestion beside its evidence."""
    lookup={r['id']:r for r in raw}
    def cited(row):
        return ''.join(lookup[k]['text'] for k in row['evidenceIds'])
    def characters(words):
        return set(re.findall(r'[\u3400-\u9fff0-9]',words))-set('将把再至后并中然后就它的一')
    defects=[]
    title=candidate.get('title','').strip()
    if title and author and len(title)>1 and title in author:
        defects.append('菜名与作者署名重复：'+title)
    if title:
        issue = title_issue(title, [lookup[k] for k in candidate['titleEvidenceIds']], raw)
        if issue:
            defects.append(issue)
    for row in candidate['ingredients']:
        if row.get('quantityState')=='not_checked':
            defects.append(row['name']+'用量需核对原片')
        if len(row['name'])==1 and row['name'] not in '油盐鹽糖醋水葱蔥姜薑蒜蛋面麵粉米肉鱼魚虾蝦茶酒奶酱醬瓜豆':
            defects.append('单字食材需看原片：'+row['name'])
        name=characters(row['name'])
        words=characters(cited(row))
        if not name or len(name & words)<max(1,0.65*len(name)):
            defects.append('食材未核对：'+row['name'])
    for row in candidate['steps']:
        action=characters(row['action'])
        text=cited(row)
        if not _COOKING_VERBS.search(text) or not action or len(action & characters(text))<0.55*len(action):
            defects.append('步骤未核对：'+row['action'])
    # Different named additions at the same instant are often a Whisper
    # homophone versus an on-screen caption. Keep the clip for direct reading.
    additions = []
    for step in candidate['steps']:
        match = re.fullmatch(r'(?:放入|加入|倒入)([\u3400-\u9fff]{1,8})',step['action'])
        if match:
            for key in step['evidenceIds']:
                r=lookup[key]
                if 'startMs' in r:
                    additions.append((match[1],r))
    for n,(name,row) in enumerate(additions):
        for other,ref in additions[n+1:]:
            if (name!=other and name not in other and other not in name and row['kind']!=ref['kind']
                    and row['startMs']<ref['endMs']+250 and ref['startMs']<row['endMs']+250
                    and name not in ref['text'] and other not in row['text']):
                defects.append('同一处口播和字幕的食材不同：'+name+' / '+other)
                return defects
    if len(candidate['steps'])<2:
        defects.append('缺少连续做法')
    return defects


def attach_verified_images(args, directory, candidate_id):
    if not args.apply or not (directory/'illustrations.json').is_file():
        return
    receipt = command(['node', HERE.parent/'import-candidate-illustrations.mjs',
                       '--api-base', args.base, '--artifact-dir', directory,
                       '--candidate-id', candidate_id, '--apply'])
    dump(directory/'illustrations-receipt.json', receipt)


def process(item,args,reader):
    work = item['contentId']
    if not re.fullmatch(r'[0-9]{15,22}',work):
        raise ValueError('invalid work ID')
    acq = command([args.f2_python,HERE/'f2-acquire.py','--work-id',work,'--cache',args.cache/'media-cache','--f2-source',args.f2_source])
    prep = command([sys.executable,HERE/'prepare.py','--media',acq['mediaPath'],'--cache',args.cache/'evidence',
                    '--asr-python',args.asr_python,'--asr-model',args.asr_model])
    manifest = Path(prep['manifestPath'])
    info = load(manifest)
    if args.prepare_only:
        return {'state':'evidence_ready','manifest':str(manifest),'media':acq['mediaPath']}
    media = info['source']
    directory = args.cache/'readings'/work/(prep['cacheKey']+'-'+VERSION)
    directory.mkdir(parents=True,exist_ok=True)
    source = {**media,'sourceUrl':item['url'],'workId':work,'accessMethod':'f2','byteCount':media['bytes'],
              'localMediaPath':acq['mediaPath'],'analysisCoverage':{k:info['coverage'][k] for k in
              ['audioProcessedThroughMs','frameCount','lastFrameMs','maxFrameGapMs']},'preprocessingManifestPath':str(manifest)}
    raw = observations(manifest)
    dump(directory/'source.json',source)
    dump(directory/'capture-evidence.json',capture_rows(raw))
    invocation = ['node',HERE.parent/'import-video-candidate.mjs','--api-base',args.base,'--item-id',item['id'],
                  '--source',directory/'source.json','--media',acq['mediaPath'],'--source-method','f2']
    if args.originals_dir:
        invocation.extend(['--originals-dir',args.originals_dir])
    mode = [] if args.apply else ['--dry-run']
    receipt = command(invocation+['--capture-only','--evidence',directory/'capture-evidence.json']+mode)
    dump(directory/('capture-receipt.json' if args.apply else 'capture-validation.json'),receipt)
    verified = args.cache/'verified'/work
    if (verified/'candidate.json').is_file():
        # The existing import tool rechecks source hash, ingredient and step
        # references, and approval flags against this freshly resolved favorite.
        result = command(invocation + ['--evidence', verified/'evidence.json',
                                       '--candidate', verified/'candidate.json'] + mode)
        if args.apply:
            dump(verified/'local-import-receipt.json', result)
            attach_verified_images(args, verified, result['candidateId'])
        dump(directory/('import.json' if args.apply else 'validation.json'), result)
        return {'state':'imported' if args.apply else 'validated', 'directory':str(verified), **result}
    try:
        raw,parts = read_segments(manifest,directory,reader,item.get('cardAlt'))
        candidate = combine(raw,parts,source)
        cited = set(candidate['titleEvidenceIds'])
        for row in candidate['ingredients']+candidate['steps']:
            cited.update(row['evidenceIds'])
        evidence = raw if len(raw)<=1000 else [r for r in raw if r['id'] in cited]
        dump(directory/'evidence.json',evidence)
        dump(directory/'candidate.json',candidate)
        defects=audit(candidate,raw,item.get('author'))
        if defects:
            dump(directory/'needs-reading.json',defects)
            raise ValueError('核对未通过：'+defects[0])
    except (ValueError,subprocess.SubprocessError) as error:
        return {'state':'evidence_only','reason':str(error)[:300],'directory':str(directory),**receipt}
    invocation.extend(['--evidence',directory/'evidence.json','--candidate',directory/'candidate.json'])
    result = command(invocation + mode)
    dump(directory/('import.json' if args.apply else 'validation.json'),result)
    return {'state':'imported' if args.apply else 'validated','directory':str(directory),**result}


def resumable_results(rows, prior, reader_profile=None):
    """Only retain completed work still represented in this local inbox."""
    result = {}
    for row in rows:
        work = row['contentId']
        saved = prior.get(work, {})
        state = saved.get('state')
        candidate_id = (row.get('candidateSummary') or {}).get('candidateId')
        if state in ('imported', 'gallery_recipe') and candidate_id and saved.get('candidateId') == candidate_id:
            result[work] = saved
        elif state in ('evidence_only', 'gallery_evidence') and saved.get('captureId') and row['state'] == 'evidence_ready':
            if state == 'gallery_evidence' or reader_profile is None or saved.get('readerProfile') == reader_profile:
                result[work] = saved
        elif state == 'existing' and saved.get('previousState') == row['state'] and (candidate_id or row['state'] in ('approved','rejected','non_recipe')):
            result[work] = saved
    return result


def inbox_counts(rows):
    counts = dict(recipes=0, sourceOnly=0, unavailable=0, skipped=0, pending=0)
    for row in rows:
        state = row['state']
        candidate = (row.get('candidateSummary') or {}).get('status')
        if state == 'non_recipe' or (candidate or state) == 'rejected':
            key = 'skipped'
        elif candidate in ('needs_review', 'approved'):
            key = 'recipes'
        elif state == 'evidence_ready':
            key = 'sourceOnly'
        elif state in ('unavailable', 'blocked_auth'):
            key = 'unavailable'
        else:
            key = 'pending'
        counts[key] += 1
    return counts


def batch_status(cache):
    busy = False
    lock_file = cache/'folder.lock'
    if lock_file.is_file():
        with lock_file.open('r') as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                busy = True
    report_file = cache/'folder-report.json'
    report = load(report_file) if report_file.is_file() else {}
    counts = collections.Counter(item['state'] for item in report.get('items', {}).values())
    return {'running':busy, 'total':report.get('total',0), 'processed':sum(counts.values()),
            'candidates':counts['imported']+counts['gallery_recipe'], 'existing':counts['existing'],
            'evidence':counts['evidence_only']+counts['gallery_evidence'], 'failed':counts['needs_attention'],
            'updatedAt':report.get('updatedAt')}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--base',choices=['http://127.0.0.1:4391','http://127.0.0.1:4392'],default='http://127.0.0.1:4391')
    cli.add_argument('--originals-dir',type=Path,default=Path.home()/'Library/Application Support/CanteenOS/menu-store/originals')
    cli.add_argument('--folder',default='吃的')
    cli.add_argument('--csv',type=Path,help='Import a current export of this folder before reading the inbox')
    cli.add_argument('--claimed-count',type=int,help='Original folder count shown at export time')
    settings_file = Path.home()/'.config/canteenos/favorites.json'
    paths = load(settings_file) if settings_file.is_file() else {}
    for key in ['f2-python','f2-source','asr-python','asr-model','cache']:
        cli.add_argument('--'+key,required=key not in paths,type=Path,default=paths.get(key))
    cli.add_argument('--work-id',action='append')
    cli.add_argument('--notes-only',action='store_true')
    cli.add_argument('--reread-sources',action='store_true',
                     help='Retry source-only videos with the selected reader and ASR model, resuming matching results')
    cli.add_argument('--status',action='store_true',help='Print local batch counts and exit')
    cli.add_argument('--if-idle',action='store_true',help='Return immediately if another batch is running')
    cli.add_argument('--from-index',type=int,default=1)
    cli.add_argument('--to-index',type=int)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument('--apply',action='store_true')
    mode.add_argument('--prepare-only',action='store_true')
    args = cli.parse_args()
    args.cache = args.cache.resolve()
    if args.cache.is_relative_to(HERE.parents[3]) or any((p/'.git').exists() for p in [args.cache,*args.cache.parents]):
        cli.error('Choose a cache directory outside source control')
    if args.status:
        status = batch_status(args.cache)
        status['inbox'] = inbox_counts(folder_items(args.base, args.folder))
        print(json.dumps(status))
        return 0
    args.cache.mkdir(parents=True,exist_ok=True,mode=0o700)
    with (args.cache/('prepare.lock' if args.prepare_only else 'folder.lock')).open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | (fcntl.LOCK_NB if args.if_idle else 0))
        except BlockingIOError:
            print(json.dumps({'accepted':False,'running':True}),flush=True)
            return 0
        swift = HERE/'read-recipe.swift'
        reader = args.cache/('reader-'+hashlib.sha256(swift.read_bytes()).hexdigest()[:12])
        if not (args.prepare_only or args.notes_only) and not reader.exists():
            subprocess.run(['swiftc','-parse-as-library',str(swift),'-o',str(reader)],check=True)
        if args.csv:
            if args.claimed_count is None or args.claimed_count<0:
                cli.error('--csv requires the displayed --claimed-count')
            with args.csv.open(encoding='utf-8-sig',newline='') as f:
                catalog=list(csv.DictReader(f))
            if not catalog or any(row.get('folder')!=args.folder for row in catalog):
                cli.error('The CSV must contain only the selected folder')
            importer=[sys.executable,HERE.parent/'import-douyin-favorites.py',args.csv,'--base',args.base,'--claimed-count',str(args.claimed_count)]
            prepared=command(importer)
            if prepared['prepare'].get('rejectedCount'):
                cli.error('The KB rejected rows in the CSV export')
            if args.apply:
                subprocess.run([*importer,'--apply'],stdout=subprocess.DEVNULL,check=True)
            elif not args.prepare_only:
                print('CSV checked; new favorites enter the local inbox with --apply',flush=True)
        rows = folder_items(args.base,args.folder)
        rows = [item for item in rows if item['index']>=args.from_index and (not args.to_index or item['index']<=args.to_index)]
        if args.work_id:
            rows = [x for x in rows if x['contentId'] in args.work_id]
            if len(rows)!=len(set(args.work_id)):
                cli.error('Selected work is absent from this folder')
        if args.notes_only:
            rows = [item for item in rows if item['kind']=='note']
        report_name = 'folder-report.json'
        if args.prepare_only: report_name = 'preparation-report.json'
        elif args.notes_only: report_name = 'gallery-report.json'
        elif args.work_id: report_name = 'work-report.json'
        elif args.from_index!=1 or args.to_index: report_name = f'folder-{args.from_index}-{args.to_index or "last"}.json'
        results = {}
        reader_profile = VERSION + ':' + str(args.asr_model.resolve())
        if args.apply and report_name == 'folder-report.json' and (args.cache/report_name).is_file():
            prior = load(args.cache/report_name)
            if (prior.get('mode')=='apply' and prior.get('folder')==args.folder
                    and prior.get('base','http://127.0.0.1:4391')==args.base):
                results = resumable_results(rows, prior['items'], reader_profile if args.reread_sources else None)
                # Give a pending private illustration import its normal replay path.
                for row in rows:
                    verified = args.cache/'verified'/row['contentId']
                    if (verified/'illustrations.json').is_file() and not (verified/'illustrations-receipt.json').is_file():
                        results.pop(row['contentId'], None)
        if not args.apply and not args.prepare_only:
            report_name = 'validation-' + report_name
        if args.apply:
            dump(args.cache/report_name, {'folder':args.folder,'base':args.base,'mode':'apply','total':len(rows),
                 'updatedAt':datetime.now(timezone.utc).isoformat(),'items':results})
        if args.if_idle:
            print(json.dumps({'accepted':True,'running':True}),flush=True)
            # The UI only waits for this receipt. Closing its connection or
            # restarting the web server must not interrupt the batch.
            with open(os.devnull, 'w') as sink:
                os.dup2(sink.fileno(), sys.stdout.fileno())
        for row in rows:
            work = row['contentId']
            if work in results:
                continue
            try:
                if row.get('candidateSummary') or row['state'] in ('approved','rejected','non_recipe'):
                    result = {'state':'existing','previousState':row['state']}
                    verified = args.cache/'verified'/work
                    prior = verified/'local-import-receipt.json'
                    if row['state']=='needs_review' and prior.exists() and not (verified/'illustrations-receipt.json').exists():
                        attach_verified_images(args, verified, load(prior)['candidateId'])
                else:
                    result = read_note(row,args,command,dump) if row['kind']=='note' else process(row,args,reader)
            except (OSError,ValueError,subprocess.SubprocessError) as error:
                result = {'state':'needs_attention','reason':str(error)[:500]}
            if result['state'] == 'evidence_only':
                result['readerProfile'] = reader_profile
            results[work] = result
            report = {'folder':args.folder,'base':args.base,'mode':'prepare' if args.prepare_only else ('apply' if args.apply else 'dry-run'),'total':len(rows),
                      'updatedAt':datetime.now(timezone.utc).isoformat(),'items':results}
            dump(args.cache/report_name,report)
            print(work,result['state'],result.get('reason',''),flush=True)
        print(dict(collections.Counter(r['state'] for r in results.values())))
        return int(any(r['state']=='needs_attention' for r in results.values()))


if __name__ == '__main__':
    raise SystemExit(main())
