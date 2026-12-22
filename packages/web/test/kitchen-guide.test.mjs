import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {build} = createRequire(require.resolve('vite/package.json'))('esbuild');
const web = fileURLToPath(new URL('..',import.meta.url));
const source = String.raw`export * from './src/pages/guide-catalog';
  export {actionText, sizeLabel} from './src/pages/prep-handoff';
  export {prepActionHasSize} from '@canteenos/core';
  export {parseHash} from './src/router';`;
const bundle = await build({stdin:{contents:source,resolveDir:web},bundle:true,format:'cjs',write:false,platform:'browser',
  loader:{'.css':'empty'},logLevel:'silent'});
const m={exports:{}};
new Function('module','exports',bundle.outputFiles[0].text)(m,m.exports);
const {guideEntries, findEntries, guideAddress, parseGuide, parseHash, actionText, sizeLabel, prepActionHasSize, cardURL} = m.exports;
const ids=q=>findEntries(q).map(c=>c.id);
const cuts=guideEntries.filter(c=>c.kind==='cut');
const read=f=>readFileSync(new URL(f,import.meta.url));
const actions=JSON.parse(read('../../../schemas/prep-board.schema.json')).$defs.PrepAction.enum;

test('the guide shows the same operation and dimension as the chef and the helper, never an invented size',()=>{
  assert.deepEqual(cuts.map(c=>c.id).sort(),[...actions].sort());
  for(const cut of cuts)assert.equal(cut.image.src,'./guide/cuts/'+cut.id+'.svg');
  for(const cut of cuts)for(const lang of ['zh','en','uk']){
    assert.equal(cut.name[lang],actionText(cut.id,lang));
    assert.equal(cut.measure?.[lang],prepActionHasSize(cut.id)?sizeLabel(cut.id,lang):undefined);
  }
  assert.equal(cuts.filter(c=>c.measure).length,28);
  assert.ok(ids('滚刀').includes('roll-cut'));
  assert.ok(ids('скибочки').includes('slice'));
});
test('search across languages, aliases and subtypes keeps the possible cuts distinct',()=>{
  assert.deepEqual(ids(' 西红柿 '),['tomato']);
  assert.deepEqual(ids('КУРЯЧА НІЖКА'),['chicken-thigh','chicken-drumstick']);
  assert.deepEqual(ids('мʼясо зі свинячої'),['pork-leg']);
  assert.deepEqual(ids('   LAMB  leg  '),['lamb-foreleg','lamb-hind-leg']);
  assert.deepEqual(ids('羊排'),['lamb-ribs']);
  assert.deepEqual(ids('羊腩'),['lamb-breast']);
  assert.deepEqual(ids('蒜'),['garlic-bulb','garlic-clove','garlic-scape','green-garlic']);
  assert.deepEqual(ids('大蒜瓣'),['garlic-clove']);
  assert.equal(ids('猪肉').length,5);
  assert.deepEqual(ids('🍎'),[]);
  assert.deepEqual(ids('<script>'),[]);
});
test('another food cannot become a single misleading picture by partial spelling',()=>{
  for(const query of ['牛排','猪排','小米','whole chicken','Cloves','花椒','牛排肉']) assert.deepEqual(ids(query),[],query);
  for(const query of ['牛排骨','beef short ribs']) assert.deepEqual(ids(query),['beef-ribs']);
  for(const query of ['整扇羊排','rack of lamb','каре ягняти','каре баранини']) assert.deepEqual(ids(query),['lamb-ribs']);
  for(const query of ['М’ясо','meat','肉类']) assert.equal(ids(query).length,20,query);
  for(const query of ['菜类','Овочі','Vegetables']) assert.equal(ids(query).length,32,query);
  for(const query of ['刀工','Cuts','Нарізання']) assert.equal(ids(query).length,43,query);
});
test('search by a kitchen plural and by each printed label and explicit alias',()=>{
  for(const q of ['курячі ніжки','chicken legs']) assert.deepEqual(ids(q),['chicken-thigh','chicken-drumstick']);
  for(const q of ['курячі стегна','chicken thighs']) assert.deepEqual(ids(q),['chicken-thigh']);
  for(const q of ['курячі гомілки','chicken drumsticks']) assert.deepEqual(ids(q),['chicken-drumstick']);
  for (const card of guideEntries) for(const q of [...Object.values(card.name),...(card.aliases??[])]) {
    assert.ok(ids(q).includes(card.id),card.id+' '+q);
  }
});
test('each reference and only a known reference round-trips through a portable address',()=>{
  assert.equal(guideEntries.length,95);
  for (const card of guideEntries) {
    const link=guideAddress(card);
    const parsed=parseHash(link);
    assert.equal(parsed.page,'guide');
    assert.equal(parseGuide(parsed.rest)?.card,card);
    assert.equal(cardURL('http://127.0.0.1:34902/site/?private=x#/admin/t/abc?plan=week-1',card),'http://127.0.0.1:34902/site/'+link);
  }
  assert.equal(parseGuide('').kind,'cut');
  assert.deepEqual(parseHash('#/guide/cut?plan=unrelated&meal=lunch'),{page:'guide',rest:'cut'});
  assert.equal(parseGuide('meat').kind,'meat');
  for(const bad of ['cut/unknown','meat/tomato','cut/slice/extra','cut/','meat/../bad','__proto__','toString','vegetable/constructor']){
    assert.equal(parseGuide(bad),undefined,bad);
  }
});
test('all ingredient illustrations resolve to different bounded cells on local plates',()=>{
  const cells=new Set();
  for(const entry of guideEntries.filter(x=>x.kind!=='cut')){
    const {src,col,row,rows,cols}=entry.image;
    assert.match(src,/^\.\/guide\/[a-z]+\.webp$/);
    assert.equal(read('../public/'+src).toString('ascii',8,12),'WEBP');
    assert.ok(col>=0&&col<cols&&row>=0&&row<rows);
    const cell=[src,col,row].join('-');assert.ok(!cells.has(cell),cell);
    cells.add(cell);
  }
  assert.equal(cells.size,52);
  const at=(id)=>guideEntries.find(c=>c.id===id).image;
  assert.deepEqual([at('pork-belly').col,at('pork-belly').row],[0,0]);
  assert.deepEqual([at('lamb-ribs').col,at('lamb-ribs').row],[2,2]);
  assert.deepEqual([at('lamb-breast').col,at('lamb-breast').row],[3,2]);
  assert.match(at('chicken-thigh').src,/pantry/);
  assert.match(at('duck-breast').src,/butcher/);
});
