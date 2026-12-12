import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const {build} = createRequire(createRequire(import.meta.url).resolve('vite/package.json'))('esbuild');
const bundle = await build({ stdin:{ contents:`
  export {createFoodPreviews} from './pages/local-food-preview';
  export {ensureKitchenAccess} from './admin/local-access';
  export {getAuthSessionVersion,clearToken} from './admin/token';`,
  resolveDir:fileURLToPath(new URL('../src',import.meta.url)) },
  define:{'import.meta.env.VITE_LOCAL_MODE':'"1"','import.meta.env.VITE_WORKER_URL':'"http://test.invalid"'},
  bundle:true, write:false, format:'esm', loader:{'.css':'empty'}, logLevel:'silent' });
const app = await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
globalThis.document={body:new Element('body'),createElement:tag=>new Element(tag),createTextNode:text=>new Element('',text)};
const recipeId='11111111-1111-4111-8111-111111111111', assetId='22222222-2222-4222-8222-222222222222';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
let token=null, owner=false, version=2, reads=[], hold;
globalThis.sessionStorage={getItem:()=>token,removeItem:()=>{token=null;}};
globalThis.fetch=async url=>{
 const {pathname,search}=new URL(url);
 if(pathname==='/local/capabilities')return Response.json({canManageKitchen:true,canAccessFavorites:owner});
 reads.push(pathname+search);
 if(hold) await hold;
 if(pathname.endsWith('/source-illustrations'))return Response.json({recipeId,recipeVersion:version,candidateId:assetId,illustrations:[
   {role:'step',assetId:recipeId},{role:'finished',assetId}
 ]});
 return new Response('bytes',{headers:{'content-type':'image/jpeg'}});
};
async function start(privateAccess){
 app.clearToken(); owner=privateAccess;token=owner?'x'.repeat(43):'y'.repeat(43);
 await app.ensureKitchenAccess();
 reads=[];const previews=app.createFoodPreviews('zh');
 const box=new Element('div');box.append('汤');document.body.append(box);
 return {box,previews};
}
test('Mac previews request the exact revision, only show the finished reference, and clear on logout',async()=>{
 const {box,previews}=await start(true);
 previews.observe(box,{recipeId,version:2},'汤咖喱');await tick();
 assert.deepEqual(reads,[`/knowledge/recipes/${recipeId}/source-illustrations?version=2`,`/knowledge/assets/${assetId}/content`]);
 const image=box.querySelector('img');
 assert(image?.getAttribute('src').startsWith('blob:'));
 assert.match(image.getAttribute('alt'),/参考/);
 app.clearToken(); assert.equal(box.querySelector('img'),null);previews.dispose();
});
test('Mac team readers without originals never request a frame or its metadata',async()=>{
 const {box,previews}=await start(false);
 previews.observe(box,{recipeId,version:2},'汤咖喱');previews.observe(box,{candidateId:recipeId,thumbnailAssetId:assetId},'汤咖喱');await tick();
 assert.deepEqual(reads,[]);assert.equal(box.textContent,'汤');previews.dispose();
});
test('An unrelated version or a late mapping from a former login cannot supply a preview',async()=>{
 const {box,previews}=await start(true);
 previews.observe(box,{recipeId,version:1},'汤咖喱');await tick();
 assert.equal(reads.length,1);assert.equal(box.textContent,'汤');
 let finish;
 hold=new Promise(resolve=>{finish=resolve;});
 const next=new Element('div');document.body.append(next);
 previews.observe(next,{recipeId,version:2},'汤咖喱');await tick();
 app.clearToken();finish();hold=null;await tick();
 assert.equal(reads.length,2);assert.equal(next.querySelector('img'),null);previews.dispose();
});
