import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

function imageMime(bytes) {
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return 'image/jpeg';
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'image/webp';
  if (['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6))) return 'image/gif';
  if (bytes.toString('ascii',4,8)==='ftyp' && ['avif','avis'].includes(bytes.toString('ascii',8,12))) return 'image/avif';
  throw new Error('Unsupported gallery image format');
}

export async function readGalleryPage(cache, work, number) {
  if (!/^\d{1,24}$/.test(work) || !Number.isSafeInteger(number) || number<1) return null;
  const dir=join(cache,'gallery',work);
  try {
    const record=JSON.parse(await readFile(join(dir,'post.json'),'utf8'));
    const entry=record.images?.[number-1];
    if (record.workId!==work || !entry || entry.path!=='image-'+number) return null;
    const file=await open(join(dir,entry.path),constants.O_RDONLY|constants.O_NOFOLLOW);
    try {
      const stat=await file.stat();
      if (!stat.isFile() || stat.size>32*1024*1024) throw new Error('Invalid gallery image');
      const bytes=await file.readFile();
      if (createHash('sha256').update(bytes).digest('hex')!==entry.sha256) throw new Error('Gallery page digest mismatch');
      return {bytes,mime:imageMime(bytes),total:record.images.length};
    } finally { await file.close(); }
  } catch (error) {
    if (error.code==='ENOENT') return null;
    throw error;
  }
}
