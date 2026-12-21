import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test, after } from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json'));
const esbuild=await import(pathToFileURL(vr.resolve('esbuild'))),dir=await mkdtemp(join(tmpdir(),'publish-owner-'));after(()=>rm(dir,{recursive:true,force:true}));
const entry=join(here,'../src/pages/admin/publish.ts');
const injected={
 '../../api/client':'export const getApi=()=>globalThis.__publishFixture.getLegacy();',
 '../../api/team-meals':'export const getTeamMealsApi=()=>globalThis.__publishFixture.team;',
 '../admin':'export const adminHref=()=>"#/admin";',
};
const bundle=await esbuild.build({stdin:{contents:await readFile(entry,'utf8')+`\nexport {createTeamMealsApi} from ${JSON.stringify(join(here,'../src/api/team-meals.ts'))};\nexport {HttpAdminApi} from ${JSON.stringify(join(here,'../src/api/client.ts'))};\nexport {inspectReloadSafety,createPageReloadCoverage} from ${JSON.stringify(join(here,'../src/view-models/reload-safety.ts'))};\nexport {clearToken as changeAuth} from ${JSON.stringify(join(here,'../src/admin/token.ts'))};`,resolveDir:dirname(entry),loader:'ts'},plugins:[{name:'publish-test-dependencies',setup(b){b.onResolve({filter:/^\.\.\//},a=>injected[a.path]&&(a.importer===''||a.importer==='<stdin>'||a.importer.endsWith('/publish.ts'))?{path:a.path,namespace:'fixture'}:undefined);b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:injected[a.path],loader:'js'}));}}],bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const output=join(dir,'publish.mjs');await writeFile(output,bundle.outputFiles[0].text);
class Element {
 constructor(tag='',text=''){this.tagName=tag.toUpperCase();this.text=text;this.attrs={};this.children=[];this.listeners={};this.parentNode=null;this.disabled=false;this.style={};this.classList={add:x=>this.setAttribute('class',`${this.attrs.class??''} ${x}`),remove:x=>this.setAttribute('class',(this.attrs.class??'').split(' ').filter(c=>c!==x).join(' '))};}
 setAttribute(k,v){this.attrs[k]=String(v);if(k==='disabled')this.disabled=true;}getAttribute(k){return this.attrs[k]??null;}removeAttribute(k){delete this.attrs[k];if(k==='disabled')this.disabled=false;}
 appendChild(c){c.parentNode=this;this.children.push(c);return c;}append(...cs){cs.forEach(c=>this.appendChild(c));}replaceChildren(...cs){this.children.forEach(c=>c.parentNode=null);this.children=[];this.text='';this.append(...cs);}
 remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(c=>c!==this);this.parentNode=null;}get isConnected(){return this.tagName==='BODY'||!!this.parentNode?.isConnected;}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}set textContent(s){this.replaceChildren();this.text=String(s);}
 addEventListener(t,f){(this.listeners[t]??=[]).push(f);}click(){if(!this.disabled)for(const f of this.listeners.click??[])f({target:this});}focus(){document.activeElement=this;}scrollIntoView(){}
 querySelector(s){return this.querySelectorAll(s)[0]??null;}querySelectorAll(s){return walk(this).slice(1).filter(el=>s.startsWith('.')?(el.attrs.class??'').split(' ').includes(s.slice(1)):s.startsWith('#')?el.attrs.id===s.slice(1):el.tagName===s.toUpperCase());}
}
const walk=n=>[n,...n.children.flatMap(walk)],byClass=(n,c)=>walk(n).filter(x=>(x.attrs.class??'').split(' ').includes(c)),tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return{promise,resolve,reject};};
const A='a'.repeat(40),B='b'.repeat(40),C='c'.repeat(40);
const changes=()=>({onlineCommit:A,lastPublishedAt:'2026-09-10T00:00:00Z',unpublished:[{sha:B,at:'2026-09-11T00:00:00Z',role:'chef',endpoint:'POST /plan/week-38',subject:'Changed meal',files:['data/menu-plans/week-38.json']}],publishes:[{sha:A,at:'2026-09-10T00:00:00Z',runId:10,isOnline:true}]});
const progress=(status='in_progress',runId=11)=>({runId,status,htmlUrl:'https://example.org/actions/11',steps:[],failedStep:null,failureReason:null,unmappedSteps:[]});
const completedProgress=(conclusion='success',status='success',runId=11)=>({...progress(status,runId),runCompleted:true,runConclusion:conclusion});
let serial=0;
async function setup({mode='real',respond,refreshLocalPublication}={}){
 const events={},timers=new Map();let timer=0;
 globalThis.window={addEventListener:(t,f)=>(events[t]??=[]).push(f),removeEventListener:(t,f)=>{events[t]=(events[t]??[]).filter(x=>x!==f);},setTimeout:f=>{timers.set(++timer,f);return timer;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timer,clearInterval:()=>{}};
 globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),addEventListener:(t,f)=>(events[t]??=[]).push(f),hidden:false,activeElement:null};
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};globalThis.location={hash:'#/admin/publish'};
 const storage=new Map();globalThis.sessionStorage=globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const page=await import(`${pathToFileURL(output)}?case=${++serial}`),calls=[];let identity=1,legacyCalls=0;
 const fetch=async(url,init)=>{const path=new URL(url).pathname;calls.push({path,method:init.method});if(respond){const response=await respond(path,init);if(response)return response;}const body=path==='/changes'?changes():path==='/publish'?{runId:11,mode:'dispatch'}:path.startsWith('/publish/')?progress():path.startsWith('/rollback/')?{commit:C,restoredFrom:A,changedFiles:2}:{};return new Response(JSON.stringify({ok:true,...body}));};
 const opts={fetch,token:()=>'explicit-local-fixture',identity:()=>identity},team=page.createTeamMealsApi(mode==='unconfigured'?'':'https://publish-fixture.invalid',{...opts,...(mode==='mock'?{mode:'mock'}:{})}),legacy=new page.HttpAdminApi('https://publish-fixture.invalid',opts);
 globalThis.__publishFixture={team,getLegacy:()=>{legacyCalls++;return legacy;}};
 const coverage=page.createPageReloadCoverage();
 const mount=(lang='en')=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);page.render(el,{lang,planId:'week-38',rest:'publish',refreshLocalPublication,setReloadCoverage:coverage.beginRender('admin','publish')},'');return el;};
 const flush=async()=>{for(let i=0;i<6;i++)await tick();};
 return{page,calls,events,team,legacy,mount,flush,legacyCalls:()=>legacyCalls,leave(){location.hash='#/admin';document.body.replaceChildren();for(const f of events.hashchange??[])f();},auth(){identity++;page.changeAuth();},async timer(){const fs=[...timers.values()];timers.clear();for(const f of fs)f();await flush();},cleanup(){team.dispose();legacy.dispose();document.body.replaceChildren();}};
}
const publish=el=>byClass(el,'adm-pub-publish')[0],rollback=el=>byClass(el,'adm-pub-rollback')[0],confirm=el=>byClass(el,'adm-pub-rollback-go')[0];
const postCount=(f,path)=>f.calls.filter(c=>c.method==='POST'&&c.path===path).length;

test('the publish preview identifies a prep assignment and the affected menu in all three languages',async()=>{
 const changed=changes();
 Object.assign(changed.unpublished[0],{endpoint:'POST /prep-boards/week-38',subject:'Updated',files:['data/prep-boards/week-38.json']});
 const f=await setup({respond:path=>path==='/changes'?new Response(JSON.stringify({ok:true,...changed})):undefined});
 try {
  for(const [lang,label] of [['zh','切配分工'],['en','Prep assignments'],['uk','Розподіл завдань']]){
   const el=f.mount(lang);await f.flush();
   assert.ok(el.textContent.includes(label+' · week-38'),el.textContent.slice(0,125));
  }
 }finally{f.cleanup();}
});

test('Mac publication goes back to the selected menu even if the worker is unavailable',async()=>{
 for(const mode of ['real','unconfigured']){
  for(const local of [true,false]){
   const f=await setup({mode,refreshLocalPublication:local ? async()=>{} : undefined});
   try{
    const el=f.mount();await f.flush();
    assert.equal(byClass(el,'adm-topbar-back')[0].getAttribute('href'),local?'#/menu?plan=week-38':'#/admin');
    assert.equal(postCount(f,'/publish'),0);
   }finally{f.cleanup();}
  }
 }
});

test('unconfigured and explicit simulation never enter the default legacy mock publish flow',async()=>{
 for(const mode of ['unconfigured','mock']){const f=await setup({mode});try{for(const lang of ['zh','en','uk']){const el=f.mount(lang);await f.flush();assert.equal(f.legacyCalls(),0);assert.equal(f.calls.length,0);assert.equal(publish(el),undefined);assert.doesNotMatch(el.textContent,/Everything is published|都发布了/);}}finally{f.cleanup();}}
});
test('rollback remains one pending operation across language, close and route return, blocking publish too',async()=>{
 const held=deferred(),f=await setup({respond:(p)=>p.startsWith('/rollback/')?held.promise:undefined});
 try{let el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();assert.equal(postCount(f,`/rollback/${A}`),1);f.leave();el=f.mount('uk');await f.flush();assert.equal(publish(el).disabled,true);assert.equal(rollback(el).disabled,true);rollback(el).click();confirm(el)?.click();assert.equal(postCount(f,`/rollback/${A}`),1);held.resolve(new Response(JSON.stringify({ok:true,commit:C,restoredFrom:A,changedFiles:2})));await f.flush();assert.match(el.textContent,/Повернуто до/);assert.equal(publish(el).disabled,false);}finally{f.cleanup();}
});
test('lost publish acknowledgement stays unknown across navigation and cannot be retried as a write',async()=>{
 const f=await setup({respond:p=>p==='/publish'?Promise.reject(new Error('lost response')):undefined});
 try{let el=f.mount();await f.flush();publish(el).click();await f.flush();f.leave();el=f.mount();await f.flush();assert.match(el.textContent,/outcome unknown/i);assert.equal(publish(el).disabled,true);publish(el).click();assert.equal(postCount(f,'/publish'),1);assert.equal(f.calls.some(c=>c.path==='/publish/latest'),false);}finally{f.cleanup();}
});
test('accepted publish without run ID cannot claim an unrelated latest run or permit another write',async()=>{
 const f=await setup({respond:p=>p==='/publish'?new Response(JSON.stringify({ok:true,runId:null,mode:'dispatch'})):undefined});
 try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.calls.some(c=>c.path==='/publish/latest'),false);assert.match(el.textContent,/outcome unknown/i);assert.equal(publish(el).disabled,true);}finally{f.cleanup();}
});
test('known-run timeout/unmapped remain protected and terminal reads are tied to the returned run ID',async()=>{
 for(const status of ['timeout','unmapped']){const f=await setup({respond:p=>p==='/publish/11'?new Response(JSON.stringify({ok:true,...progress(status)})):undefined});try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(publish(el).disabled,true,status);assert.equal(rollback(el).disabled,true,status);assert.match(el.textContent,/outcome unknown/i);}finally{f.cleanup();}}
});
test('unknown rollback never becomes success merely after changes refresh or repaint',async()=>{
 const f=await setup({respond:p=>p.startsWith('/rollback/')?Promise.reject(new Error('lost')):undefined});try{let el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();f.leave();el=f.mount();await f.flush();assert.match(el.textContent,/outcome unknown/i);assert.equal(publish(el).disabled,true);assert.equal(rollback(el).disabled,true);assert.equal(postCount(f,`/rollback/${A}`),1);}finally{f.cleanup();}
});
test('auth replacement immediately removes private state and late publish response cannot bind new session',async()=>{
 const held=deferred(),f=await setup({respond:p=>p==='/publish'?held.promise:undefined});try{const old=f.mount();await f.flush();publish(old).click();await f.flush();f.auth();assert.doesNotMatch(old.textContent,/Changed meal/);const fresh=f.mount();await f.flush();held.resolve(new Response(JSON.stringify({ok:true,runId:11,mode:'dispatch'})));await f.flush();assert.equal(f.calls.some(c=>c.path==='/publish/11'),false);assert.doesNotMatch(fresh.textContent,/looking for this build/i);}finally{f.cleanup();}
});

test('same run ID can be verified read-only after timeout and only confirmed success releases both actions',async()=>{
 let outcome='timeout';const f=await setup({respond:p=>p==='/publish/11'?new Response(JSON.stringify({ok:true,...(outcome==='success'?completedProgress():progress(outcome))})):undefined});
 try{let el=f.mount();await f.flush();publish(el).click();await f.flush();const unknown=f.page.readPublishAuxiliary();assert.equal(unknown.phase,'unknown');assert.equal(unknown.dirty,true);f.leave();el=f.mount();await f.flush();outcome='success';walk(el).find(n=>n.tagName==='BUTTON'&&n.textContent==="Check this build's outcome").click();await f.flush();assert.equal(postCount(f,'/publish'),1);assert.equal(f.calls.filter(c=>c.path==='/publish/11').length,2);assert.equal(f.page.readPublishAuxiliary().phase,'idle');assert.equal(publish(el).disabled,false);assert.equal(rollback(el).disabled,false);assert.match(el.textContent,/Live · everyone/);}finally{f.cleanup();}
});
test('a failed step is not proof that the Worker workflow has stopped, while wrong-run success is refused',async()=>{
 for(const body of [progress('failure'),progress('success',12)]){const f=await setup({respond:p=>p==='/publish/11'?new Response(JSON.stringify({ok:true,...body})):undefined});try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(publish(el).disabled,true);assert.doesNotMatch(el.textContent,/Live · everyone/);}finally{f.cleanup();}}
});
test('known pre-write rejection releases protection; upstream ambiguity keeps it',async()=>{
 for(const [status,code,blocked] of [[403,'forbidden',false],[409,'conflict',false],[503,'not_configured',false],[502,'upstream_error',true],[503,'upstream_error',true]]){const f=await setup({respond:p=>p==='/publish'?new Response(JSON.stringify({ok:false,errors:[{code,path:'',message:'Fixture rejection'}]}),{status}):undefined});try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(publish(el).disabled,blocked,`${status}/${code}`);assert.equal(f.page.readPublishAuxiliary().dirty,blocked);assert.equal(f.calls.some(c=>c.path.startsWith('/publish/')),false);}finally{f.cleanup();}}
});
test('publish pending blocks rollback immediately, survives language and protects unload until confirmed completion',async()=>{
 const held=deferred(),f=await setup({respond:p=>p==='/publish'?held.promise:p==='/publish/11'?new Response(JSON.stringify({ok:true,...completedProgress()})):undefined});
 try{let el=f.mount();await f.flush();publish(el).click();await f.flush();const started=f.page.readPublishAuxiliary();assert.equal(started.phase,'busy');assert.equal(rollback(el).disabled,true);el=f.mount('zh');await f.flush();assert.equal(publish(el).disabled,true);assert.equal(f.page.inspectReloadSafety().reason,'saving');assert.equal(f.page.readPublishAuxiliary().identity,started.identity);held.resolve(new Response(JSON.stringify({ok:true,runId:11,mode:'dispatch'})));await f.flush();assert.equal(postCount(f,'/publish'),1);assert.equal(f.page.readPublishAuxiliary().dirty,false);assert.equal(f.page.readPublishAuxiliary().generation>started.generation,true);}finally{f.cleanup();}
});
test('unknown or malformed rollback acknowledgement is protected and cannot display a success for a different target',async()=>{
 for(const body of [{ok:true,commit:C,restoredFrom:B,changedFiles:2},{ok:true,restoredFrom:A,changedFiles:0}]){const f=await setup({respond:p=>p.startsWith('/rollback/')?new Response(JSON.stringify(body)):undefined});try{const el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(publish(el).disabled,true);assert.doesNotMatch(el.textContent,/Rolled back to|nothing changed/);}finally{f.cleanup();}}
});
test('late prior-session rollback response cannot fill new session, and dialog rebind restores body',async()=>{
 const held=deferred(),f=await setup({respond:p=>p.startsWith('/rollback/')?held.promise:undefined});try{let el=f.mount();await f.flush();rollback(el).click();assert.equal(document.body.style.overflow,'hidden');el=f.mount('zh');await f.flush();assert.notEqual(document.body.style.overflow,'hidden');rollback(el).click();confirm(el).click();await f.flush();f.auth();el=f.mount();await f.flush();held.resolve(new Response(JSON.stringify({ok:true,commit:C,restoredFrom:A,changedFiles:2})));await f.flush();assert.doesNotMatch(el.textContent,/Rolled back to/);assert.equal(f.page.readPublishAuxiliary().phase,'idle');}finally{f.cleanup();}
});

test('late prior-session changes cannot replace the new-session list',async()=>{
 const held=deferred();let reads=0;const f=await setup({respond:p=>p==='/changes'&&++reads===1?held.promise:undefined});try{const old=f.mount();await f.flush();f.auth();const el=f.mount();await f.flush();const secret=changes();secret.unpublished[0].subject='Prior session only';held.resolve(new Response(JSON.stringify({ok:true,...secret})));await f.flush();assert.doesNotMatch(el.textContent,/Prior session only/);assert.match(el.textContent,/Changed meal/);assert.doesNotMatch(old.textContent,/Prior session only/);}finally{f.cleanup();}
});
test('late known-run progress from a prior session cannot claim success or clear new-operation protection',async()=>{
 const held=deferred();const f=await setup({respond:p=>p==='/publish/11'?held.promise:undefined});try{let el=f.mount();await f.flush();publish(el).click();await f.flush();f.auth();el=f.mount();await f.flush();held.resolve(new Response(JSON.stringify({ok:true,...progress('success')})));await f.flush();assert.doesNotMatch(el.textContent,/Live · everyone/);assert.equal(f.page.readPublishAuxiliary().phase,'idle');assert.equal(publish(el).disabled,false);}finally{f.cleanup();}
});

test('legacy success and false or malformed completion never release a known run or claim it is live',async()=>{
 for(const runCompleted of [undefined,false,'true',1]){
  const f=await setup({respond:p=>p==='/publish/11'?Response.json({ok:true,...progress('success'),runCompleted,runConclusion:'success'}):undefined});
  try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(publish(el).disabled,true);assert.doesNotMatch(el.textContent,/Live · everyone/);assert.equal(f.calls.some(c=>c.path==='/publish/latest'),false);}finally{f.cleanup();}
 }
});
test('matching completed runs release operation regardless of legacy status while conclusion alone determines result',async()=>{
 for(const status of ['queued','in_progress','success','failure','timeout','unmapped'])for(const conclusion of ['success','failure','cancelled','timed_out',null,'future-result']){
  const f=await setup({respond:p=>p==='/publish/11'?Response.json({ok:true,...completedProgress(conclusion,status)}):undefined});
  try{let el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'idle',`${status}/${conclusion}`);assert.equal(publish(el).disabled,false);assert.equal(rollback(el).disabled,false);assert.equal(/Live · everyone/.test(el.textContent),conclusion==='success',`${status}/${conclusion}`);if(conclusion===null||conclusion==='future-result')assert.match(el.textContent,/Build ended · publication outcome unknown/);f.leave();el=f.mount('uk');await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'idle');assert.equal(postCount(f,'/publish'),1);assert.equal(f.calls.filter(c=>c.path==='/publish/11').length,1);}finally{f.cleanup();}
 }
});
test('completed evidence for another run is not ownership, and a failed step before completion stays unknown',async()=>{
 for(const body of [completedProgress('success','success',12),{...completedProgress('failure','failure'),runCompleted:false}]){
  const f=await setup({respond:p=>p==='/publish/11'?Response.json({ok:true,...body}):undefined});
  try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(publish(el).disabled,true);assert.doesNotMatch(el.textContent,/Live · everyone/);}finally{f.cleanup();}
 }
});


test('Publish initial read registers before awaiting and finishes original coverage after an auth replacement',async()=>{
 const held=deferred();let reads=0;const f=await setup({respond:p=>p==='/changes'&&++reads===1?held.promise:undefined});try{f.mount();await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'saving');f.auth();f.mount('uk');await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'unknown');held.resolve(Response.json({ok:true,...changes()}));await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'clear');}finally{f.cleanup();}
});
test('real HTTP hidden old rollback ACK keeps an anonymous unknown write after new owner reads finish',async()=>{
 const held=deferred(),f=await setup({respond:p=>p.startsWith('/rollback/')?held.promise:undefined});try{const old=f.mount();await f.flush();rollback(old).click();confirm(old).click();await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'saving');f.auth();const next=f.mount('uk');await f.flush();held.resolve(Response.json({ok:true,commit:C,restoredFrom:A,changedFiles:2}));await f.flush();const snapshot=f.page.inspectReloadSafety();assert.equal(snapshot.reason,'unknown');assert(snapshot.records.some(r=>r.kind==='unknown'&&r.id==='previous-session-operation'));assert.doesNotMatch(next.textContent,/Rolled back/);assert.equal(f.page.readPublishAuxiliary().phase,'idle');}finally{f.cleanup();}
});
test('each original run read can end only its matching old write; another old run remains unknown',async()=>{
 const a=deferred(),b=deferred();let count=0;const f=await setup();try{f.legacy.getPublish=()=>++count===1?a.promise:b.promise;
 let el=f.mount();await f.flush();publish(el).click();await f.flush();f.auth();el=f.mount();await f.flush();publish(el).click();await f.flush();f.auth();f.mount('uk');await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'unknown');
 a.resolve(completedProgress('cancelled'));await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'unknown');assert.equal(f.page.inspectReloadSafety().records.filter(r=>r.kind==='unknown'&&r.phase==='unknown').length,1);
 b.resolve(completedProgress('failure'));await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'clear');assert.equal(f.page.readPublishAuxiliary().phase,'idle');}finally{f.cleanup();}
});
test('known terminal proof clears registry while legacy failure and ambiguous dispatch protect it',async()=>{
 for(const [body,expected] of [[completedProgress('cancelled'),'clear'],[progress('failure'),'unknown']]){const f=await setup({respond:p=>p==='/publish/11'?Response.json({ok:true,...body}):undefined});try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.page.inspectReloadSafety().reason,expected);}finally{f.cleanup();}}
});


for(const old of [false,true])test(`an array masquerading as a rollback commit never proves ${old?'old':'current'} write completion`,async()=>{
 const held=deferred(),f=await setup({respond:p=>!old&&p.startsWith('/rollback/')?Response.json({ok:true,commit:[C],restoredFrom:A,changedFiles:2}):undefined});try{if(old)f.legacy.rollback=()=>held.promise;let el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();if(old){f.auth();el=f.mount();await f.flush();held.resolve({commit:[C],restoredFrom:A,changedFiles:2});await f.flush();}assert.equal(f.page.inspectReloadSafety().reason,'unknown');assert.doesNotMatch(el.textContent,/Rolled back to/);}finally{f.cleanup();}
});

const rollbackRejections=[[400,'invalid_revision'],[422,'revision_unavailable'],[422,'invalid_source'],[409,'format_downgrade']];
const rejection=(status,code,errors=[{code,path:'data/dishes/soup.json',message:'Completed fixture rejection'}])=>Response.json({ok:false,errors},{status});
for(const [status,code] of rollbackRejections)for(const lang of ['zh','en','uk'])test(`${lang}: completed rollback ${status}/${code} permits a different safe target without resetting the owner`,async()=>{
 const f=await setup({respond:p=>{
  if(p==='/changes'){const value=changes();value.publishes.push({sha:B,at:'2026-09-09T00:00:00Z',runId:9,isOnline:false});return Response.json({ok:true,...value});}
  if(p===`/rollback/${A}`)return rejection(status,code);
  if(p===`/rollback/${B}`)return Response.json({ok:true,commit:C,restoredFrom:B,changedFiles:2});
 }});
 try{
  let el=f.mount(lang);await f.flush();rollback(el).click();confirm(el).click();await f.flush();
  assert.equal(postCount(f,`/rollback/${A}`),1);assert.equal(f.page.readPublishAuxiliary().phase,'idle');assert.equal(f.page.inspectReloadSafety().reason,'clear');
  assert.equal(publish(el).disabled,false);assert.equal(byClass(el,'adm-pub-rollback')[1].disabled,false);assert.doesNotMatch(el.textContent,/Rolled back to|已回退到|Повернуто до/);
  byClass(el,'adm-pub-rollback')[1].click();confirm(el).click();await f.flush();
  assert.equal(postCount(f,`/rollback/${A}`),1);assert.equal(postCount(f,`/rollback/${B}`),1);assert.equal(f.page.readPublishAuxiliary().phase,'idle');
  assert.match(el.textContent,lang==='zh'?/已回退到 bbbbbbb/:lang==='uk'?/Повернуто до bbbbbbb/:/Rolled back to bbbbbbb/);
  f.leave();el=f.mount(lang);await f.flush();assert.equal(byClass(el,'adm-pub-rollback')[1].disabled,false);assert.equal(postCount(f,`/rollback/${B}`),1);
 }finally{f.cleanup();}
});
for(const [status,code] of rollbackRejections)test(`publish cannot treat rollback-only ${status}/${code} as a definite rejection`,async()=>{
 const f=await setup({respond:p=>p==='/publish'?rejection(status,code):undefined});
 try{const el=f.mount();await f.flush();publish(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(f.page.inspectReloadSafety().reason,'unknown');assert.equal(publish(el).disabled,true);assert.equal(rollback(el).disabled,true);publish(el).click();assert.equal(postCount(f,'/publish'),1);}finally{f.cleanup();}
});
for(const [status,code] of rollbackRejections)test(`rollback-only ${code} with the wrong status remains unknown`,async()=>{
 const f=await setup({respond:p=>p.startsWith('/rollback/')?rejection(status===400?409:400,code):undefined});
 try{const el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(publish(el).disabled,true);assert.equal(rollback(el).disabled,true);assert.equal(postCount(f,`/rollback/${A}`),1);}finally{f.cleanup();}
});
for(const response of [()=>rejection(422,'future_rejection'),()=>rejection(502,'upstream_error'),()=>new Response('gateway response',{status:409}),()=>rejection(409,'format_downgrade',[{code:'format_downgrade',path:'',message:'Rejected'},{code:'future_rejection',path:'',message:'Unknown'}]),()=>Promise.reject(new Error('Acknowledgement lost'))])test(`unknown rollback response ${response.toString()} retains its write gate`,async()=>{
 const f=await setup({respond:p=>p.startsWith('/rollback/')?response():undefined});
 try{let el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();f.leave();el=f.mount('uk');await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'unknown');assert.equal(f.page.inspectReloadSafety().reason,'unknown');assert.equal(publish(el).disabled,true);assert.equal(rollback(el).disabled,true);rollback(el).click();assert.equal(confirm(el),undefined);assert.equal(postCount(f,`/rollback/${A}`),1);}finally{f.cleanup();}
});
test('late rollback rejection in a changed auth session cannot clear the anonymous unknown operation',async()=>{
 const held=deferred(),f=await setup({respond:p=>p.startsWith('/rollback/')?held.promise:undefined});
 try{let el=f.mount();await f.flush();rollback(el).click();confirm(el).click();await f.flush();f.auth();el=f.mount('uk');await f.flush();held.resolve(rejection(409,'format_downgrade'));await f.flush();assert.equal(f.page.readPublishAuxiliary().phase,'idle');assert.equal(f.page.inspectReloadSafety().reason,'unknown');assert.doesNotMatch(el.textContent,/Rolled back to|Повернуто до/);}finally{f.cleanup();}
});

test('only a confirmed local publication refreshes the open tab and links to the selected menu',async()=>{
 for(const result of [completedProgress(),completedProgress('failure','failure'),progress('success'),completedProgress('success','success',12)]){
  let reads=0;
  const f=await setup({refreshLocalPublication:async()=>{reads++},respond:p=>p==='/publish/11'?Response.json({ok:true,...result}):undefined});
  try{
   const el=f.mount('zh');await f.flush();publish(el).click();await f.flush();
   const confirmed=result.runId===11&&result.runCompleted&&result.runConclusion==='success';
   assert.equal(reads,confirmed?1:0);
   const links=byClass(el,'adm-pub-link').filter(a=>a.getAttribute('href')==='#/menu?plan=week-38');
   assert.equal(links.length,confirmed?1:0);
   if(confirmed){
    assert.equal(links[0].getAttribute('target'),null);
    assert.doesNotMatch(el.textContent,/两分钟|Actions/);
    f.mount('uk');await f.flush();assert.equal(reads,1);
   }
  }finally{f.cleanup();}
 }
});
