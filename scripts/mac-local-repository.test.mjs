import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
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
  const folder = {status:async () => ({running:true}), start:async () => { starts++; return {accepted:true}; }};
  const server=createWorkerServer({worker,env,port:apiPort,folder});
  for(const [s,n] of [[web,webPort],[server,apiPort]]) {
    s.listen(n,'127.0.0.1');await once(s,'listening');t.after(()=>s.close());
  }
  const api=(path,options={})=>fetch('http://127.0.0.1:'+apiPort+path,{...options,headers:{Authorization:'Bearer '+key,...options.headers}});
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
  const saved=await api('/plan/week-local-test',{method:'POST',headers:{'If-None-Match':'*','Content-Type':'application/json'},body:JSON.stringify(plan)});
  assert.equal(saved.ok,true,await saved.clone().text());
  assert.equal((await readBuild()).commit,initial.commit);
  const changes=await(await api('/changes')).json();
  assert.equal(changes.unpublished.length,1);
  const pub=await(await api('/publish',{method:'POST'})).json();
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
