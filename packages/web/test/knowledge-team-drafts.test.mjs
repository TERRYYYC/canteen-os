import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const vr = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vr.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(),'team-drafts-'));
after(() => rm(dir, {recursive:true, force:true}));
const bundle = await esbuild.build({
  stdin: { contents: `export {renderTeamDrafts} from './src/pages/admin/knowledge/team-drafts';
    export {getAuthSessionVersion,clearToken} from './src/admin/token';
    export {inspectReloadSafety} from './src/view-models/reload-safety';`, resolveDir: fileURLToPath(new URL('..',import.meta.url)) },
  bundle:true, write:false, format:'esm', platform:'browser', loader:{'.css':'empty'},
  define:{ 'import.meta.env.VITE_WORKER_URL':'"https://fixture.invalid"' },
});
const entry = join(dir,'team.mjs');
await writeFile(entry,bundle.outputFiles[0].text);
const id='00000001-1111-4000-8000-000000000001', recipeId='00000002-1111-4000-8000-000000000002';
const title = {zh:'家常炖菜', en:'Stew', uk:'Рагу'};
const row = {candidateSummary:{candidateId:id, title, status:'needs_review', ingredientCount:3, stepCount:1}};
const candidate = {id,status:'needs_review',recipe:{title,ingredients:[
  {name:{zh:'白菜'},originalAmount:'半棵'}, {name:{zh:'盐'},amount:{kind:'unknown'}},
  {name:{zh:'水'},amount:{kind:'exact',value:'1.20',unit:'l'}},
],steps:[{text:{zh:'炖十分钟'}}]},fieldEvidence:{quote:'PRIVATE'}};
const approved={...candidate,status:'approved',recipeId,recipeVersion:1};
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status});
const flush=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
let serial=0;
async function setup(intercept=()=>{}) {
  const calls=[], body=new Element('body'), session=new Map([['canteenos.token','a'.repeat(43)]]);
  globalThis.sessionStorage={getItem:key=>session.get(key)??null,removeItem:key=>session.delete(key)};
  globalThis.window={addEventListener(){}};
  globalThis.location={hash:'#/admin/knowledge/inbox'};
  globalThis.document={body,createElement:tag=>new Element(tag),createTextNode:s=>new Element('',s)};
  globalThis.fetch=async(raw,init)=>{
    const url=new URL(raw);
    calls.push({url,init});
    const result=await intercept(url,init);
    if(result)return result;
    if(url.pathname.endsWith('/items'))return reply({items:[row],nextCursor:null});
    if(url.pathname.endsWith('/'+id))return reply(candidate);
    if(url.pathname.endsWith('/'+id+'/review'))return reply(approved);
    return reply({},404);
  };
  const app=await import(pathToFileURL(entry).href+'?'+(++serial));
  const shared={q:'白菜'}, auth=app.getAuthSessionVersion();
  const mount=async(lang='zh')=>{
    const root=new Element('div');body.replaceChildren(root);
    await app.renderTeamDrafts(root,{lang},()=>root.isConnected&&auth===app.getAuthSessionVersion(),shared);
  };
  const open=async()=>{const card=body.querySelector('.kb-inbox-item');card.open=true;card.dispatchEvent({type:'toggle'});await flush();};
  const click=async text=>{const b=body.querySelectorAll('button').find(node=>node.textContent===text);assert.ok(b,text);b.click();await flush();};
  return {body,calls,shared,mount,open,click,app};
}

test('shared draft search preserves its recipe scope through pagination, reads a single recipe and goes straight to the version it saved',async()=>{
  const h=await setup(u=>u.pathname.endsWith('/items')&&!u.searchParams.has('cursor')?
    reply({items:[{...row,author:'PRIVATE'}],nextCursor:'more'}):undefined);
  await h.mount();
  assert.equal(h.body.querySelector('input').value,'白菜');
  await h.click('继续加载');
  for(const {url} of h.calls){
    assert.equal(url.pathname,'/knowledge/favorites/items');
    assert.equal(url.searchParams.get('state'),'needs_review');
    assert.equal(url.searchParams.get('scope'),'recipe');
    assert.equal(url.searchParams.get('q'),'白菜');
  }
  assert.equal(h.calls[1].url.searchParams.get('cursor'),'more');
  assert.equal(h.body.querySelectorAll('.kb-inbox-item').length,1);
  await h.open();
  assert.match(h.body.textContent,/半棵/);assert.match(h.body.textContent,/用量未说明/);
  assert.match(h.body.textContent,/1\.20 l/);assert.match(h.body.textContent,/炖十分钟/);
  assert.doesNotMatch(h.body.textContent,/PRIVATE|不要这条|原片|采集/);
  await h.click('存为菜谱');
  assert.equal(h.calls.length,4);
  assert.deepEqual(JSON.parse(h.calls[3].init.body),{decision:'approve',reviewer:'CanteenOS：直接存为菜谱（复核在 app 外，ADR-0011）',note:'app 里没有人审核来源；复核在 app 外进行。'});
  assert.equal(location.hash,'#/admin/knowledge/'+recipeId+'/revisions/1','the version this save made, as a fixed version');
});

test('unconfirmed saves remain retryable with the same key after the draft disappears from the filtered list',async()=>{
  let failed=false;
  const h=await setup((url,init)=>{
    if(init.method==='POST'&&!failed){failed=true;return reply({error:{code:'unavailable'}},503);}
    if(failed&&url.pathname.endsWith('/items'))return reply({items:[],nextCursor:null});
  });
  await h.mount();await h.open();await h.click('存为菜谱');
  assert.equal(h.app.inspectReloadSafety().reason,'unknown');
  await h.mount('en');
  await h.click('Check or retry original request');
  const writes=h.calls.filter(call=>call.init.method==='POST');
  assert.equal(writes.length,2);
  const keys=writes.map(call=>new Headers(call.init.headers).get('Idempotency-Key'));
  assert.ok(keys[0]);assert.equal(keys[1],keys[0]);
  assert.equal(writes[1].init.body,writes[0].init.body);
  assert.equal(location.hash,'#/admin/knowledge/'+recipeId+'/revisions/1','the version this save made, as a fixed version');
  assert.notEqual(h.app.inspectReloadSafety().reason,'unknown');
});

test('a save confirmed under an old account cannot take the new account to the saved recipe',async()=>{
  let release;
  const pending=new Promise(resolve=>release=resolve);
  const h=await setup((url,init)=>init.method==='POST'?pending:undefined);
  h.shared.q='';await h.mount('uk');await h.open();
  assert.equal(h.calls[0].url.searchParams.has('scope'),false);
  assert.match(h.body.textContent,/Рагу/);
  await h.click('Зберегти як рецепт');h.app.clearToken();
  location.hash='#/menu';release(reply(approved));await flush();
  assert.equal(location.hash,'#/menu');
});

test('late results and late saves cannot replace a newer draft search',async()=>{
  let releaseRead,releaseSave;
  const read=new Promise(resolve=>releaseRead=resolve), save=new Promise(resolve=>releaseSave=resolve);
  const h=await setup((url,init)=>{
    if(init.method==='POST')return save;
    if(url.searchParams.get('q')==='旧')return read;
    if(url.searchParams.get('q')==='新')return reply({items:[],nextCursor:null});
  });
  await h.mount();await h.open();await h.click('存为菜谱');
  const query=async term=>{
    h.body.querySelector('input').value=term;
    h.body.querySelector('form').dispatchEvent({type:'submit',preventDefault(){}});
    await flush();
  };
  await query('旧');await query('新');
  releaseRead(reply({items:[row],nextCursor:null}));releaseSave(reply(approved));await flush();
  assert.equal(h.shared.q,'新');
  assert.equal(h.body.querySelectorAll('.kb-inbox-item').length,0);
  assert.equal(location.hash,'#/admin/knowledge/inbox');
  // The late save is still reachable, as the version it saved (ADR-0013 §6), not as whatever the recipe is now.
  assert.equal(h.body.querySelector('.kb-full-video').getAttribute('href'),'#/admin/knowledge/'+recipeId+'/revisions/1');
});

test('the second team member opens a saved recipe when the candidate was just saved elsewhere',async()=>{
  const h=await setup(url=>url.pathname.endsWith('/'+id)?reply(approved):undefined);
  await h.mount();await h.open();
  assert.equal(h.body.querySelector('.kb-full-video').getAttribute('href'),'#/admin/knowledge/'+recipeId+'/revisions/1');
  assert.equal(h.body.querySelector('.kb-full-video').textContent,'打开这一版');
  assert.ok(!h.body.querySelectorAll('button').some(button=>button.textContent==='存为菜谱'));
  assert.ok(!h.calls.some(call=>call.init.method==='POST'));
});

test('expanded recipe uses its own candidate row for both private and filtered team lists',async()=>{
  const contentId='7000000000000196001',url='https://www.douyin.com/video/'+contentId;
  const source={platform:'douyin',kind:'video',contentId,url};
  for(const [fields,expected] of [[source,url],[{douyinUrl:url},url],[{...source,kind:'note'},null],
    [{douyinUrl:url+'?token=PRIVATE'},null],[{},null]]){
    const h=await setup(u=>u.pathname.endsWith('/items')?reply({items:[{...row,...fields}],nextCursor:null}):undefined);
    await h.mount('uk');await h.open();
    const link=h.body.querySelector('a.douyin-work');
    assert.equal(link?.getAttribute('href')??null,expected);
    if(expected)assert.match(link.textContent,/Douyin/);
    assert.equal(h.calls.length,2);
  }
});
