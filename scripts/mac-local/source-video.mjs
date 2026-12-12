import { constants, createReadStream } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { flags: constants.O_RDONLY | constants.O_NOFOLLOW })) hash.update(bytes);
  return hash.digest('hex');
}

export async function keepOriginal(directory, file, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid video hash');
  await mkdir(directory, {recursive:true, mode:0o700});
  const target = join(directory,digest+'.mp4');
  const temp = await mkdtemp(join(directory,'.incoming-'));
  try {
    const staged = join(temp,'original.mp4');
    await copyFile(file,staged,constants.COPYFILE_FICLONE);
    if (await fileHash(staged) !== digest) throw new Error('Source video hash mismatch');
    try { await link(staged,target); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await fileHash(target) !== digest) throw new Error('Stored original hash mismatch');
    }
  } finally { await rm(temp,{recursive:true,force:true}); }
}

export async function serveOriginal(req,res,directory,digest,role,origin) {
  res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Cache-Control','no-store');
  if (role !== 'admin' && role !== 'chef') { res.writeHead(role ? 403 : 401); res.end(); return; }
  let file;
  try { file = await open(join(directory,digest+'.mp4'),constants.O_RDONLY|constants.O_NOFOLLOW); }
  catch (error) { if (error.code !== 'ENOENT') throw error; res.writeHead(404); res.end(); return; }
  try {
    const info = await file.stat();
    if (!info.isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':info.size,'X-Content-Type-Options':'nosniff'});
    if (req.method === 'HEAD') res.end();
    else await pipeline(file.createReadStream({autoClose:false}),res);
  } finally { await file.close(); }
}
