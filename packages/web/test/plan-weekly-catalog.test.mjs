// 05 → 08 on real code: 05's knowledge base (merged interface commit 977f0c4) holds 05's 36-recipe synthetic library,
// classified through 05's own batch contract; 08 reads GET /kitchen/catalog page by page with its real reader and
// allocates with its real algorithm. Nothing is relabelled in 08. At this interface stage 05 gives course and
// composition only, so the eligibility contract says no recipe may take an automatic place yet.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test,after} from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json')),esbuild=await import(pathToFileURL(vr.resolve('esbuild')));
const kb=join(here,'../../../services/knowledge-base');
const {buildApp}=await import(pathToFileURL(join(kb,'apps/api/app.mjs')));
const {dishFingerprint}=await import(pathToFileURL(join(kb,'apps/api/kitchen-locator.mjs')));
const {suggestWeeklyMenu}=await import(pathToFileURL(join(here,'../../core/dist/index.js')));
const library=JSON.parse(await readFile(join(kb,'tests/fixtures/kitchen-catalog/synthetic-library.json'),'utf8'));
const dir=await mkdtemp(join(tmpdir(),'plan-weekly-catalog-'));after(()=>rm(dir,{recursive:true,force:true}));
const bundle=await esbuild.build({entryPoints:[join(here,'../src/pages/admin/weekly-catalog.ts')],bundle:true,write:false,format:'esm',platform:'node',define:{'import.meta.env.VITE_WORKER_URL':'""'},logLevel:'silent'});
const file=join(dir,'catalog.mjs');await writeFile(file,bundle.outputFiles[0].text);
const {readKitchenCatalog}=await import(pathToFileURL(file));

test('05’s synthetic library through 05’s catalog: every page is read, versions and statuses arrive as 05 wrote them, and course plus composition alone fill no place',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'kb-weekly-'));
 const app=await buildApp({dataDir});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(method,path,payload,client='agent')=>{const response=await app.inject({method,url:`/api/v1${path}`,
  headers:{host:'127.0.0.1:4390',...(method==='GET'?{}:{'x-kb-client':client,'idempotency-key':randomUUID()})},...(payload===undefined?{}:{payload})});
  assert.ok(response.statusCode<300,`${method} ${path} ${response.statusCode} ${response.body}`);return response.json();};
 // 05's own loading path (tests/api/kitchen-catalog.test.mjs): save each recipe, then classify through batches.
 const saved=[];
 for(const entry of library.recipes)saved.push([entry,await call('POST','/recipes',{title:entry.title,ingredients:entry.ingredients.map(name=>({id:randomUUID(),name:{zh:name},amount:{kind:'unknown'}})),steps:[{id:randomUUID(),text:{zh:'按常规做法烹制。'}}]},'web')]);
 const generator={name:'kitchen-classify',version:'1',model:'engineering-fixture',instructions:'0'.repeat(64)};
 const item=([entry,detail])=>({subject:{kind:'recipe',recipeId:detail.id,version:detail.version},dish:{fingerprint:dishFingerprint(detail.recipe),course:entry.course,composition:entry.composition,basis:'按菜名与主料判断'}});
 for(const part of [saved.slice(0,30),saved.slice(30)])await call('POST','/kitchen/batches',{batchVersion:'1',generator,items:part.map(item)});
 // 08's reader asks for 100 a page; 05 is asked for 10 so that 08 has to follow 05's own cursors.
 const asked=[];
 const request=async path=>{const url=new URL(`http://kb${path}`);asked.push(url.searchParams.get('cursor'));url.searchParams.set('limit','10');
  const response=await app.inject({method:'GET',url:`/api/v1${url.pathname}${url.search}`,headers:{host:'127.0.0.1:4390'}});
  assert.equal(response.statusCode,200,response.body);return {data:response.json()};};
 const candidates=await readKitchenCatalog(request);
 assert.equal(asked.length,4,'36 recipes at 10 a page');
 assert.equal(asked[0],null);assert.ok(asked.slice(1).every(cursor=>typeof cursor==='string'&&cursor.length>0));
 assert.equal(candidates.length,library.expectedCounts.recipes);
 assert.equal(new Set(candidates.map(c=>c.key)).size,candidates.length);
 const ids=new Map(saved.map(([entry,detail])=>[detail.id,detail.version]));
 for(const c of candidates)assert.equal(c.version,ids.get(c.recipeId),'the version 05 lists');
 // 05 classified 35 and left one unknown; without stand-alone and meat evidence none is a usable judgment.
 const raw=(await call('GET','/kitchen/catalog?limit=100')).items;
 assert.deepEqual(raw.reduce((acc,x)=>({...acc,[x.classification.course.status]:(acc[x.classification.course.status]??0)+1}),{}),{classified:library.expectedCounts.classified,unknown:library.expectedCounts.unknown});
 assert.ok(candidates.every(c=>c.withheld==='incomplete'&&!c.judgment));
 const week=['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18'].map(date=>({date,mealType:'lunch'}));
 const result=suggestWeeklyMenu({slots:week,template:{dishes:4,soups:1,meat:1,vegetable:1},candidates,plan:[],seed:'joint-977f0c4'});
 assert.equal(result.counts.filled,0);
 assert.equal(result.gaps.length,25);
 assert.deepEqual([...new Set(result.exclusions.map(e=>e.reason))],['incomplete']);
});
