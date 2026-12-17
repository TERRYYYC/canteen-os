import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { keepOriginal } from './mac-local/source-video.mjs';
import { tmpdir } from 'node:os';
import { LocalRepository } from './mac-local/local-repository.mjs';

test('a local save survives restart, rejects a stale parent and changes readers only after publication', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'canteen-local-repo-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const open = () => new LocalRepository(dir, 'http://127.0.0.1:5180');
  const repo = open();
  const first = await repo.getHeadSha();
  const commit = await repo.getCommit(first);
  const plan = await repo.getFile('data/menu-plans/week-2026-43.json', first);
  const blob = await repo.createBlob(plan.text + '\n');
  const tree = await repo.createTree(commit.treeSha, [{path:'data/menu-plans/week-2026-43.json', mode:'100644',type:'blob',sha:blob}]);
  const saved = await repo.createCommit('save', tree, [first]);
  const stale = await repo.createCommit('concurrent save', tree, [first]);
  assert.equal(await repo.updateRef(saved), true);
  assert.equal(await repo.updateRef(stale), false);
  assert.equal(await open().getHeadSha(), saved);
  assert.equal(JSON.parse(readFileSync(join(dir,'current','build.json'))).commit, first);
  await repo.dispatchWorkflow('', 'main', {request_id:'test-publication'});
  assert.equal(JSON.parse(readFileSync(join(dir,'current','build.json'))).commit, saved);
  assert.equal((await open().listRuns())[0].conclusion, 'success');
});

test('the normal Worker saves and publishes a plan to the local reader without a hosted token', async t => {
  if (!existsSync(new URL('../packages/worker/dist/index.js', import.meta.url))) return t.skip('Build @canteenos/worker to run the HTTP round trip');
  const [{default:worker},{createWorkerServer},{createWebServer},{createHash,randomBytes},{once}] = await Promise.all([
    import('../packages/worker/dist/index.js'),import('./mac-local/worker-server.mjs'),import('./mac-local/web-server.mjs'),
    import('node:crypto'),import('node:events'),
  ]);
  const dir = mkdtempSync(join(tmpdir(),'canteen-local-roundtrip-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const repo = new LocalRepository(dir,'http://127.0.0.1');
  const key = randomBytes(32).toString('base64url');
  const env = {LOCAL_REPOSITORY:repo,TOKEN_HASH_ADMIN:createHash('sha256').update(key).digest('hex')};
  // Bind temporary local ports and close them before constructing Host-bound adapters.
  const {createServer} = await import('node:net');
  async function port() {
    const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
    const n=probe.address().port;await new Promise(r=>probe.close(r));return n;
  }
  const webPort=await port(), apiPort=await port();
  env.ALLOWED_ORIGIN='http://127.0.0.1:'+webPort;
  env.PAGES_BASE_URL=env.ALLOWED_ORIGIN+'/';
  const web=await createWebServer({root:dir,port:webPort,dataDir:repo.output});
  let starts = 0;
  const folder = {
    status:async () => ({running:true}), start:async () => { starts++; return {accepted:true}; },
    galleryPage:async(work,page)=>work==='12345' && page===1 ? {bytes:Buffer.from('image'),mime:'image/webp',total:4} : null,
  };
  const server=createWorkerServer({worker,env,port:apiPort,folder});
  for(const [s,n] of [[web,webPort],[server,apiPort]]) {
    s.listen(n,'127.0.0.1');await once(s,'listening');t.after(()=>s.close());
  }
  const api=(path,options={})=>fetch('http://127.0.0.1:'+apiPort+path,{...options,headers:{Authorization:'Bearer '+key,...options.headers}});
  const endpoint='/local/capabilities';
  const buyer=randomBytes(32).toString('base64url'), chef=randomBytes(32).toString('base64url');
  env.TOKEN_HASH_BUYER=createHash('sha256').update(buyer).digest('hex');
  env.TOKEN_HASH_CHEF=createHash('sha256').update(chef).digest('hex');
  assert.equal((await api(endpoint,{headers:{Authorization:''}})).status,401);
  assert.equal((await api(endpoint,{headers:{Origin:'https://example.invalid'}})).status,403);
  for(const [token,canAccessFavorites] of [[buyer,false],[chef,true],[key,true]]) {
    const response=await api(endpoint,{headers:{Origin:env.ALLOWED_ORIGIN,Authorization:'Bearer '+token}});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'),env.ALLOWED_ORIGIN);
    assert.deepEqual(await response.json(),{canManageKitchen:true,canAccessFavorites});
  }
  const buyerHeaders={Authorization:'Bearer '+buyer};
  for (const path of ['/knowledge/favorites/processing','/knowledge/favorites/gallery/12345/1']) {
    assert.equal((await api(path,{headers:buyerHeaders})).status,403);
  }
  assert.equal((await api('/local/plans',{headers:{Authorization:''}})).status,401);
  assert.equal((await api('/local/plans',{headers:{Origin:'https://example.invalid'}})).status,403);
  const galleryUrl='/knowledge/favorites/gallery/12345/1';
  assert.equal((await fetch('http://127.0.0.1:'+apiPort+galleryUrl)).status,401);
  const gallery=await api(galleryUrl);
  assert.equal(gallery.headers.get('X-Gallery-Pages'),'4');
  assert.equal(gallery.headers.get('Content-Type'),'image/webp');
  assert.equal(await gallery.text(),'image');
  assert.equal((await api('/knowledge/favorites/gallery/12345/2')).status,404);
  const processUrl = '/knowledge/favorites/processing';
  assert.equal((await fetch('http://127.0.0.1:'+apiPort+processUrl)).status, 401);
  assert.equal((await api(processUrl,{method:'POST',headers:{Origin:'http://example.invalid'}})).status, 403);
  assert.equal((await (await api(processUrl)).json()).running, true);
  const operator = await api(processUrl,{method:'POST'});
  assert.equal(operator.status, 202);
  assert.equal(starts, 1);
  const readBuild=async()=>await(await fetch(env.PAGES_BASE_URL+'data/build.json')).json();
  const initial=await readBuild();
  const plan=JSON.parse(repo.getFile('data/menu-plans/week-2026-43.json',initial.commit).text);
  const save=body=>api('/plan/week-local-test',{method:'POST',headers:{...buyerHeaders,'If-None-Match':'*','Content-Type':'application/json'},body:JSON.stringify(body)});
  // docs/modules/weekly-suggestions.md: a dish fixed from the knowledge base that is new to a plan is read for its archive
  // state when the plan is written, whoever the client is. This row is new in week-local-test and no knowledge base is set
  // up here, so the save is refused and nothing is written. A Git dish needs no such read; the round trip goes on with it.
  const headBefore=repo.getHeadSha();
  const refused=await save(plan);
  assert.equal(refused.status,422,await refused.clone().text());
  assert.deepEqual((await refused.json()).errors.map(error=>error.code),['recipe_archive_unreadable']);
  assert.equal(repo.getHeadSha(),headBefore);
  assert.equal((await readBuild()).commit,initial.commit);
  assert.equal((await(await api('/changes')).json()).unpublished.length,0);
  plan.meals[0]={...plan.meals[0],dishRef:'tomato-egg-stir-fry'};
  const saved=await save(plan);
  assert.equal(saved.ok,true,await saved.clone().text());
  assert.equal((await readBuild()).commit,initial.commit);
  const changes=await(await api('/changes')).json();
  assert.equal(changes.unpublished.length,1);
  for(const token of [chef,buyer,key]) {
    const index=await api('/local/plans',{headers:{Authorization:'Bearer '+token}});
    assert.equal(index.status,200);
    assert.equal(index.headers.get('cache-control'),'no-store');
    assert.equal(index.headers.get('access-control-allow-origin'),env.ALLOWED_ORIGIN);
    const {revision,plans}=await index.json();
    assert.equal(revision,repo.getHeadSha());
    assert.equal(plans.find(row=>row.id==='week-local-test').pending,true);
  }
  const pub=await(await api('/publish',{method:'POST',headers:buyerHeaders})).json();
  assert.ok(pub.runId);
  const status=await(await api('/publish/'+pub.runId)).json();
  assert.equal(status.status,'success');
  assert.deepEqual(status.steps.map(step => step.state), ['success','skipped','success','success']);
  const current=await readBuild();
  assert.equal(current.commit,repo.getHeadSha());assert.ok(current.plans.includes('week-local-test'));
});

test('original replay detects a different file of the same size', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'canteen-original-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'source');
  const digest = createHash('sha256').update('abc').digest('hex');
  writeFileSync(file, 'abc');
  await keepOriginal(dir, file, digest);
  await keepOriginal(dir, file, digest);
  writeFileSync(join(dir, digest + '.mp4'), 'xyz');
  await assert.rejects(keepOriginal(dir, file, digest), /Stored original hash mismatch/);
});

test('a private gallery page belongs to its manifest and has the recorded image digest', async t => {
  const {readGalleryPage} = await import('./mac-local/gallery-page.mjs');
  const cache = mkdtempSync(join(tmpdir(),'canteen-gallery-'));
  t.after(() => rmSync(cache,{recursive:true,force:true}));
  const work='1234567890123456789', dir=join(cache,'gallery',work);
  mkdirSync(dir,{recursive:true});
  const bytes=Buffer.concat([Buffer.from([255,216,255]),Buffer.from('local fixture')]);
  const entry={path:'image-1',sha256:createHash('sha256').update(bytes).digest('hex')};
  writeFileSync(join(dir,entry.path),bytes);
  writeFileSync(join(dir,'post.json'),JSON.stringify({workId:work,images:[entry]}));
  const page=await readGalleryPage(cache,work,1);
  assert.equal(page.total,1);
  assert.equal(page.mime,'image/jpeg');
  assert.deepEqual(page.bytes,bytes);
  assert.equal(await readGalleryPage(cache,work,2),null);
  writeFileSync(join(dir,entry.path),Buffer.from([255,216,255,0]));
  await assert.rejects(readGalleryPage(cache,work,1),/digest/);
});
