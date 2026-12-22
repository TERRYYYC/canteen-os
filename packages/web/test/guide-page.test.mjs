import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {Element} from './team-meals-pages-unload-dom.mjs';

const require = createRequire(import.meta.url);
const {build} = createRequire(require.resolve('vite/package.json'))('esbuild');
const web = fileURLToPath(new URL('..',import.meta.url));
const bundle = await build({
  stdin:{contents:"export {render} from './src/pages/guide';",resolveDir:web},
  bundle:true,format:'cjs',write:false,platform:'browser',loader:{'.css':'empty'},logLevel:'silent',
  define:{'import.meta.env.VITE_LOCAL_MODE':'"1"','import.meta.env.VITE_WORKER_URL':'"https://test.invalid"'},
});
function setup(protocol='https:'){
  const document={createElement:t=>{
    const element=new Element(t);
    element.focus=()=>{document.activeElement=element};
    return element;
  },createTextNode:t=>new Element('',t)};
  const sessionStorage={getItem:()=>'X'.repeat(43)};
  const el=new Element('body');
  const scope={exports:{}}, events=[];
  const location={protocol,hash:'#/guide',href:'https://test.invalid/#/guide',replace:url=>events.push(url)};
  const history={state:null,replaceState(data){history.state=data},back(){events.push('back')}};
  const window={location,history,addEventListener(){},scrollTo(){}};
  new Function('module','exports','document','location','history','window','sessionStorage','fetch',bundle.outputFiles[0].text)(
    scope,scope.exports,document,location,history,window,sessionStorage,assert.fail);
  const ctx={lang:'zh',planId:'week-41',data:{},refreshLocalPublication:assert.fail,setReloadCoverage:v=>events.push(v)};
  const show=(rest='',lang='zh')=>{el.replaceChildren();scope.exports.render(el,{...ctx,lang,rest});};
  return {el,show,events,history};
}

test('back and forward restore the correct search, while direct visits never go to an unrelated page',()=>{
  const {el,show,events,history}=setup();
  show('');
  const input=el.querySelector('input');
  input.value='羊排';input.dispatchEvent({type:'input'});
  const list=history.state;
  assert.doesNotMatch(JSON.stringify(list),/羊排/);
  el.querySelector('.kg-card').click();history.state=null;show('meat/lamb-ribs');
  const detail=history.state;
  history.state=list;show('');assert.equal(el.querySelector('input').value,'羊排');
  el.querySelector('input').value='羊腿';
  el.querySelector('input').dispatchEvent({type:'input'});
  history.state=detail;show('meat/lamb-ribs');el.querySelector('.kg-back').click();
  assert.equal(events.at(-1),'back');
  history.state=null;show('vegetable');
  history.state=list;show('');assert.equal(el.querySelector('input').value,'羊腿');
  el.querySelector('input').value='羊排';el.querySelector('input').dispatchEvent({type:'input'});
  el.querySelector('.kg-card').click();history.state=null;show('meat/lamb-ribs');
  history.state=null;show('meat/lamb-ribs');el.querySelector('.kg-back').click();
  assert.equal(events.at(-1),'read-only');
});
test('search from any section returns the same trilingual picture, then clearing restores the section',()=>{
  const {el,show,events}=setup();
  show('cut');
  assert.deepEqual(events,['read-only']);
  const all=()=>el.querySelectorAll('[data-guide-entry]');
  assert.equal(all().length,43);
  const search=el.querySelector('input[type="search"]');
  for(const query of ['蒜瓣','Garlic clove','зубчик часнику']){
    search.value=query;search.dispatchEvent({type:'input'});
    assert.equal(all().length,1);
    assert.equal(all()[0].getAttribute('href'),'#/guide/vegetable/garlic-clove');
    for(const term of ['蒜瓣','Зубчики часнику','Garlic cloves']) assert.ok(all()[0].textContent.includes(term),term);
  }
  search.value='未录入';search.dispatchEvent({type:'input'});assert.equal(all().length,0);
  el.querySelector('[data-guide-reset]').click();assert.equal(search.value,'');assert.equal(all().length,43);
});
test('each section groups pictures, with no plan operations even on a missing card',()=>{
  const {el,show}=setup();
  for(const [kind,n] of [['cut',43],['meat',20],['vegetable',32]]){
    show(kind,'uk');assert.equal(el.querySelectorAll('[data-guide-entry]').length,n);
    assert.equal(el.querySelectorAll('a').some(a=>a.getAttribute('href')?.includes('admin')),false);
  }
  show('meat/nonexistent');
  assert.equal(el.querySelector('img'),null);assert.ok(el.querySelector('a[href="#/guide"]'));
});
test('a portable file offers the PNG, never a link revealing the local file path',()=>{
  const {el,show}=setup('file:');
  show('meat/lamb-ribs');
  assert.ok(el.querySelector('[data-guide-save]'));
  assert.equal(el.querySelector('[data-guide-copy]'),null);
});
test('enlarged cuts use the same three-language measures and raw ingredients link out only by choice',()=>{
  const {el,show}=setup();
  show('cut/slice');
  assert.equal(el.querySelector('img').getAttribute('src'),'./guide/cuts/slice.svg');
  for(const term of ['厚','Товщина','Thickness','Нарізати скибочками']) assert.ok(el.textContent.includes(term),term);
  assert.ok(el.querySelector('[data-guide-save]'));assert.ok(el.querySelector('[data-guide-copy]'));
  show('cut/whole');assert.equal(el.querySelector('[data-guide-measure]'),null);
  for(const [part,animal] of [['lamb-ribs','lamb'],['pork-belly','pork'],['beef-round','beef'],['chicken-wing','poultry'],['duck-breast','poultry']]){
    show('meat/'+part,'uk');
    const source=el.querySelector('a[target="_blank"]');
    const url=new URL(source.getAttribute('href'));
    assert.equal(url.origin,'https://inspection.canada.ca');assert.ok(url.pathname.endsWith('/'+animal));
    assert.equal(url.hash,'#domc');assert.match(source.getAttribute('rel'),/noreferrer/);
    assert.doesNotMatch(el.textContent,/week-41/);
  }
});
