import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { keepOriginal } from './mac-local/source-video.mjs';
import { tmpdir } from 'node:os';
import { LocalRepository } from './mac-local/local-repository.mjs';

test('filesAt answers, for each commit, the paths named for it, the same as git, in a number of git calls that does not grow with the commits', t => {
  const dir = mkdtempSync(join(tmpdir(), 'canteen-local-files-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  mkdirSync(join(dir, 'repository')); mkdirSync(join(dir, 'published')); symlinkSync('published', join(dir, 'current'));
  const git = (...args) => execFileSync('git', ['-C', join(dir, 'repository'), ...args], {encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim();
  const write = (path, text) => { mkdirSync(join(dir, 'repository', path, '..'), {recursive:true}); writeFileSync(join(dir, 'repository', path), text); };
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@localhost');
  write('data/dishes/curry.json', 'v1'); write('data/menu-plans/week.json', 'plan'); write('data/tool.json', 'runnable');
  chmodSync(join(dir, 'repository', 'data', 'tool.json'), 0o755);
  symlinkSync('menu-plans/week.json', join(dir, 'repository', 'data', 'link.json'));
  // Every commit moves one cooking log; the dish changes twice; a file two levels down comes and goes.
  for (let i = 0; i < 30; i++) {
    if (i === 3 || i === 17) write('data/dishes/curry.json', `v${i}`);
    if (i === 5) write('data/extra/nested/new.json', 'added');
    if (i === 9) git('rm', '-q', 'data/extra/nested/new.json');
    write(`data/cooking-logs/plan-${i}.json`, JSON.stringify({i}));
    git('add', '-A');
    git('commit', '-q', '-m', `confirm ${i}`);
  }
  const repo = new LocalRepository(dir, 'http://127.0.0.1:5180');
  let calls = 0; const invoke = repo.git.bind(repo);
  repo.git = (...args) => { calls++; return invoke(...args); };
  const commits = Array.from({length: 30}, (_, i) => git('rev-parse', `HEAD~${29 - i}`));
  const paths = ['data/dishes/curry.json', 'data/menu-plans/week.json', 'data/extra/nested/new.json', 'data/cooking-logs', 'data/nothing.json', 'data/link.json', 'data/tool.json'];
  // Each commit names its own paths: odd commits all of them (one twice), even commits two of them in another order.
  const wanted = new Map(commits.map((commit, i) => [commit, i % 2 ? [...paths, paths[0]] : [paths[2], paths[0]]]));
  const out = repo.filesAt(git('rev-parse', 'HEAD'), new Map([...wanted, ['a'.repeat(40), paths], ['not-a-commit', paths]]));
  assert.equal(out.size, 30, 'every commit of the history is answered once; an unknown or malformed sha is left out');
  // What git itself says is at that path, as a regular file
  const at = (commit, path) => /^100644 blob ([0-9a-f]{40})\t/.exec(git('ls-tree', commit, '--', path))?.[1] ?? null;
  for (const [commit, asked] of wanted) for (const path of asked) assert.equal(out.get(commit).get(path), at(commit, path), `${commit.slice(0, 7)} ${path}`);
  assert.deepEqual([out.get(commits[4]).size, out.get(commits[29]).size], [2, paths.length], 'a commit is answered only for the paths named for it, each once');
  assert.equal(out.get(commits[4]).get(paths[0]), git('rev-parse', `${commits[4]}:data/dishes/curry.json`));
  assert.equal(out.get(commits[16]).get(paths[2]), null, 'the file removed at commit 9 is absent before it was added');
  assert.deepEqual([out.get(commits[29]).get('data/link.json'), out.get(commits[29]).get('data/tool.json')], [null, null], 'a link or an executable is not a file here, as everywhere else the repository is read');
  // One listing and one call per level of the deepest path (data/extra/nested/new.json is four levels): nothing per commit.
  assert.equal(calls, 5, `git calls for 30 commits and 5 paths`);
});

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
  for(const [token,canAccessFavorites,canRecordCooking] of [[buyer,false,false],[chef,true,true],[key,true,true]]) {
    const response=await api(endpoint,{headers:{Origin:env.ALLOWED_ORIGIN,Authorization:'Bearer '+token}});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'),env.ALLOWED_ORIGIN);
    assert.deepEqual(await response.json(),{canManageKitchen:true,canAccessFavorites,canRecordCooking,canAssignPrep:token!==buyer});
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
