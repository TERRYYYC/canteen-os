"""Capture verified public gallery body and page OCR in the local favorites inbox."""
import json
from pathlib import Path
import uuid
import subprocess
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent


def post_item(base, item_id, action, body):
    data = json.dumps(body,ensure_ascii=False).encode()
    request = Request(f'{base}/api/v1/favorites/items/{item_id}/{action}',data=data,
                      headers={'Content-Type':'application/json','X-KB-Client':'agent'})
    with urlopen(request,timeout=30) as response:
        return json.load(response)['id']


def read_note(item,args,command,dump):
    result = command([args.f2_python,HERE/'f2-note.py','--work-id',item['contentId'],
                      '--cache',args.cache/'gallery','--f2-source',args.f2_source])
    post_file = Path(result['post'])
    post = json.loads(post_file.read_text())
    root = post_file.parent
    index = [{'path':image['path'],'timeMs':n,'sourceTimeMs':n} for n,image in enumerate(post['images'])]
    ocr = root/'ocr.json'
    if not ocr.exists():
        dump(root/'pages.json',index)
        temp = root/'pages-ocr.tmp'
        subprocess.run(['swift',HERE/'ocr.swift',root/'pages.json',temp],check=True,timeout=600,capture_output=True)
        parsed = json.loads(temp.read_text())
        if len(parsed)!=len(index) or any(row.get('error') or row['frame']!=entry['path'] for row,entry in zip(parsed,index)):
            raise ValueError('Incomplete gallery OCR')
        temp.replace(ocr)
    rows = json.loads(ocr.read_text())
    segments = [{'kind':'post_text','locator':'作品正文','text':post['body']}] if post['body'].strip() else []
    for n,page in enumerate(rows,1):
        lines='\n'.join(line['text'] for line in page['lines']).strip()
        if lines:
            segments.append({'kind':'image_text','locator':f'图文第 {n} 页','text':lines})
    if not segments:
        raise ValueError('No readable gallery text')
    body={'method':'manual_post','status':'ready','evidence':{'sourceUrl':item['url'],'segments':segments}}
    dump(root/'capture.json',body)
    result={'state':'gallery_evidence','pages':len(rows),'segments':len(segments),'source':str(post_file)}
    if args.apply:
        result['captureId']=post_item(args.base,item['id'],'captures',body)
        checked = root/'recipe.json'
        if checked.exists():
            recipe=make_proposal(item,segments,json.loads(checked.read_text()),result['captureId'])
            result['candidateId']=post_item(args.base,item['id'],'candidates',recipe)
            result['state']='gallery_recipe'
    return result


def make_proposal(item,segments,reading,capture_id):
    """Only field quotes present in this exact gallery can enter a recipe."""
    by_locator = {s['locator']:s['text'] for s in segments}
    def field(row):
        if not row['quote'] or row['quote'] not in by_locator.get(row['locator'],''):
            raise ValueError('Recipe reference is absent from gallery')
        return {k:row[k] for k in ['locator','quote']}
    def identity(kind,index):
        return str(uuid.uuid5(uuid.NAMESPACE_URL,item['url']+'/'+kind+'/'+str(index)))
    ingredients=[{'id':identity('ingredient',n),'name':{'zh':r['name']},
                  **({'originalAmount':r['amount']} if r.get('amount') else {})} for n,r in enumerate(reading['ingredients'])]
    steps=[{'id':identity('step',n),'text':{'zh':r['action']}} for n,r in enumerate(reading['steps'])]
    return {'captureId':capture_id,'recipe':{'recipeFormatVersion':'3','title':{'zh':reading['title']['name']},
            'ingredients':ingredients,'steps':steps,'sources':[],'assets':[]},
            'fieldEvidence':{'title':field(reading['title']),'ingredients':list(map(field,reading['ingredients'])),
                             'steps':list(map(field,reading['steps']))},
            'imageCandidates':[],'unresolved':reading.get('unresolved',[])}
