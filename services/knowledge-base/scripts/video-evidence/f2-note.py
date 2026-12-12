#!/usr/bin/env python3
"""Acquire the body and all still images of one public Douyin gallery."""
import argparse
import asyncio
import hashlib
import importlib.util
import json
import logging
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('acquisition', HERE/'f2-acquire.py')
acquisition = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acquisition)


async def gallery(work, root, source):
    logging.disable(logging.CRITICAL)
    from f2.apps.douyin.handler import DouyinHandler
    from f2.apps.douyin.utils import ClientConfManager, TokenManager
    import httpx
    provenance = acquisition.F2Backend(source).fingerprint()
    root.mkdir(parents=True,exist_ok=True,mode=0o700)
    target = root/work
    if target.exists():
        saved = json.loads((target/'post.json').read_text())
        if saved['workId'] != work or any(acquisition.digest(target/i['path'])!=i['sha256'] for i in saved['images']):
            raise ValueError('Gallery cache failed integrity check')
        return {'post':str(target/'post.json')}
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        # F2 may open its local metadata database in the current directory.
        stage = Path(tmp)/'gallery'
        stage.mkdir()
        os.chdir(tmp)
        kwargs = acquisition.build_f2_kwargs(TokenManager.gen_ttwid,ClientConfManager.headers())
        handler = DouyinHandler(kwargs)
        try:
            detail = await handler.fetch_one_video(work)
            if str(detail.aweme_id)!=work or not detail.images:
                raise ValueError('No matching gallery detail')
            saved = {'workId':work,'body':detail.desc or '', 'author':detail.nickname,'images':[], 'f2':provenance}
            async with httpx.AsyncClient(timeout=30) as client:
                for n, url in enumerate(detail.images,1):
                    parsed = urlsplit(url)
                    if parsed.scheme!='https' or not any((parsed.hostname or '').endswith('.'+d) for d in ('douyinpic.com','byteimg.com','douyincdn.com','douyin.com','bytecdn.cn')):
                        raise ValueError('Unrecognized gallery image host')
                    name = 'image-'+str(n)
                    async with client.stream('GET',url) as image:
                        image.raise_for_status()
                        with (stage/name).open('wb') as file:
                            async for chunk in image.aiter_bytes():
                                file.write(chunk)
                                if file.tell()>32*1024*1024:
                                    raise ValueError('Gallery image too large')
                    saved['images'].append({'path':name,'sha256':acquisition.digest(stage/name)})
            (stage/'post.json').write_text(json.dumps(saved,ensure_ascii=False))
            stage.rename(target)
        finally:
            await handler.downloader.close()
            os.chdir(root)
    return {'post':str(target/'post.json')}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-id',required=True)
    parser.add_argument('--cache',type=Path,required=True)
    parser.add_argument('--f2-source',type=Path,required=True)
    args=parser.parse_args()
    if not re.fullmatch('[0-9]{19}',args.work_id):
        parser.error('Invalid work ID')
    cache=args.cache.resolve()
    if any((p/'.git').exists() for p in [cache,*cache.parents]):
        parser.error('Place the cache outside Git')
    try:
        print(json.dumps(asyncio.run(gallery(args.work_id,cache,args.f2_source.resolve()))))
    except Exception as error:
        print(json.dumps({'stage':'gallery','errorType':type(error).__name__}))
        raise SystemExit(1)
