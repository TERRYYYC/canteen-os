import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as core from '../dist/index.js';

/**
 * An invented kitchen shaped like a lunch list: three KB recipes, one lunch slot, list version 2. Nothing here is a
 * real recipe, list, revision or key. 羊腩 is row 4 of the first dish, the word the drill sentences name; 蒜 is in two
 * dishes (a bare "蒜" must ask which) and 姜 in one; some originals are vague and some were never recorded.
 */
const R1='11111111-1111-4111-8111-111111111111',R2='22222222-2222-4222-8222-222222222222',R3='33333333-3333-4333-8333-333333333333',R4='44444444-4444-4444-8444-444444444444';
const hex=id=>id.replaceAll('-','');
const REV='a1b2c3d4e5f60718293a4b5c6d7e8f90abcdef12';
const BLOB='b1b2b3b4b5b6b7b8b9b0c1c2c3c4c5c6c7c8c9b0';
/** What one confirm carries besides its rows: the digest of the preview it was cut from, the blob it was cut against, and the digest of the whole request. */
const RECEIPT={previewDigest:'1'.repeat(64),expectedBlobSha:BLOB,requestDigest:'a'.repeat(64)};
/**
 * The binding of one confirm as the route builds it: the digest of the whole request, taken here the way the
 * route takes it. The request names the list it was sent for; a retry carries what it carried the first time.
 */
const bound=(list,changes,requestId,{previewDigest='1'.repeat(64),expectedBlobSha=BLOB,basis=list.basis,shoppingListVersion=list.shoppingListVersion}={})=>
  ({previewDigest,expectedBlobSha,requestDigest:createHash('sha256').update(core.referenceRequestBinding(
    {listId:list.id,shoppingListVersion,basis,expectedBlobSha,requestId,previewDigest,changes}),'utf8').digest('hex')});
const LIST='shop-2026-12-14-fixture-lunch',PLAN='menu-week-fixture';
const LAMB='羊腩（备注为带筋整块）',GARLIC='蒜（备注为青蒜）';
/** [zh name, original amount or undefined], in list order; the lamb row is the fourth, as in the drill. */
const LAMB_ROWS=[['冬菇（厨师称香菇）','100克'],[GARLIC,undefined],['炸制用油（种类未说明）',undefined],[LAMB,'4斤'],
  ['裹粉（种类未说明）','一点点'],['老抽','来点'],['萝卜','750克'],['生抽','一点点'],['陈皮','1片'],['鸡粉','3勺']];
const CURRY_ROWS=[['鸡腿肉','按原片配比'],['盐','适量'],['咖喱粉','3克'],['洋葱','半个'],['姜','姜片若干'],['蒜','蒜末若干'],['番茄','半个']];
const DESSERT_ROWS=[['糯米粉',undefined],['南瓜',undefined]];
let serial=0;
const rowId=()=>`r${(++serial).toString(16).padStart(4,'0')}`;
/**
 * `meals` lists [recipe, date, mealType]; `sharedGarlic` binds both garlic rows to one standard identity,
 * which is how a saved list groups them. `ginger` lists [recipe, original amount or undefined] and binds every ginger
 * row to one standard identity: the first entry of a recipe takes the place of its recorded ginger row (or is added at
 * the end when it has none), a second one becomes a second row of that dish. Each call is a fresh world with its
 * template already exported.
 */
function world({meals=[[R1,'2026-12-14','lunch'],[R2,'2026-12-14','lunch'],[R3,'2026-12-14','lunch']],sharedGarlic=false,ginger=null,extraDish=null}={}){
  const dishes={},ingredients={};
  const withGinger=(id,rows)=>{
    const amounts=(ginger??[]).filter(([recipe])=>recipe===id).map(([,amount])=>amount);
    if(!amounts.length)return rows;
    const at=rows.findIndex(([zh])=>zh==='姜'),extra=amounts.map(amount=>['姜',amount]);
    return at===-1?[...rows,...extra]:rows.flatMap((row,i)=>i===at?extra:[row]);
  };
  const recipe=(id,name,rows)=>{
    const components=rows.map(([zh,originalAmount])=>{
      const key=`kbi-${hex(id)}-v1-${rowId()}`,row={knowledgeIngredientId:rowId()};
      ingredients[key]={schemaVersion:'3',name:{zh},trackStock:false};
      const standard=sharedGarlic&&zh.startsWith('蒜')?'c4a7d1b0-6b2e-4a5b-9f3f-2d1e0a9b7c66':ginger&&zh==='姜'?'c0a5e2f1-9b3d-4c7a-8e6f-5d4c3b2a1908':null;
      if(standard)Object.assign(ingredients[key],{canonicalIngredientId:standard,canonicalIngredientVersion:1});
      if(originalAmount!==undefined){row.qty={value:1,unit:'g'};row.qtySource={kind:'specified',by:'chef',date:'2026-12-01'};row.originalAmount=originalAmount;}
      return {ingredientRef:key,...row};
    });
    dishes[`kb-${hex(id)}-v1`]={schemaVersion:'3',name:{zh:name},status:'active',provenance:{source:'knowledge',recipeId:id,recipeVersion:1},components,steps:[]};
  };
  recipe(R1,'古法羊腩煲',withGinger(R1,LAMB_ROWS));recipe(R2,'土豆咖喱鸡',withGinger(R2,CURRY_ROWS));recipe(R3,'南瓜饼',DESSERT_ROWS);
  // `extraDish` is [name, rows] of a fourth invented dish, planned at the first meal: rows the three dishes never have.
  if(extraDish){recipe(R4,extraDish[0],extraDish[1]);meals=[[R4,...meals[0].slice(1)],...meals];}
  const slots=meals.map(([dishRef,date,mealType])=>({dishRef:`kb-${hex(dishRef)}-v1`,date,mealType}));
  const inputs={menuPlans:{'menu-week-fixture':{schemaVersion:'3',meals:slots}},dishes,ingredients,techniques:[]};
  const selection=[...new Map(slots.map(s=>[JSON.stringify([s.date,s.mealType]),{menuPlanRef:'menu-week-fixture',date:s.date,mealType:s.mealType}])).values()];
  const basis={sourceRevision:REV,selection};
  const list=core.createShoppingList(LIST,basis,inputs,'2');
  const projection=core.projectTeamMeals(inputs,basis,{identity:'canonical'});
  const uses=core.referenceUses(projection);
  const template=core.exportReferenceTemplate(list,projection,BLOB);
  const row=zh=>template.items.find(item=>item.label===zh);
  /** Preview `text` against a template, knowing which saved list that template describes and which rows the cook picked. */
  const preview=(text,base=template,stored=list,picks)=>core.previewReferenceChanges(base,text,{uses,stored},picks);
  /** A confirm row as the main thread's sheet has it: row key, snapshots, operation and amount, nothing else. */
  const request=(operation,quantity)=>{const r=row(LAMB);return {ingredientRef:r.ingredientRef,snapshotRefs:r.snapshotRefs,operation,...(quantity?{quantity}:{})};};
  /** The template as it would be exported again after `saved` was written. */
  const reopen=saved=>core.exportReferenceTemplate(saved,projection,'f'.repeat(40));
  return {inputs,basis,list,projection,uses,template,row,preview,request,reopen};
}
const see=w=>text=>{const p=w.preview(text);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.status,c.reasons,c.quantity,c.candidates?.map(x=>x.dish)]),notes:p.notes.map(n=>n.code)};};

test('template export keeps the agreed draft fields, order and row identity',()=>{
  const w=world();
  assert.equal(w.template.format,'shopping-reference-draft/1');
  assert.deepEqual(Object.keys(w.template),['format','listId','shoppingListVersion','expectedBlobSha','basis','requestId','items']);
  assert.deepEqual(Object.keys(w.template.items[0]),['row','dish','label','original','ingredientRef','snapshotRefs','operation','quantity']);
  assert.deepEqual([w.template.listId,w.template.shoppingListVersion,w.template.expectedBlobSha,w.template.requestId],[LIST,'2',BLOB,null]);
  assert.deepEqual(w.template.basis,{selection:[{menuPlanRef:'menu-week-fixture',date:'2026-12-14',mealType:'lunch'}],sourceRevision:REV});
  assert.equal(w.template.items.length,19);
  assert.deepEqual(w.template.items.map(i=>i.row),Array.from({length:19},(_,i)=>i+1));
  // Row order is the stored list order; identity is the list key plus its snapshots, never the number or names.
  assert.deepEqual(w.template.items.map(i=>i.ingredientRef),w.list.items.map(i=>i.ingredientRef));
  assert.equal(w.template.items.some(i=>i.operation!=='keep'||i.quantity!==null),false);
  for(const [i,item] of w.template.items.entries()){
    assert.deepEqual(item.snapshotRefs,w.list.items[i].snapshotRefs);
    assert.equal(item.dish,w.projection.dishes[w.projection.collection.items[i].sources[0].dishRef].name.zh);
  }
  const lamb=w.row(LAMB);
  assert.deepEqual([lamb.row,lamb.dish,lamb.original],[4,'古法羊腩煲','4斤']);
  assert.equal(w.row('鸡腿肉').original,'按原片配比');assert.equal(w.row(GARLIC).original,'未录');
  assert.match(lamb.ingredientRef,/^kbri-11111111111141118111111111111111-/);assert.match(lamb.snapshotRefs[0],/^kbi-11111111111141118111111111111111-v1-/);
  // A version 1 list has no snapshot column at all.
  const v1={...w.list,shoppingListVersion:'1',items:w.list.items.map(({snapshotRefs,...rest})=>rest)};
  const old=core.exportReferenceTemplate(v1,w.projection,BLOB);
  assert.equal(old.shoppingListVersion,'1');assert.equal(old.items.some(i=>'snapshotRefs' in i),false);
});

test('a row shared by two dishes names both dishes and keeps every member snapshot',()=>{
  const plain=world(),shared=world({sharedGarlic:true});
  assert.equal(shared.template.items.length,plain.template.items.length-1,'two garlic rows become one list row');
  const garlic=shared.template.items.find(i=>i.dish.includes('土豆咖喱鸡')&&i.label.startsWith('蒜'));
  assert.equal(garlic.dish,'古法羊腩煲、土豆咖喱鸡');assert.equal(garlic.snapshotRefs.length,2);assert.equal(garlic.ingredientRef,'kbci-c4a7d1b06b2e4a5b9f3f2d1e0a9b7c66');
  assert.deepEqual(shared.uses[garlic.ingredientRef].map(u=>u.dish),['古法羊腩煲','土豆咖喱鸡']);
  assert.equal(shared.preview('蒜来三个').ready,true,'one list row needs no dish name');
});

test('a row with several sources shows every original: where each is used, its dish and its amount; the first is not the whole of it and they are never added up',()=>{
  const gingerIn=t=>t.items.find(i=>i.label==='姜'),gingerOf=w=>gingerIn(w.template),at='12 月 14 日午餐 ',curry=`${at}土豆咖喱鸡`;
  // One dish with two rows of ginger, grouped into one row by one standard identity. Swapping the two changes the order and nothing else.
  const twin=world({ginger:[[R2,'40克'],[R2,'90克']]}),row=gingerOf(twin);
  assert.deepEqual([row.dish,row.snapshotRefs.length],[ '土豆咖喱鸡',2]);
  assert.equal(row.original,`${curry}：40克；${curry}：90克`);
  assert.equal(gingerOf(world({ginger:[[R2,'90克'],[R2,'40克']]})).original,`${curry}：90克；${curry}：40克`);
  // Two dishes sharing one row: the place where nothing was recorded stays visible next to the place with an amount.
  const dishes=`${at}古法羊腩煲`;
  assert.equal(gingerOf(world({ginger:[[R1,undefined],[R2,'90克']]})).original,`${dishes}：未录；${curry}：90克`);
  assert.equal(gingerOf(world({ginger:[[R1,'90克'],[R2,undefined]]})).original,`${dishes}：90克；${curry}：未录`);
  // The same dish on two days: the date tells the two places apart.
  const days=world({meals:[[R2,'2026-12-14','lunch'],[R2,'2026-12-15','dinner']],ginger:[[R2,'40克']]});
  assert.equal(gingerOf(days).original,`${curry}：40克；12 月 15 日晚餐 土豆咖喱鸡：40克`);
  // A control: one source reads as it always did, the amount alone.
  assert.equal(gingerOf(world({ginger:[[R2,'40克']]})).original,'40克');
  assert.equal(gingerOf(world()).original,'姜片若干');assert.equal(world().row(GARLIC).original,'未录');
  // The CSV carries the same text in its read-only column, with every member snapshot.
  const source=`ref1-${'a'.repeat(64)}`,lines=core.referenceTemplateCsv(twin.template,source).slice(0,-1).split('\n');
  assert.equal(lines[row.row],`"${row.row}","土豆咖喱鸡","姜","","","keep","${row.original}","${row.ingredientRef}","${row.snapshotRefs.join('|')}","${source}"`);
  // Typing on such a row saves the typed amount and nothing else. What the read-only column says in the sheet, even
  // a sum someone wrote over it, takes no part: the server's own text is what the merged sheet and the saved list keep.
  const cells=lines.map(l=>l.slice(1,-1).split('","')),sheet=rows=>rows.map(c=>c.map(x=>`"${x}"`).join(',')).join('\n');
  const typed=structuredClone(cells);typed[row.row][3]='3';typed[row.row][4]='kg';typed[row.row][5]='set';
  const merged=core.mergeReferenceCsv(twin.template,sheet(typed),source),kept=merged.items.find(i=>i.label==='姜');
  assert.deepEqual([kept.original,kept.operation,kept.quantity],[row.original,'set',{value:3,unit:'kg'}]);
  typed[row.row][6]='130克';
  const summed=core.mergeReferenceCsv(twin.template,sheet(typed),source);
  assert.deepEqual([summed.items.find(i=>i.label==='姜').original,summed.items.filter(i=>i.operation!=='keep').length],[row.original,1]);
  const preview=twin.preview(undefined,summed);
  assert.deepEqual([preview.ready,preview.changes.length,preview.changes[0].origin,preview.changes[0].quantity,preview.changes[0].ingredientRef],[true,1,'manual',{value:3,unit:'kg'},row.ingredientRef]);
  const said=twin.preview('姜参考三公斤');
  assert.deepEqual([said.ready,said.changes[0].origin,said.changes[0].quantity],[true,'dictation',{value:3,unit:'kg'}]);
  for(const [name,p] of [['typed',preview],['spoken',said]]){
    const saved=core.applyReferenceChanges(twin.list,p.changes,`req-ginger-${name}`,RECEIPT),was=twin.list.items.find(i=>i.ingredientRef===row.ingredientRef);
    const {reference,...rest}=saved.items.find(i=>i.ingredientRef===row.ingredientRef);
    assert.deepEqual(reference,{revision:1,requestId:`req-ginger-${name}`,quantity:{value:3,unit:'kg'}},name);
    assert.deepEqual(rest,was,`${name}: the row itself is as it was`);
    assert.equal(gingerIn(twin.reopen(saved)).original,row.original,`${name}: reopened, the sources read the same`);
  }
});

test('CSV is the blank entry sheet: quoted cells, three fill columns, the source in every row, and a filled copy merges back by identity',()=>{
  const w=world(),sourceOf=t=>'ref1-'+createHash('sha256').update(core.referenceTemplateSourceText(t),'utf8').digest('hex'),source=sourceOf(w.template);
  const merge=(csv,at=source)=>core.mergeReferenceCsv(w.template,csv,at);
  const csv=core.referenceTemplateCsv(w.template,source),lines=csv.slice(0,-1).split('\n');
  assert.equal(lines[0],'"原单序号","菜谱","食材","本次参考数值","单位","操作","原方（只读）","清单行标识（只读）","快照（只读）","导出来源（只读）"');
  assert.ok(lines.slice(1).every(line=>line.endsWith(`,"${source}"`)),'every row, the keep rows too, carries the same source');
  assert.equal(lines.length,w.template.items.length+1);assert.equal(csv.endsWith('\n'),true);assert.equal(csv.includes('\r'),false);
  const lamb=w.row(LAMB);
  assert.equal(lines[lamb.row],`"${lamb.row}","古法羊腩煲","${LAMB}","","","keep","4斤","${lamb.ingredientRef}","${lamb.snapshotRefs[0]}","${source}"`);
  // Fill the lamb row in a spreadsheet copy, sort the sheet the other way round, then merge: identity finds the row.
  const cells=lines.map(l=>l.slice(1,-1).split('","'));
  cells[lamb.row][3]='3';cells[lamb.row][4]='kg';cells[lamb.row][5]='set';
  const radish=w.row('萝卜');cells[radish.row][5]='clear';
  const sheet=rows=>rows.map(c=>c.map(x=>`"${x}"`).join(',')).join('\n');
  const filled=merge(sheet([cells[0],...cells.slice(1).reverse()]));
  const byRef=ref=>filled.items.find(i=>i.ingredientRef===ref);
  assert.deepEqual([byRef(lamb.ingredientRef).quantity,byRef(lamb.ingredientRef).operation,byRef(radish.ingredientRef).operation],[{value:3,unit:'kg'},'set','clear']);
  assert.deepEqual(filled.items.filter(i=>i.operation!=='keep').map(i=>i.ingredientRef).sort(),[lamb.ingredientRef,radish.ingredientRef].sort(),'every other row is still keep');
  assert.deepEqual(filled.items.map(i=>i.row),w.template.items.map(i=>i.row),'merging keeps the template rows and their order');
  assert.equal(core.referenceTemplateCsv(merge(csv,source),source),csv,'an untouched copy re-exports byte for byte');
  assert.equal(core.referenceTemplateCsv(merge('\uFEFF'+csv,source),source),csv,'a spreadsheet BOM is harmless');
  // A stale or damaged sheet stops here: unknown row, missing row, duplicated row, a unit that is not canonical.
  const tampered=structuredClone(cells);tampered[lamb.row][7]='kbri-not-in-this-list';
  assert.throws(()=>merge(sheet(tampered)),{code:'row-changed'});
  assert.throws(()=>merge(sheet(cells.filter((_,i)=>i!==radish.row))),{code:'row-changed'});
  assert.throws(()=>merge(sheet([...cells,cells[lamb.row]])),{code:'row-changed'});
  const badUnit=structuredClone(cells);badUnit[lamb.row][3]='3';badUnit[lamb.row][4]='斤';badUnit[lamb.row][5]='set';
  assert.throws(()=>merge(sheet(badUnit)),{code:'invalid-quantity'});
  assert.throws(()=>merge(''),{code:'invalid-template'});
  assert.throws(()=>core.referenceTemplateCsv(w.template,'ref1-not-a-source'),{code:'invalid-template'});
  // The last column names the saved list version the sheet was cut from. Nothing typed into the sheet is part of it, so
  // a re-export of one version pairs again; anything that makes another version of the list makes another source.
  const t=w.template,other=sourceOf({...t,expectedBlobSha:'f'.repeat(64)});
  assert.notEqual(other,source);
  assert.equal(sourceOf({...t,items:[...t.items].reverse(),requestId:'another-request'}),source,'row order and the request id take no part');
  assert.equal(sourceOf(merge(sheet(cells))),source,'what someone typed takes no part');
  assert.equal(sourceOf({...t,basis:{...t.basis,selection:[...t.basis.selection].reverse()}}),source,'the order of the scope takes no part');
  for(const [name,variant] of Object.entries({format:{...t,format:'other'},listId:{...t,listId:'other-list'},shoppingListVersion:{...t,shoppingListVersion:'1'},
    expectedBlobSha:{...t,expectedBlobSha:'f'.repeat(40)},sourceRevision:{...t,basis:{...t.basis,sourceRevision:'e'.repeat(40)}},
    selection:{...t,basis:{...t.basis,selection:[...t.basis.selection,{...t.basis.selection[0],date:'2026-12-21',mealType:'dinner'}]}}}))
    assert.notEqual(sourceOf(variant),source,`${name} makes another source`);
  // A nine-column sheet from before the source column, a row with no source, one changed digit, one keep row of another
  // version mixed in, a whole sheet of another version of the same list: all stop, and none of it is read as a change.
  const idle=cells.findIndex((c,i)=>i>0&&c[5]==='keep');
  assert.throws(()=>merge(sheet(cells.map(c=>c.slice(0,9)))),error=>error.code==='invalid-template'&&/九列的旧录入表/.test(error.message));
  const blank=structuredClone(cells);blank[idle][9]='';
  assert.throws(()=>merge(sheet(blank)),error=>error.code==='sheet-source'&&/没有导出来源/.test(error.message));
  const mixed=structuredClone(cells);mixed[idle][9]=other;
  assert.throws(()=>merge(sheet(mixed)),error=>error.code==='sheet-source'&&/不是同一份清单版本/.test(error.message));
  assert.throws(()=>merge(sheet(cells),other),'a whole sheet of another version of the same list, row keys and snapshots alike');
  assert.throws(()=>merge(sheet(cells),source.slice(0,-1)+(source.endsWith('0')?'1':'0')),'one changed digit');
  // Reading columns may hold quotes and line breaks: they survive a round trip, and the parsed rows still have ten cells.
  const quoted={...t,items:t.items.map((item,at)=>at===0?{...item,dish:'姜"丝\n（切片）',label:'姜\n"嫩"'}:item)},atQuoted=sourceOf(quoted);
  const quotedCsv=core.referenceTemplateCsv(quoted,atQuoted);
  assert.ok(quotedCsv.includes('"姜""丝\n（切片）"'));
  assert.equal(core.referenceTemplateCsv(core.mergeReferenceCsv(quoted,quotedCsv,atQuoted),atQuoted),quotedCsv);
  assert.deepEqual(core.referenceCsvRows('\uFEFF'+quotedCsv).map(row=>row.length),Array.from({length:quoted.items.length+1},()=>10),'the header and every row, quotes and line breaks included');
});

test('pairing keeps the identity of every kind of row: a version 1 row by its key alone, a version 2 row by its key and all of its snapshots',()=>{
  const sourceOf=t=>'ref1-'+createHash('sha256').update(core.referenceTemplateSourceText(t),'utf8').digest('hex');
  const sheet=rows=>rows.map(c=>c.map(x=>`"${x}"`).join(',')).join('\n');
  const rowsOf=t=>{const source=sourceOf(t),lines=core.referenceTemplateCsv(t,source).slice(0,-1).split('\n');return {source,cells:lines.map(l=>l.slice(1,-1).split('","'))};};
  // Version 1: no snapshot column at all, so the key alone is the identity. Re-sorted, the rows still find theirs.
  const w=world(),v1={...w.list,shoppingListVersion:'1',items:w.list.items.map(({snapshotRefs,...rest})=>rest)};
  const old=core.exportReferenceTemplate(v1,w.projection,BLOB),lamb=old.items.find(i=>i.label===LAMB),radish=old.items.find(i=>i.label==='萝卜');
  const first=rowsOf(old);
  assert.ok(first.cells.slice(1).every(cells=>cells[8]===''),'a version 1 sheet leaves the snapshot cell empty');
  first.cells[lamb.row][3]='3';first.cells[lamb.row][4]='kg';first.cells[lamb.row][5]='set';first.cells[radish.row][5]='clear';
  const mergedOld=core.mergeReferenceCsv(old,sheet([first.cells[0],...first.cells.slice(1).reverse()]),first.source);
  assert.deepEqual([mergedOld.items.find(i=>i.ingredientRef===lamb.ingredientRef).quantity,mergedOld.items.find(i=>i.ingredientRef===radish.ingredientRef).operation,
    mergedOld.items.some(i=>'snapshotRefs' in i),mergedOld.items.filter(i=>i.operation!=='keep').length],[{value:3,unit:'kg'},'clear',false,2]);
  // Version 2 with several snapshots: the cell joins them with a bar, and the row is found by key and the whole set.
  const shared=world({sharedGarlic:true}),garlic=shared.template.items.find(i=>i.snapshotRefs.length===2),second=rowsOf(shared.template);
  assert.equal(second.cells[garlic.row][8],garlic.snapshotRefs.join('|'));
  second.cells[garlic.row][3]='2500';second.cells[garlic.row][4]='g';second.cells[garlic.row][5]='set';
  const mergedNew=core.mergeReferenceCsv(shared.template,sheet(second.cells),second.source),found=mergedNew.items.find(i=>i.ingredientRef===garlic.ingredientRef);
  assert.deepEqual([found.quantity,found.snapshotRefs],[{value:2500,unit:'g'},garlic.snapshotRefs]);
  // One snapshot swapped for another, or one of them dropped, is not this row.
  for(const other of [garlic.snapshotRefs[0],`${garlic.snapshotRefs[0]}|kbi-not-a-member`]){
    const stray=structuredClone(second.cells);stray[garlic.row][8]=other;
    assert.throws(()=>core.mergeReferenceCsv(shared.template,sheet(stray),second.source),{code:'row-changed'});
  }
});

test('the two drill sentences set and clear only the named row; every other row is untouched',()=>{
  const w=world();
  const set=w.preview('十二月十四日午餐，古法羊腩煲的羊腩，这次参考三公斤。萝卜先不改。');
  assert.equal(set.ready,true);assert.equal(set.changes.length,1);
  const [change]=set.changes,lamb=w.row(LAMB);
  assert.deepEqual([change.ingredientRef,change.snapshotRefs,change.operation,change.quantity,change.origin,change.status,change.reasons,change.before,change.row,change.label],
    [lamb.ingredientRef,lamb.snapshotRefs,'set',{value:3,unit:'kg'},'dictation','ready',[],null,lamb.row,LAMB]);
  assert.deepEqual(set.notes.map(n=>[n.code,n.ingredientRef,n.quote]),[['keep',w.row('萝卜').ingredientRef,'萝卜先不改']]);
  assert.deepEqual(Object.keys(set),['format','listId','shoppingListVersion','expectedBlobSha','basis','ready','changes','notes']);
  const short=w.preview('这次午餐羊腩参考三公斤');
  assert.equal(short.ready,true);assert.deepEqual(short.changes[0].quantity,{value:3,unit:'kg'});assert.equal(short.notes.length,0);
  const saved=core.applyReferenceChanges(w.list,short.changes,'req-0001',RECEIPT);
  const stored={revision:1,requestId:'req-0001',quantity:{value:3,unit:'kg'}};
  assert.deepEqual(saved.items.find(i=>i.ingredientRef===lamb.ingredientRef).reference,stored);
  // Only that one item differs: decisions, snapshots and every other row are the same, and the input list is not mutated.
  assert.deepEqual(saved.basis,w.list.basis);assert.equal(saved.items.length,w.list.items.length);assert.equal(w.list.items.some(i=>i.reference),false);
  for(const [i,item] of saved.items.entries()){const {reference,...rest}=item;assert.deepEqual(rest,w.list.items[i]);assert.equal(reference!==undefined,i===lamb.row-1);}
  // Reopen from the saved list: the stored value is the before state, and the clear sentence removes it with a new revision.
  const cleared=w.preview('清除羊腩本次参考量',w.reopen(saved),saved);
  assert.equal(cleared.ready,true);assert.equal(cleared.changes[0].operation,'clear');assert.deepEqual(cleared.changes[0].before,stored);
  assert.equal(w.preview('清掉刚才羊腩的本次参考量',w.reopen(saved),saved).ready,true);
  const after=core.applyReferenceChanges(saved,cleared.changes,'req-0002',RECEIPT);
  assert.deepEqual(after.items.find(i=>i.ingredientRef===lamb.ingredientRef).reference,{revision:2,requestId:'req-0002'});
  assert.deepEqual(after.items.filter(i=>i.ingredientRef!==lamb.ingredientRef),saved.items.filter(i=>i.ingredientRef!==lamb.ingredientRef));
  // Clearing a blank row is not offered as a change.
  const blank=w.preview('清除萝卜本次参考量');
  assert.equal(blank.ready,false);assert.deepEqual(blank.changes,[]);assert.deepEqual(blank.notes.map(n=>n.code),['unchanged']);
});

test('same name, missing unit, per-serving nets, original amounts and buy instructions are routed, never written',()=>{
  const w=world();
  // 蒜 sits in two dishes: list the dish names, and a clove is not turned into grams.
  assert.deepEqual(see(w)('蒜来三瓣'),{ready:false,changes:[['蒜','needs-input',['ambiguous-row','unit-unconfirmed'],undefined,['古法羊腩煲','土豆咖喱鸡']]],notes:[]});
  // A definite amount heard for a shared name keeps its unit: once the cook chooses the row, it saves as heard.
  const shared=w.preview('蒜参考三公斤').changes[0];
  assert.deepEqual([shared.status,shared.reasons,shared.quantity,shared.candidates.length],['needs-input',['ambiguous-row'],{value:3,unit:'kg'},2]);
  const named=w.preview('土豆咖喱鸡的蒜来三瓣');
  assert.deepEqual(named.changes[0].reasons,['unit-unconfirmed']);assert.deepEqual(named.changes[0].suggestion,{value:3,unit:'pcs'});
  assert.equal(named.ready,false,'a clove waits until its meaning as a count is confirmed');
  assert.equal(w.preview('土豆咖喱鸡的蒜来三个').ready,true);assert.equal(w.preview('土豆咖喱鸡的蒜来三个').changes[0].quantity.unit,'pcs');
  const ginger=w.preview('姜来两块');
  assert.deepEqual([ginger.changes[0].label,ginger.changes[0].reasons,ginger.changes[0].suggestion],['姜',['unit-unconfirmed'],{value:2,unit:'pcs'}]);
  assert.equal(w.preview('姜来两个').ready,true);
  assert.deepEqual(see(w)('羊腩 3'),{ready:false,changes:[[LAMB,'needs-input',['missing-unit'],undefined,undefined]],notes:[]});
  assert.deepEqual(see(w)('每份净料 80 克'),{ready:false,changes:[],notes:['recipe-quantity']});
  assert.deepEqual(see(w)('片子里是 5 斤'),{ready:false,changes:[],notes:['original-recipe']});
  // Quantity and purchase state are separate: the packs are offered, "already bought" never ticks the box.
  const buy=w.preview('羊腩改成两包，已经买了');
  assert.deepEqual([buy.ready,buy.changes[0].quantity,buy.changes[0].status,buy.notes.map(n=>n.code)],[true,{value:2,unit:'pack'},'ready',['purchase-status']]);
  assert.equal('decision' in buy.changes[0],false);
  assert.deepEqual(see(w)('改成两包，已经买了'),{ready:false,changes:[['','needs-input',['missing-target'],{value:2,unit:'pack'},undefined]],notes:['purchase-status']});
  assert.deepEqual(see(w)('羊腩三斤').changes[0].slice(0,3),[LAMB,'needs-input',['unit-unconfirmed']]);
  assert.deepEqual(w.preview('羊腩三斤').changes[0].suggestion,{value:1.5,unit:'kg'});
  assert.deepEqual(see(w)('牛肉参考两公斤'),{ready:false,changes:[['牛肉','needs-input',['unknown-ingredient'],{value:2,unit:'kg'},undefined]],notes:[]},'the name is not in the list, and the amount heard stays with it');
  assert.deepEqual(see(w)('羊腩适量'),{ready:false,changes:[[LAMB,'rejected',['vague-amount'],undefined,undefined]],notes:[]});
  for(const text of ['羊腩百分之五','羊腩 5%','羊腩 -3公斤','羊腩 0公斤'])assert.equal(see(w)(text).changes[0][1],'rejected',text);
  // "不要改了" drops the unsubmitted preview only; nothing here says a stored value is deleted.
  const cancel=w.preview('羊腩参考三公斤。这个不要改了。');
  assert.equal(cancel.ready,false);assert.deepEqual(cancel.changes,[]);assert.deepEqual(cancel.notes.map(n=>n.code),['cancel']);
  const all=w.preview('羊腩参考三公斤，萝卜 600 克。算了，都不要改。');
  assert.deepEqual([all.changes,all.notes.map(n=>n.code)],[[],['cancel']]);
});

test('scope must match the list; a row wider than the spoken scope asks before it is used',()=>{
  const w=world();
  for(const text of ['晚餐羊腩参考三公斤','十二月二十日午餐羊腩参考三公斤','明天午餐羊腩参考三公斤'])
    assert.deepEqual(w.preview(text).changes[0].reasons,['scope-mismatch'],text);
  assert.equal(w.preview('十二月十四日午餐羊腩参考三公斤').ready,true);assert.equal(w.preview('12月14日午餐羊腩参考三公斤').ready,true);
  const wide=world({meals:[[R1,'2026-12-14','lunch'],[R2,'2026-12-14','lunch'],[R1,'2026-12-14','dinner']]});
  const lunch=wide.preview('这次午餐羊腩参考三公斤');
  assert.deepEqual(lunch.changes[0].reasons,['row-scope-wider']);assert.equal(lunch.ready,false);
  assert.deepEqual(lunch.changes[0].quantity,{value:3,unit:'kg'},'the heard amount stays with the row, so confirming the whole row saves it as heard');
  // The row is opened up: every meal it stands for, and which of them the cook named.
  const at=(mealType,covered)=>({date:'2026-12-14',mealType,dish:'古法羊腩煲',covered});
  assert.deepEqual(lunch.changes[0].uses,[at('lunch',true),at('dinner',false)]);
  assert.deepEqual(wide.preview('早餐羊腩参考三公斤').changes[0].uses,[at('lunch',false),at('dinner',false)]);
  assert.equal(wide.preview('羊腩参考三公斤').changes[0].uses,undefined,'a row taken as a whole is not opened up');
  assert.equal(wide.preview('十二月十四日午餐和晚餐羊腩参考三公斤').ready,true);
  assert.equal(wide.preview('十二月十四日午餐和晚餐羊腩参考三公斤').changes[0].uses,undefined);
  // Confirming the whole row is the cook typing that amount for the row; it then answers the narrower spoken request.
  const whole=structuredClone(wide.template),lambRow=whole.items.find(item=>item.label===LAMB);
  Object.assign(lambRow,{operation:'set',quantity:{value:3,unit:'kg'}});
  const taken=wide.preview('这次午餐羊腩参考三公斤',whole);
  assert.deepEqual([taken.ready,taken.changes.length,taken.changes[0].origin,taken.changes[0].quantity,taken.changes[0].uses],[true,1,'manual',{value:3,unit:'kg'},undefined]);
  // Clearing is held to the same rule: "lunch only" must not take away what dinner stands for.
  const stored=core.applyReferenceChanges(wide.list,[{ingredientRef:lambRow.ingredientRef,snapshotRefs:lambRow.snapshotRefs,operation:'set',quantity:{value:3,unit:'kg'}}],'req-whole-row-1',RECEIPT);
  const clearLunch=wide.preview('清除午餐羊腩本次参考量',wide.template,stored);
  assert.deepEqual([clearLunch.ready,clearLunch.changes[0].operation,clearLunch.changes[0].reasons,clearLunch.changes[0].uses],[false,'clear',['row-scope-wider'],[at('lunch',true),at('dinner',false)]]);
  const wholeClear=structuredClone(wide.template);Object.assign(wholeClear.items.find(item=>item.label===LAMB),{operation:'clear',quantity:null});
  const cleared=wide.preview('清除午餐羊腩本次参考量',wholeClear,stored);
  assert.deepEqual([cleared.ready,cleared.changes.length,cleared.changes[0].operation,cleared.changes[0].uses],[true,1,'clear',undefined]);
  assert.equal(wide.preview('羊腩参考三公斤').ready,true,'the same row with no narrower scope is the whole row');
  assert.equal(wide.preview('十二月十四日午餐和晚餐羊腩参考三公斤').ready,true);
  // A weekday cannot be placed on this list, so it is a scope to confirm. The digit inside it is never the amount.
  const tuesday=w.preview('周二午餐羊腩参考三公斤').changes[0];
  assert.deepEqual([tuesday.status,tuesday.reasons,tuesday.quantity,tuesday.amount],['needs-input',['scope-mismatch'],{value:3,unit:'kg'},undefined]);
  for(const day of ['周二','星期三','礼拜五','本周','这周','周末','大后天'])
    assert.deepEqual(w.preview(`${day}午餐羊腩参考三公斤`).changes[0].quantity,{value:3,unit:'kg'},day);
});

test('a clause that names something the list does not have never falls back on the row named before it',()=>{
  const w=world(),held=['','needs-input',['missing-target'],{value:3,unit:'kg'},undefined],beef=['牛肉','needs-input',['unknown-ingredient'],{value:3,unit:'kg'},undefined];
  // The kept row is not what the next clause is about, and beef is not in the list at all.
  assert.deepEqual(see(w)('羊腩先不改，牛肉参考三公斤'),{ready:false,changes:[beef],notes:['keep']});
  // A row said to stay as it is is not the target of a bare amount either.
  assert.deepEqual(see(w)('羊腩先不改，参考三公斤'),{ready:false,changes:[held],notes:['keep']});
  // A row number past either end of the list (19 rows here) is unknown too.
  for(const number of [0,20,99])assert.deepEqual(see(w)(`羊腩，第${number}行参考三公斤`),{ready:false,changes:[[`第 ${number} 行`,'needs-input',['unknown-ingredient'],{value:3,unit:'kg'},undefined]],notes:[]},String(number));
  // What a clause names is still carried on to the bare amount right after it.
  assert.deepEqual(see(w)('羊腩，参考三公斤'),{ready:true,changes:[[LAMB,'ready',[],{value:3,unit:'kg'},undefined]],notes:[]});
  assert.equal(w.preview('第4行参考三公斤').changes[0].ingredientRef,w.row(LAMB).ingredientRef);
});

test('a date or a meal qualifies the clause it is in and carries on to the clauses after it, not to the row before',()=>{
  // The first dish is lunch and dinner; the second is dinner only.
  const w=world({meals:[[R1,'2026-12-14','lunch'],[R1,'2026-12-14','dinner'],[R2,'2026-12-14','dinner']]});
  const shape=p=>p.changes.map(c=>[c.label,c.status,c.reasons,c.quantity]);
  // Lunch for the lamb and dinner for the onion: the lamb row is held to the lunch that was said for it.
  assert.deepEqual(shape(w.preview('午餐羊腩参考九公斤，晚餐洋葱参考九公斤')),
    [[LAMB,'needs-input',['row-scope-wider'],{value:9,unit:'kg'}],['洋葱','ready',[],{value:9,unit:'kg'}]]);
  // A clause with no scope of its own carries on the one before it.
  assert.deepEqual(shape(w.preview('午餐羊腩参考九公斤，洋葱参考九公斤')),[[LAMB,'needs-input',['row-scope-wider'],{value:9,unit:'kg'}],['洋葱','needs-input',['scope-mismatch'],{value:9,unit:'kg'}]]);
  // A scope said on its own holds for the row named after it, and a clause's own meal is laid over the sentence's date.
  const days=world({meals:[[R1,'2026-12-14','lunch'],[R1,'2026-12-15','lunch'],[R2,'2026-12-14','lunch']]});
  for(const text of ['十二月十四日，羊腩参考三公斤','十二月十四日，午餐羊腩参考三公斤','十二月十四日午餐，羊腩，这次参考三公斤'])
    assert.deepEqual([days.preview(text).ready,days.preview(text).changes[0].reasons,days.preview(text).changes[0].quantity],[false,['row-scope-wider'],{value:3,unit:'kg'}],text);
  assert.equal(days.preview('十四号和十五号，羊腩参考三公斤').ready,true,'both days named: the whole row');
  // The scope a row was named under stays with a bare amount after it, even across a sentence's end.
  assert.deepEqual(w.preview('午餐羊腩。参考三公斤').changes[0].reasons,['row-scope-wider']);
  // A new sentence does not inherit the one before: its first row is named with no scope.
  assert.deepEqual(shape(w.preview('午餐羊腩参考三公斤。洋葱参考三公斤')),[[LAMB,'needs-input',['row-scope-wider'],{value:3,unit:'kg'}],['洋葱','ready',[],{value:3,unit:'kg'}]]);
});

test('a weekday is read against the list’s own dates: a row two lunches share, spoken for Monday, is held and opened up',()=>{
  // 2026-12-14 is a Monday. The first dish is also Tuesday's lunch, so each of its rows stands for two lunches.
  const week=world({meals:[[R1,'2026-12-14','lunch'],[R2,'2026-12-14','lunch'],[R3,'2026-12-14','lunch'],[R1,'2026-12-15','lunch']]});
  const monday=week.preview('周一的萝卜参考三公斤'),radish=monday.changes[0];
  assert.deepEqual([monday.ready,radish.reasons,radish.quantity,radish.uses],[false,['row-scope-wider'],{value:3,unit:'kg'},
    [{date:'2026-12-14',mealType:'lunch',dish:'古法羊腩煲',covered:true},{date:'2026-12-15',mealType:'lunch',dish:'古法羊腩煲',covered:false}]]);
  assert.equal(week.preview('周一周二的萝卜参考三公斤').ready,true,'both days named');
  assert.deepEqual(week.preview('星期二萝卜参考三公斤').changes[0].reasons,['row-scope-wider'],'Tuesday alone is held as well');
  assert.equal(week.preview('周一古法羊腩煲的萝卜参考三公斤').ready,false,'the dish does not widen the day');
  // A day this list does not have, and a day that needs today's date, are a scope to settle, never a guess.
  for(const text of ['周三萝卜参考三公斤','下周二萝卜参考三公斤','这周一萝卜参考三公斤','周一明天萝卜参考三公斤'])
    assert.deepEqual([week.preview(text).ready,week.preview(text).changes[0].reasons[0],week.preview(text).changes[0].quantity],[false,'scope-mismatch',{value:3,unit:'kg'}],text);
  // The list's own day is a Monday here, so 周一 names it; a list with no Monday at all reads the weekday as a mismatch.
  assert.equal(world().preview('周一萝卜参考三公斤').ready,true);
  const tuesday=world({meals:[[R1,'2026-12-15','lunch'],[R2,'2026-12-15','lunch'],[R3,'2026-12-15','lunch']]});
  assert.deepEqual(tuesday.preview('周一萝卜参考三公斤').changes[0].reasons,['scope-mismatch']);
  assert.equal(tuesday.preview('礼拜二萝卜参考三公斤').ready,true);
});

test('a weekday the list has more than once asks which of them, unless the cook says every one: nothing of it is split or guessed',()=>{
  // 2026-12-14 and 2026-12-21 are both Mondays. The first dish is both lunches, so each of its rows stands for two Mondays.
  const mondays=world({meals:[[R1,'2026-12-14','lunch'],[R2,'2026-12-14','lunch'],[R3,'2026-12-14','lunch'],[R1,'2026-12-21','lunch']]});
  const both=[{date:'2026-12-14',mealType:'lunch',dish:'古法羊腩煲',covered:false},{date:'2026-12-21',mealType:'lunch',dish:'古法羊腩煲',covered:false}];
  const first=mondays.preview('周一的萝卜参考三公斤'),radish=first.changes[0];
  assert.deepEqual([first.ready,radish.status,radish.reasons,radish.quantity,radish.uses],[false,'needs-input',['ambiguous-day'],{value:3,unit:'kg'},both]);
  assert.equal(mondays.preview('清除周一的萝卜本次参考量').changes[0].reasons.join(),'ambiguous-day','a clear is held the same way');
  // A row used on one of the two Mondays only is that row whole: whichever Monday was meant, it is the same row.
  const curry=mondays.preview('周一的咖喱粉参考三公斤');
  assert.deepEqual([curry.ready,curry.changes[0].quantity,curry.changes[0].uses],[true,{value:3,unit:'kg'},undefined]);
  // The date said settles the day. The row still stands for both Mondays, so one date is held as narrower, not saved.
  for(const text of ['十二月十四日的萝卜参考三公斤','12月14日周一的萝卜参考三公斤']){
    const p=mondays.preview(text);
    assert.deepEqual([p.ready,p.changes[0].reasons,p.changes[0].uses.map(u=>u.covered)],[false,['row-scope-wider'],[true,false]],text);
  }
  // "Every Monday" names them all, and is not read as a per-serving quantity.
  for(const text of ['每个周一的萝卜参考三公斤','每一个周一的萝卜参考三公斤','每周一萝卜参考三公斤','每个星期一萝卜参考三公斤','每周一，萝卜参考三公斤']){
    const p=mondays.preview(text);
    assert.deepEqual([p.ready,p.changes[0].uses,p.notes.length],[true,undefined,0],text);
  }
  assert.deepEqual(see(mondays)('每份净料三公斤'),{ready:false,changes:[],notes:['recipe-quantity']});
  assert.deepEqual(see(mondays)('每人萝卜三公斤'),{ready:false,changes:[],notes:['recipe-quantity']});
  // A meal said with the unsettled weekday waits for the date too; a weekday the list does not have is still a mismatch.
  assert.deepEqual(mondays.preview('周一午餐的萝卜参考三公斤').changes[0].reasons,['ambiguous-day']);
  assert.deepEqual(mondays.preview('周一，萝卜参考三公斤').changes[0].reasons,['ambiguous-day'],'the weekday carries on to the clause after it');
  assert.deepEqual(mondays.preview('周一，午餐萝卜参考三公斤').changes[0].reasons,['ambiguous-day']);
  assert.deepEqual(mondays.preview('周一周二的萝卜参考三公斤').changes[0].reasons,['scope-mismatch','ambiguous-day']);
  // A name the list does not have, said of an unsettled Monday, is unknown first and waits for the day as well.
  assert.deepEqual(mondays.preview('周一的牛肉参考三公斤').changes[0].reasons,['unknown-ingredient','ambiguous-day']);
  assert.deepEqual(mondays.preview('周一的蒜参考三公斤').changes[0].reasons.slice(0,1),['ambiguous-row']);
  // The name a stranger is asked about is the whole of what was said, with no particle left in front of it.
  assert.deepEqual([mondays.preview('周一的牛肉参考三公斤').changes[0].label,mondays.preview('每个周一的牛肉参考三公斤').changes[0].label,
    mondays.preview('周一 的牛肉参考三公斤').changes[0].label,mondays.preview('古法羊腩煲的牛肉参考三公斤').changes[0].label],['牛肉','牛肉','牛肉','古法羊腩煲的牛肉']);
  assert.equal(world().preview('十二月十四日午餐的牛肉参考三公斤').changes[0].label,'牛肉');
  assert.equal(world().preview('这次牛肉参考三公斤').changes[0].label,'牛肉');
  assert.equal(world().preview('这次午餐古法羊腩煲的羊腩，这次参考三公斤').ready,true,'the drill sentence still finds its row');
});

test('a purchase instruction, an amount with no row, a negative and two amounts never become a reference',()=>{
  const w=world(),ready=[LAMB,'ready',[],{value:3,unit:'kg'},undefined];
  // "买三公斤羊腩" tells the buyer what to buy; it does not set what this list refers to.
  for(const text of ['买三公斤羊腩','羊腩买三公斤','采购羊腩三公斤'])
    assert.deepEqual(see(w)(text),{ready:false,changes:[],notes:['purchase-status']},text);
  // A status said of a row still names it for a bare amount after it, and 参考 is a reference as before.
  assert.deepEqual(see(w)('羊腩已经买了，参考三公斤'),{ready:true,changes:[ready],notes:['purchase-status']});
  // An instruction of its own names no row for a bare amount after it.
  assert.deepEqual(see(w)('羊腩买三公斤，参考五公斤'),{ready:false,changes:[['','needs-input',['missing-target'],{value:5,unit:'kg'},undefined]],notes:['purchase-status']});
  // An amount or a clearing with no row is waiting for an answer; it is never only a note.
  assert.deepEqual(see(w)('清除'),{ready:false,changes:[['','needs-input',['missing-target'],undefined,undefined]],notes:[]});
  assert.deepEqual(see(w)('这次午餐参考三公斤'),{ready:false,changes:[['','needs-input',['missing-target'],{value:3,unit:'kg'},undefined]],notes:[]});
  assert.deepEqual(see(w)('改成两包，已经买了'),{ready:false,changes:[['','needs-input',['missing-target'],{value:2,unit:'pack'},undefined]],notes:['purchase-status']});
  assert.deepEqual(see(w)('清除牛肉本次参考量'),{ready:false,changes:[['牛肉','needs-input',['unknown-ingredient'],undefined,undefined]],notes:[]});
  for(const text of ['羊腩参考负三公斤','羊腩参考-3公斤','羊腩参考零公斤'])assert.equal(see(w)(text).changes[0][1],'rejected',text);
  // Two amounts in one clause: which one was meant is for the cook to say.
  for(const text of ['羊腩参考三公斤或五公斤','羊腩参考三公斤500克'])assert.deepEqual(see(w)(text),{ready:false,changes:[[LAMB,'needs-input',['ambiguous-amount'],undefined,undefined]],notes:[]},text);
  assert.deepEqual(see(w)('羊腩参考三公斤半'),{ready:true,changes:[[LAMB,'ready',[],{value:3.5,unit:'kg'},undefined]],notes:[]},'半 is part of the one amount');
});

test('choosing one of two rows that share a name keeps the scope the words stated',()=>{
  // Two rows called 蒜: the first dish's stands for lunch and dinner, the second dish's for lunch only.
  const w=world({meals:[[R1,'2026-12-14','lunch'],[R1,'2026-12-14','dinner'],[R2,'2026-12-14','lunch']]});
  const garlic=dish=>w.template.items.find(item=>item.dish===dish&&item.label.startsWith('蒜')).row;
  const [both,lunch]=[garlic('古法羊腩煲'),garlic('土豆咖喱鸡')];
  assert.deepEqual(w.preview('晚餐蒜参考三公斤').changes[0].reasons,['ambiguous-row']);
  // Picking the row of two meals is held to the meal that was named, exactly as if the words had named it outright.
  const picked=w.preview('晚餐蒜参考三公斤',w.template,w.list,{蒜:both});
  assert.deepEqual([picked.ready,picked.changes[0].row,picked.changes[0].reasons,picked.changes[0].quantity,picked.changes[0].uses?.length],
    [false,both,['row-scope-wider'],{value:3,unit:'kg'},2]);
  assert.deepEqual(w.preview('晚餐蒜参考三公斤',w.template,w.list,{蒜:lunch}).changes[0].reasons,['scope-mismatch']);
  assert.equal(w.preview('午餐和晚餐蒜参考三公斤',w.template,w.list,{蒜:both}).ready,true,'both meals named: the picked row is taken whole');
  // A choice that is not one of the rows offered for that name settles nothing, and a pick for another name is ignored.
  assert.deepEqual(w.preview('晚餐蒜参考三公斤',w.template,w.list,{蒜:lunch+1}).changes[0].reasons,['ambiguous-row']);
  assert.deepEqual(w.preview('晚餐蒜参考三公斤',w.template,w.list,{姜:both}).changes[0].reasons,['ambiguous-row']);
  assert.deepEqual(w.preview('古法羊腩煲的蒜晚餐参考三公斤').changes[0].reasons,['row-scope-wider'],'a dish in the words was always kept to the scope');
});

test('numbers, row numbers and the read-me columns resolve deterministically; an equal value is not a change',()=>{
  const w=world(),value=text=>{const p=w.preview(text);return p.ready?p.changes[0].quantity:p;};
  assert.deepEqual(value('羊腩参考3kg'),{value:3,unit:'kg'});assert.deepEqual(value('羊腩参考 3.5 千克'),{value:3.5,unit:'kg'});
  // 三千克 is said as 三·千克: the same weight as 三千·克, saved in the unit the cook used.
  assert.deepEqual(value('羊腩参考三千克'),{value:3,unit:'kg'});assert.deepEqual(value('羊腩参考两千五百克'),{value:2500,unit:'g'});
  assert.deepEqual(see(w)('羊腩参考千克'),{ready:false,changes:[[LAMB,'rejected',['invalid-quantity'],undefined,undefined]],notes:[]},'千克 with no number is pointed out, not read as a thousand');
  assert.deepEqual(see(w)('羊腩 3 千克'),{ready:true,changes:[[LAMB,'ready',[],{value:3,unit:'kg'},undefined]],notes:[]});
  assert.deepEqual(value('羊腩参考十公斤'),{value:10,unit:'kg'});assert.deepEqual(value('冬菇参考半公斤'),{value:0.5,unit:'kg'});
  assert.deepEqual(value('香菇参考半公斤'),{value:0.5,unit:'kg'});assert.equal(w.preview('香菇参考半公斤').changes[0].label,'冬菇（厨师称香菇）');
  assert.equal(w.preview('第4行参考三公斤').changes[0].ingredientRef,w.row(LAMB).ingredientRef);
  assert.deepEqual(value('洋葱来三个'),{value:3,unit:'pcs'});assert.deepEqual(value('鸡粉来两茶匙'),{value:2,unit:'tsp'});
  assert.equal(w.preview('鸡粉来三勺').ready,false,'a bare spoon is not a registered unit');
  const two=w.preview('羊腩参考三公斤，萝卜600克');
  assert.equal(two.ready,true);assert.deepEqual(two.changes.map(c=>c.quantity),[{value:3,unit:'kg'},{value:600,unit:'g'}]);
  const saved=core.applyReferenceChanges(w.list,two.changes,'req-0003',RECEIPT);
  const same=w.preview('羊腩参考三公斤',w.reopen(saved),saved);
  assert.deepEqual(same.changes,[]);assert.deepEqual(same.notes.map(n=>n.code),['unchanged']);
  // As the service hands a saved list back, the amount's keys are in the schema's order, not the parser's. The same
  // value is still the same value: a preview that offers it would be refused at the confirm as nothing to save.
  const stored=structuredClone(saved);
  Object.assign(stored.items.find(item=>item.ingredientRef===w.row(LAMB).ingredientRef).reference,{quantity:{unit:'kg',value:3}});
  const again=w.preview('羊腩参考三公斤',w.reopen(stored),stored);
  assert.deepEqual(again.changes,[]);assert.deepEqual(again.notes.map(n=>n.code),['unchanged']);
  const typedAgain=w.reopen(stored),filled=w.row(LAMB);Object.assign(typedAgain.items.find(item=>item.ingredientRef===filled.ingredientRef),{operation:'set',quantity:{value:3,unit:'kg'}});
  assert.deepEqual(w.preview('',typedAgain,stored).changes,[]);assert.deepEqual(w.preview('',typedAgain,stored).notes.map(n=>n.code),['unchanged']);
});

test('a filled sheet is the typed path with its own origin; a row both typed and spoken asks which one',()=>{
  const w=world(),lamb=w.row(LAMB),withRow=(operation,quantity)=>w.template.items.map(i=>i.ingredientRef===lamb.ingredientRef?{...i,operation,quantity}:i);
  const typed=w.preview(undefined,{...w.template,items:withRow('set',{value:2,unit:'kg'})});
  assert.equal(typed.ready,true);assert.equal(typed.changes[0].origin,'manual');assert.equal(typed.changes[0].quote,'');
  const both=w.preview('羊腩参考三公斤',{...w.template,items:withRow('set',{value:2,unit:'kg'})});
  assert.equal(both.ready,false);assert.equal(both.changes.length,2);assert.ok(both.changes.every(c=>c.reasons.includes('duplicate-target')));
  // A row answered by hand settles what the words could not save on their own (a unit to convert, a missing unit);
  // what the words could save is never overwritten (the `both` case above).
  const settled=w.preview('羊腩参考三斤',{...w.template,items:withRow('set',{value:1.5,unit:'kg'})});
  assert.equal(settled.ready,true);assert.deepEqual(settled.changes.map(c=>[c.origin,c.quantity]),[['manual',{value:1.5,unit:'kg'}]]);
  const unitless=w.preview('羊腩 3',{...w.template,items:withRow('set',{value:3,unit:'kg'})});
  assert.equal(unitless.ready,true);assert.equal(unitless.changes.length,1);assert.equal(unitless.changes[0].origin,'manual');
  // A typed row that is itself not valid answers nothing: the spoken request stays and still blocks.
  const notAnAnswer=w.preview('羊腩 3',{...w.template,items:withRow('set',{value:0,unit:'kg'})});
  assert.equal(notAnAnswer.ready,false);assert.equal(notAnAnswer.changes.length,2);
  for(const bad of [{value:3},{value:0,unit:'kg'},{value:-1,unit:'kg'},{unit:'to-taste'},{value:3,unit:'斤'},null]){
    const p=w.preview(undefined,{...w.template,items:withRow('set',bad)});
    assert.equal(p.ready,false,JSON.stringify(bad));assert.ok(p.changes[0].reasons.includes('invalid-quantity'),JSON.stringify(bad));
  }
  const extra=w.preview(undefined,{...w.template,items:withRow('clear',{value:2,unit:'kg'})});
  assert.ok(extra.changes[0].reasons.includes('invalid-quantity'),'clear leaves both cells empty');
});

test('ready means every requested change saves; the binding covers the whole verdict, so a preview with a waiting row cannot be confirmed in part',()=>{
  const w=world(),ready=w.preview('羊腩参考三公斤'),bind=p=>core.referencePreviewBinding(p);
  assert.equal(typeof bind(ready),'string');assert.equal(bind(ready),bind(w.preview('羊腩参考三公斤')));
  assert.notEqual(bind(ready),bind(w.preview('羊腩参考四公斤')));assert.notEqual(bind(ready),bind(w.preview('萝卜参考三公斤')));
  assert.notEqual(bind(ready),bind({...ready,expectedBlobSha:'f'.repeat(40)}));assert.notEqual(bind(ready),bind({...ready,basis:{...ready.basis,sourceRevision:'f'.repeat(40)}}));
  assert.notEqual(bind(ready),bind({...ready,shoppingListVersion:'1'}));
  const blocked=w.preview('羊腩参考三公斤。羊腩 3');
  assert.equal(blocked.ready,false);assert.deepEqual(blocked.changes.map(c=>c.status),['ready','needs-input']);
  assert.notEqual(bind(blocked),bind(ready),'a preview with a waiting row is bound as not ready');
  const waitingRows=blocked.changes.filter(c=>c.status==='ready').map(({ingredientRef,snapshotRefs,operation,quantity})=>({ingredientRef,snapshotRefs,operation,quantity}));
  assert.notEqual(core.referenceConfirmBinding(w.list,waitingRows,BLOB),bind(blocked),'its ready rows alone do not rebuild the digest of that preview');
  assert.equal(bind(blocked),bind(w.preview('羊腩参考三公斤。羊腩 3')),'the same whole verdict gives the same digest');
  const manual=w.preview(undefined,{...w.template,items:w.template.items.map(i=>i.ingredientRef===w.row(LAMB).ingredientRef?{...i,operation:'set',quantity:{value:3,unit:'kg'}}:i)});
  // What is confirmed is the content. How it was entered is the preview's to show and is neither sent nor saved.
  assert.equal(bind(ready),bind(manual));
  // The server rebuilds the same text from the saved list and the rows a confirm submits.
  const rows=ready.changes.map(({ingredientRef,snapshotRefs,operation,quantity})=>({ingredientRef,snapshotRefs,operation,quantity}));
  const lamb=w.row(LAMB);
  assert.deepEqual(rows,[{ingredientRef:lamb.ingredientRef,snapshotRefs:lamb.snapshotRefs,operation:'set',quantity:{value:3,unit:'kg'}}],'the four fields of the main thread’s minimal change');
  assert.equal(core.referenceConfirmBinding(w.list,rows,BLOB),bind(ready));
  assert.notEqual(core.referenceConfirmBinding(w.list,[{...rows[0],quantity:{value:4,unit:'kg'}}],BLOB),bind(ready));
  assert.notEqual(core.referenceConfirmBinding(w.list,rows,'f'.repeat(40)),bind(ready));
});

test('a reference belongs to its full basis: decisions keep it, a basis change does not carry it silently',()=>{
  const w=world(),lamb=w.row(LAMB);
  const saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0001',RECEIPT);
  const stored=saved.items.find(i=>i.ingredientRef===lamb.ingredientRef).reference;
  assert.deepEqual(core.applyShoppingDecision(saved,lamb.ingredientRef,'buy',true).items.find(i=>i.ingredientRef===lamb.ingredientRef).reference,stored);
  const moved=core.reconcileShoppingList(saved,w.inputs,{...w.basis,sourceRevision:'b'.repeat(40)},w.inputs);
  assert.ok(moved.retained.includes(lamb.ingredientRef),'same scope and same demand: the decision itself is retained');
  assert.equal(Object.hasOwn(moved.list.items.find(i=>i.ingredientRef===lamb.ingredientRef),'reference'),false);
  assert.deepEqual(moved.referencesCleared,[{ingredientRef:lamb.ingredientRef,snapshotRefs:lamb.snapshotRefs,quantity:{value:3,unit:'kg'}}]);
  // The same basis recomputed is not a basis change.
  const same=core.reconcileShoppingList(saved,w.inputs,w.basis,w.inputs);
  assert.deepEqual(same.list.items.find(i=>i.ingredientRef===lamb.ingredientRef).reference,stored);assert.deepEqual(same.referencesCleared,[]);
  assert.deepEqual(core.reconcileShoppingList(w.list,w.inputs,{...w.basis,sourceRevision:'c'.repeat(40)},w.inputs).referencesCleared,[]);
});

test('applying refuses rows that moved, merged or split, bad quantities and a second write to one row',()=>{
  const w=world(),lamb=w.row(LAMB),radish=w.row('萝卜'),key='req-000001';
  assert.throws(()=>core.applyReferenceChanges(w.list,[{ingredientRef:'kbri-gone',operation:'set',quantity:{value:1,unit:'kg'}}],key,RECEIPT),{code:'row-missing'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[{...w.request('set',{value:1,unit:'kg'}),snapshotRefs:[...lamb.snapshotRefs,radish.snapshotRefs[0]]}],key,RECEIPT),{code:'row-changed'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[w.request('set',{value:0,unit:'kg'})],key,RECEIPT),{code:'invalid-quantity'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[w.request('set',{value:1,unit:'to-taste'})],key,RECEIPT),{code:'invalid-quantity'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[w.request('set',undefined)],key,RECEIPT),{code:'invalid-quantity'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[{...w.request('clear'),quantity:{value:1,unit:'kg'}}],key,RECEIPT),{code:'invalid-quantity'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[w.request('set',{value:1,unit:'kg'}),w.request('set',{value:2,unit:'kg'})],key,RECEIPT),{code:'duplicate-row'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[],key,RECEIPT),{code:'empty-changes'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[w.request('set',{value:1,unit:'kg'})],'short',RECEIPT),{code:'invalid-request'});
  assert.equal(w.list.items.some(i=>i.reference),false);
  // A version 1 list has no snapshots: its row identity is the ingredient key alone.
  const v1={...w.list,shoppingListVersion:'1',items:w.list.items.map(({snapshotRefs,...rest})=>rest)};
  const kept=core.applyReferenceChanges(v1,[{ingredientRef:lamb.ingredientRef,operation:'set',quantity:{value:1,unit:'kg'}}],key,RECEIPT);
  assert.deepEqual(kept.items.find(i=>i.ingredientRef===lamb.ingredientRef),{ingredientRef:lamb.ingredientRef,decision:'check',reference:{revision:1,requestId:key,quantity:{value:1,unit:'kg'}}});
  assert.throws(()=>core.applyReferenceChanges(v1,[w.request('set',{value:1,unit:'kg'})],key,RECEIPT),{code:'row-changed'});
});

test("Sol's second review, item 3: a name the list does not have ends the row named before it, a negative amount is never positive, and a weekday is judged by the slots the list has",()=>{
  const w=world();
  // The amount is asked of 牛肉, which the list does not have, and of row 99, which is not there: never of the lamb named before.
  const first=w.preview('羊腩，牛肉，参考三公斤'),second=w.preview('羊腩。第99行。参考三公斤');
  for(const preview of [first,second]){
    assert.equal(preview.ready,false);assert.equal(preview.changes.some(change=>change.status==='ready'),false,'nothing of it can be saved');
    assert.equal(preview.changes.some(change=>change.label===LAMB),false,'the lamb is not the row asked');
  }
  assert.deepEqual([first.changes[0].label,first.changes[0].reasons],['牛肉',['unknown-ingredient']]);
  assert.deepEqual([second.changes[0].label,second.changes[0].reasons],['第 99 行',['unknown-ingredient']]);
  // A bare amount still follows the row named before it.
  assert.deepEqual([w.preview('羊腩，参考三公斤').ready,w.preview('羊腩，参考三公斤').changes[0].quantity],[true,{value:3,unit:'kg'}]);
  // "负 3 公斤" is negative with a space in it too: it is not read as three kilograms.
  for(const text of ['羊腩参考 负 3 公斤','羊腩参考 -3 公斤','羊腩参考−3公斤']){
    const preview=w.preview(text);
    assert.equal(preview.ready,false,text);
    assert.equal(preview.changes.some(change=>change.status==='ready'&&change.quantity?.value===3&&change.quantity.unit==='kg'),false,`${text} is not a positive amount`);
  }
  // "萝卜不参考三公斤" refuses a change of the radish; the amount after the refusal is not a request either.
  const radish=w.row('萝卜').ingredientRef,refused=w.preview('萝卜不参考三公斤');
  assert.deepEqual([refused.ready,refused.changes.some(change=>change.status==='ready'),refused.notes.some(note=>note.code==='keep'&&note.ingredientRef===radish)],[false,false,true]);
  const mixed=w.preview('羊腩参考三公斤，萝卜不参考两公斤');
  assert.deepEqual([mixed.ready,mixed.changes.map(change=>change.label)],[true,[LAMB]]);
  // "黑胡椒盐" is one name, and the list has no such row: the row 盐 is not read inside a longer name.
  const pepper=w.preview('黑胡椒盐参考三公斤'),plain=w.preview('盐参考三公斤');
  assert.deepEqual([pepper.ready,pepper.changes[0].label,pepper.changes[0].reasons],[false,'黑胡椒盐',['unknown-ingredient']]);
  assert.deepEqual([plain.ready,plain.changes[0].label,plain.changes[0].quantity],[true,'盐',{value:3,unit:'kg'}]);
  // The dish a row is spoken of is not part of its name: "古法羊腩煲的羊腩" is still the lamb.
  assert.equal(w.preview('古法羊腩煲的羊腩参考三公斤').changes[0].label,LAMB);
});

test("Sol's second review, item 3: a weekday said without a meal is judged by the slots the list has",()=>{
  // Monday lunch of the lamb dish and a Tuesday dinner of another dish: "周一的萝卜" is the Monday lunch the list has,
  // and no Monday dinner is invented to stop it. (Said of a row that stands on both days, it is still held as narrower.)
  const weekday=world({meals:[[R1,'2026-12-14','lunch'],[R2,'2026-12-15','dinner']]});
  const radish=weekday.preview('周一的萝卜参考三公斤');
  assert.deepEqual([radish.ready,radish.changes[0].label,radish.changes[0].status,radish.changes[0].quantity],[true,'萝卜','ready',{value:3,unit:'kg'}]);
  // A meal that was named is still held to the list: there is no Monday dinner.
  assert.deepEqual([weekday.preview('周一晚餐的萝卜参考三公斤').ready,weekday.preview('周一晚餐的萝卜参考三公斤').changes[0].reasons],[false,['scope-mismatch']]);
});

test("Astra's third-review sheet, rows 1–2: a name the list does not have keeps its whole name, and a row is never read inside a longer one",()=>{
  const w=world(),stranger=(w,name)=>({ready:false,changes:[[name,'needs-input',['unknown-ingredient'],{value:3,unit:'kg'},undefined]],notes:[]});
  // "麻" opens 麻烦 and "上" opens 上面, words of a request; here each is the first character of a name the list does not have.
  for(const name of ['麻油','上海青'])assert.deepEqual(see(w)(`${name}参考三公斤`),stranger(w,name),name);
  // The words of a request before such a name go with the request; the name stays whole.
  assert.deepEqual(see(w)('麻烦给麻油参考三公斤'),stranger(w,'麻油'));
  // Before a row the list has, those words still name it.
  for(const text of ['麻烦给萝卜参考三公斤','我要萝卜参考三公斤'])assert.deepEqual(see(w)(text),{ready:true,changes:[['萝卜','ready',[],{value:3,unit:'kg'},undefined]],notes:[]},text);
  // A request word with no name after it names no row, alone or after the words of a request.
  for(const text of ['来三公斤','给我来三公斤','上三公斤','加三公斤'])assert.deepEqual(see(w)(text),{ready:false,changes:[['','needs-input',['missing-target'],{value:3,unit:'kg'},undefined]],notes:[]},text);
  // A list that has both names: the whole name is the row, and the words before it change nothing of that.
  const greens=world({extraDish:['演练青菜',[['上海青','300克'],['麻油','5毫升']]]});
  for(const name of ['上海青','麻油'])for(const text of [`${name}参考三公斤`,`麻烦给${name}参考三公斤`]){
    const preview=greens.preview(text);
    assert.deepEqual([preview.ready,preview.changes.length,preview.changes[0].label,preview.changes[0].ingredientRef===greens.row(name).ingredientRef,preview.changes[0].quantity],[true,1,name,true,{value:3,unit:'kg'}],text);
  }
  // A list that has the row 油 and no 麻油: "麻油" is a longer name, never that row.
  const oil=world({extraDish:['演练青菜',[['上海青','300克'],['油','适量']]]}),sesame=oil.preview('麻油参考三公斤');
  assert.deepEqual([sesame.ready,sesame.changes[0].label,sesame.changes[0].reasons,sesame.changes[0].ingredientRef,sesame.changes.some(change=>change.ingredientRef===oil.row('油').ingredientRef)],[false,'麻油',['unknown-ingredient'],'',false]);
  assert.deepEqual([oil.preview('油参考三公斤').ready,oil.preview('油参考三公斤').changes[0].label,oil.preview('上海青参考三公斤').changes[0].label],[true,'油','上海青']);
});

test("Sol's third review, item 2: a longer name and a dish that has no such row wait for the cook, a clearing said in the negative asks nothing, and .5 is half",()=>{
  const w=world(),look=see(w),radish={ready:true,changes:[['萝卜','ready',[],{value:3,unit:'kg'},undefined]],notes:[]};
  const stranger=name=>({ready:false,changes:[[name,'needs-input',['unknown-ingredient'],{value:3,unit:'kg'},undefined]],notes:[]});
  // "萝卜叶" is one name the list does not have: the radish is not read at the start of it, with the amount or just before it.
  for(const [text,name] of [['萝卜叶参考三公斤','萝卜叶'],['麻烦给萝卜叶参考三公斤','萝卜叶'],['萝卜叶，参考三公斤','萝卜叶'],['萝卜干参考三公斤','萝卜干']])assert.deepEqual(look(text),stranger(name),text);
  // A dish of the list that has no row of that name: the same name in another dish is not taken instead.
  for(const [text,name] of [['土豆咖喱鸡的萝卜参考三公斤','土豆咖喱鸡的萝卜'],['古法羊腩煲的盐参考三公斤','古法羊腩煲的盐']]){
    assert.deepEqual(look(text),stranger(name),text);
    assert.equal(w.preview(text).changes.some(change=>change.ingredientRef||change.candidates),false,`${text} names no row of the list`);
  }
  // The dish still names its own row and settles a name two dishes share; words that only point are not a dish.
  const curryGarlic=w.template.items.find(item=>item.label==='蒜').ingredientRef;
  assert.deepEqual(look('土豆咖喱鸡的洋葱参考三公斤'),{ready:true,changes:[['洋葱','ready',[],{value:3,unit:'kg'},undefined]],notes:[]});
  assert.equal(w.preview('土豆咖喱鸡的蒜参考三公斤').changes[0].ingredientRef,curryGarlic);
  assert.deepEqual([look('刚才的萝卜参考三公斤'),look('那个萝卜参考三公斤'),look('那个土豆咖喱鸡的洋葱参考三公斤').ready],[radish,radish,true]);
  // A saved reference is left alone by a clearing said in the negative, in every way it can be said.
  const lamb=w.row(LAMB).ingredientRef,saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0101',RECEIPT);
  for(const text of ['羊腩先别清除','羊腩别清除本次参考量','羊腩不要清除','羊腩先不用清掉','羊腩先别动']){
    const preview=w.preview(text,w.reopen(saved),saved);
    assert.deepEqual([preview.ready,preview.changes,preview.notes.some(note=>note.code==='keep'&&note.ingredientRef===lamb)],[false,[],true],text);
  }
  // The amount after such a refusal is asked of no row; a clearing not said in the negative still clears.
  assert.deepEqual(w.preview('羊腩先别清除，三公斤',w.reopen(saved),saved).changes.map(change=>[change.label,change.reasons,change.quantity]),[['',['missing-target'],{value:3,unit:'kg'}]]);
  assert.equal(w.preview('羊腩先清除本次参考量',w.reopen(saved),saved).changes[0].operation,'clear');
  // An amount refused in the same breath ("萝卜不要三公斤") is not an amount: it sets nothing.
  assert.deepEqual(look('萝卜不要三公斤'),{ready:false,changes:[],notes:['keep']});
  // ".5" is half a kilogram, read whole as "0.5" and as 零点五 are; a minus in front of it is still not positive.
  for(const text of ['羊腩参考.5公斤','羊腩参考0.5公斤','羊腩参考零点五公斤'])assert.deepEqual(look(text),{ready:true,changes:[[LAMB,'ready',[],{value:0.5,unit:'kg'},undefined]],notes:[]},text);
  assert.equal(look('羊腩参考-.5公斤').changes[0][1],'rejected');
});

test("Sol's fourth review, item 2: a row is judged whole by the name it was found by, an alias included, and a refusal reaches the action it is said of",()=>{
  const w=world(),look=see(w),mushroom=w.row('冬菇（厨师称香菇）').ingredientRef;
  const stranger=name=>({ready:false,changes:[[name,'needs-input',['unknown-ingredient'],{value:3,unit:'kg'},undefined]],notes:[]});
  // The kitchen's word for 冬菇 is 香菇 (the row's note says so), and the row is still taken by it, alone and whole.
  for(const text of ['香菇参考三公斤','麻烦给香菇参考三公斤']){
    const preview=w.preview(text);
    assert.deepEqual([preview.ready,preview.changes.length,preview.changes[0].label,preview.changes[0].ingredientRef===mushroom,preview.changes[0].quantity],[true,1,'冬菇（厨师称香菇）',true,{value:3,unit:'kg'}],text);
  }
  assert.equal(look('冬菇参考三公斤').ready,true);
  // "香菇粉" is a name the list does not have. The row was found by the alias inside it, and it is the alias that has to stand whole.
  for(const text of ['香菇粉参考三公斤','麻烦给香菇粉参考三公斤','香菇粉，参考三公斤']){
    assert.deepEqual(look(text),stranger('香菇粉'),text);
    assert.equal(w.preview(text).changes.some(change=>change.ingredientRef===mushroom||change.candidates),false,`${text} names no row of the list`);
  }
  // A saved reference is left alone by a refusal said with a breath in it, or with what it is said of between the two.
  const lamb=w.row(LAMB).ingredientRef,saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0102',RECEIPT);
  for(const text of ['羊腩不要把本次参考量清除','羊腩先别 清除','羊腩暂时不要清除','羊腩先不用把参考量清掉','羊腩别把它的参考量清掉','羊腩先别 清除 本次参考量','羊腩不要把羊腩的参考量清除','羊腩不要再清掉']){
    const preview=w.preview(text,w.reopen(saved),saved);
    assert.deepEqual([preview.ready,preview.changes,preview.notes.some(note=>note.code==='keep'&&note.ingredientRef===lamb)],[false,[],true],text);
  }
  // A polite word the name's end does not take still reads as the refusal it is: the row is kept, and asked nothing.
  for(const text of ['羊腩别帮我清除','羊腩，别帮我清除'])assert.deepEqual(see(w)(text),{ready:false,changes:[],notes:['keep']},text);
  // A refusal said of an amount reaches the amount: nothing is set.
  for(const text of ['羊腩不要把参考量设为三公斤','羊腩先不用改成五公斤','羊腩先别把它的参考量换成两公斤','羊腩先别 把它 换成两公斤'])assert.deepEqual(look(text),{ready:false,changes:[],notes:['keep']},text);
  // A negation and a change of this row are said in one clause with something else between them: which change the
  // negation is of is not said, so the change waits for the cook. It is never cleared or set on a guess.
  for(const [text,operation,quantity] of [['羊腩不要改清除参考量','clear',undefined],['羊腩不是要清除本次参考量','clear',undefined],['羊腩不是参考三公斤','set',{value:3,unit:'kg'}]]){
    assert.deepEqual(look(text),{ready:false,changes:[[LAMB,'needs-input',['unclear-request'],quantity,undefined]],notes:[]},text);
  }
  // Without the negation the same words change the row, as before.
  for(const text of ['羊腩清除本次参考量','羊腩把它的参考量清掉'])assert.equal(w.preview(text,w.reopen(saved),saved).changes[0].operation,'clear',text);
  assert.equal(w.preview('羊腩参考五公斤',w.reopen(saved),saved).changes[0].operation,'set');
});

test('a retried request replays; the same key with another value or another row is refused',()=>{
  const w=world(),set=w.request('set',{value:3,unit:'kg'}),clear=w.request('clear'),key='req-000001';
  const radish={ingredientRef:w.row('萝卜').ingredientRef,snapshotRefs:w.row('萝卜').snapshotRefs,operation:'set',quantity:{value:1,unit:'kg'}};
  const kind=(list,changes,id=key,extra={})=>core.classifyReferenceRequest(list,changes,id,bound(list,changes,id,extra));
  assert.equal(kind(w.list,[set]),'fresh');
  const saved=core.applyReferenceChanges(w.list,[set],key,bound(w.list,[set],key));
  assert.equal(kind(saved,[set]),'replay');
  assert.equal(kind(saved,[{...set,quantity:{value:4,unit:'kg'}}]),'mismatch');
  assert.equal(kind(saved,[radish]),'mismatch','a key belongs to exactly the rows of its own request');
  assert.equal(kind(saved,[set,radish]),'mismatch');
  assert.equal(kind(saved,[radish],'req-000002'),'fresh');
  const clearing={previewDigest:'2'.repeat(64)},cleared=core.applyReferenceChanges(saved,[clear],'req-000002',bound(saved,[clear],'req-000002',clearing));
  assert.equal(kind(cleared,[clear],'req-000002',clearing),'replay');
  assert.equal(kind(cleared,[set]),'replay','the set keeps its own receipt after the row was cleared under another key');
  assert.equal(kind(cleared,[clear],key),'mismatch','the same key with another operation');
});

test('the request binding is one text for everything a confirm carried: no part of it can change under one digest',()=>{
  const w=world(),row=w.request('set',{value:3,unit:'kg'});
  const request={listId:w.list.id,shoppingListVersion:w.list.shoppingListVersion,basis:w.basis,expectedBlobSha:BLOB,requestId:'req-000001',previewDigest:'1'.repeat(64),changes:[row]};
  const text=core.referenceRequestBinding(request);
  assert.equal(core.referenceRequestBinding(structuredClone(request)),text,'the same request is the same text');
  // The selection is a set in one order and the snapshots of a row are a set: neither order is part of the request.
  assert.equal(core.referenceRequestBinding({...request,basis:{...w.basis,selection:[...structuredClone(w.basis.selection)].reverse()}}),text);
  if(row.snapshotRefs?.length>1)assert.equal(core.referenceRequestBinding({...request,changes:[{...row,snapshotRefs:[...row.snapshotRefs].reverse()}]}),text);
  const other={...w.request('set',{value:1,unit:'kg'}),ingredientRef:'kbri-another-row'};
  for(const [name,part,changes] of [
    ['the list',{listId:'shop-another-list'},[row]],['the list version',{shoppingListVersion:'1'},[row]],
    ['the revision of the basis',{basis:{...w.basis,sourceRevision:'c'.repeat(40)}},[row]],
    ['the slots of the basis',{basis:{...w.basis,selection:[...w.basis.selection,{menuPlanRef:PLAN,date:'2026-12-15',mealType:'lunch'}]}},[row]],
    ['the blob',{expectedBlobSha:'e'.repeat(40)},[row]],['the key',{requestId:'req-000002'},[row]],['the preview digest',{previewDigest:'2'.repeat(64)},[row]],
    ['an amount',{},[{...row,quantity:{value:4,unit:'kg'}}]],['the operation',{},[{...row,operation:'clear',quantity:undefined}]],
    ['a row',{},[row,other]],['the rows alone',{},[other]],
  ]){
    assert.notEqual(core.referenceRequestBinding({...request,...part,changes}),text,`${name} is part of the request`);
  }
  // A receipt can only be matched against the digest of the whole request: a key that has one needs that digest.
  const {requestDigest:_digest,...partial}=RECEIPT;
  const saved=core.applyReferenceChanges(w.list,[row],'req-000001',RECEIPT);
  assert.throws(()=>core.classifyReferenceRequest(saved,[row],'req-000001',partial),{code:'invalid-request'});
  assert.throws(()=>core.applyReferenceChanges(w.list,[row],'req-000002',partial),{code:'invalid-request'});
});

test('a receipt is kept with the list, not on the row: it outlives a later edit of its row, its clearing and a basis change',()=>{
  const w=world(),set=value=>w.request('set',{value,unit:'kg'}),clear=w.request('clear');
  const first=bound(w.list,[set(3.25)],'req-first-0001');
  const kind=(list,changes,key,binding)=>core.classifyReferenceRequest(list,changes,key,binding);
  const saved=core.applyReferenceChanges(w.list,[set(3.25)],'req-first-0001',first);
  assert.deepEqual(saved.referenceReceipts,[{requestId:'req-first-0001',requestDigest:first.requestDigest}],'the receipt and the change land in the same list; the receipt is the key and one digest');
  const second=bound(saved,[set(4.25)],'req-second-002',{previewDigest:'2'.repeat(64),expectedBlobSha:'f'.repeat(40)});
  const edited=core.applyReferenceChanges(saved,[set(4.25)],'req-second-002',second);
  assert.equal(edited.items.find(i=>i.reference).reference.requestId,'req-second-002','the row names the request that wrote it last');
  assert.equal(kind(edited,[set(3.25)],'req-first-0001',first),'replay','the first answer was lost and comes back after the row was edited again');
  assert.equal(kind(edited,[set(3.25)],'req-first-0001',{...first,requestDigest:'3'.repeat(64)}),'mismatch','the same key with another request digest');
  // Sol's second review, item 5: the same key, digest and rows, sent again with only the blob, the basis or the list version changed.
  for(const part of [{expectedBlobSha:'e'.repeat(40)},{basis:{...w.basis,sourceRevision:'d'.repeat(40)}},{shoppingListVersion:'1'}]){
    assert.equal(kind(edited,[set(3.25)],'req-first-0001',bound(w.list,[set(3.25)],'req-first-0001',part)),'mismatch',`the same key under another ${Object.keys(part)[0]}`);
  }
  const third=bound(edited,[clear],'req-third-0003',{previewDigest:'2'.repeat(64),expectedBlobSha:'f'.repeat(40)});
  const cleared=core.applyReferenceChanges(edited,[clear],'req-third-0003',third);
  for(const [changes,key,binding] of [[set(3.25),'req-first-0001',first],[set(4.25),'req-second-002',second]])assert.equal(kind(cleared,[changes],key,binding),'replay');
  const moved=core.reconcileShoppingList(cleared,w.inputs,{...w.basis,sourceRevision:'c'.repeat(40)},w.inputs).list;
  assert.equal(moved.items.some(i=>i.reference),false,'the values do not stand behind a new basis');
  assert.deepEqual(moved.referenceReceipts,cleared.referenceReceipts,'the receipts stay with the list');
  assert.equal(kind(moved,[set(3.25)],'req-first-0001',first),'replay');
  // A row that still names a key the list has no receipt for cannot show what that request saved: refused, never applied twice.
  const {referenceReceipts,...legacy}=edited;
  assert.equal(kind(legacy,[set(4.25)],'req-second-002',second),'mismatch');
  // A confirm always carries the digest and the blob its preview was cut from.
  assert.throws(()=>core.applyReferenceChanges(w.list,[set(3)],'req-0000004'),{code:'invalid-request'});
  // The list keeps a bounded number of receipts, the oldest first, one per key: of 121, the first 21 are gone.
  let list=saved;
  for(let index=0;index<120;index++)list=core.applyReferenceChanges(list,[set(1+index/1000)],`req-many-${String(index).padStart(4,'0')}`,second);
  assert.equal(list.referenceReceipts.length,100);
  assert.deepEqual([list.referenceReceipts[0].requestId,list.referenceReceipts.at(-1).requestId],['req-many-0020','req-many-0119']);
  assert.equal(new Set(list.referenceReceipts.map(receipt=>receipt.requestId)).size,100);
});

test('an amount said with a negation is never a change ready to confirm, with or without a request word: a refusal said of the amount keeps the saved one, and a negation not said of it waits for the cook',()=>{
  const w=world();
  const lamb=w.row(LAMB).ingredientRef,saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0105',RECEIPT);
  const ofSaved=text=>{const preview=w.preview(text,w.reopen(saved),saved);return {ready:preview.ready,changes:preview.changes.map(change=>[change.label,change.operation,change.status,change.reasons,change.quantity]),kept:preview.notes.some(note=>note.code==='keep'&&note.ingredientRef===lamb)};};
  // Without a negation the same words set the row, with a request word and without one.
  for(const text of ['羊腩再来五公斤','羊腩五公斤','羊腩参考五公斤','羊腩改成五公斤'])assert.deepEqual(ofSaved(text),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],kept:false},text);
  // A refusal said of the amount, before it or right after it, is a keep: the saved amount stands and nothing is set,
  // whatever words of the request stand between the refusal and the amount.
  for(const text of ['羊腩不要再来五公斤','羊腩先别再来五公斤','羊腩不要五公斤','羊腩别来五公斤','羊腩先不要再称五公斤','羊腩五公斤不要','羊腩五公斤先别来']){
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],kept:true},text);
  }
  // The same refusal in a clause of its own asks nothing of the row named before it.
  assert.deepEqual(see(w)('羊腩，不要再来五公斤'),{ready:false,changes:[],notes:['keep']});
  // A negation and an amount are said in one clause, and the refusal is not said of the amount: which is meant is not
  // said, so the change waits for the cook. It is the same without a request word as with one.
  for(const [text,label] of [['羊腩不是两公斤',LAMB],['羊腩两公斤不要改',LAMB],['羊腩两公斤先不改',LAMB],['羊腩不是改成两公斤',LAMB],['羊腩不是参考两公斤',LAMB]]){
    assert.deepEqual(ofSaved(text),{ready:false,changes:[[label,'set','needs-input',['unclear-request'],{value:2,unit:'kg'}]],kept:false},text);
  }
});

test('a withdrawal said on its own right after a request takes that request back, across the breath of a transcription comma; a request made earlier is not withdrawn on a guess, and with one the sentence waits for the cook',()=>{
  const w=world();
  const lamb=w.row(LAMB).ingredientRef,radish=w.row('萝卜').ingredientRef;
  const saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0106',RECEIPT);
  const ofSaved=text=>{const p=w.preview(text,w.reopen(saved),saved);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.operation,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,n.ingredientRef===lamb?'lamb':n.ingredientRef===radish?'radish':n.ingredientRef])};};
  // The request, then the withdrawal in a clause of its own, whatever its words: nothing is left to confirm, the row is
  // kept and the saved amount stands. The request may itself be two clauses long, and the breath a full stop.
  for(const text of ['羊腩五公斤，不要','羊腩五公斤，先别','羊腩五公斤，先不动','羊腩五公斤，别动','羊腩五公斤，不用了','羊腩，五公斤，不要','羊腩五公斤。不要']){
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  }
  // A withdrawal that names another row takes nothing back from the request before it: the request stands. Said the way
  // the contract reads a row ("萝卜先不改") that row is kept by name. "别动萝卜" names the row too: what is left of the clause
  // once its name is taken out is a withdrawal on its own, so the row is kept by name as well.
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜先不改'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'a withdrawal that names a row');
  assert.deepEqual(ofSaved('羊腩五公斤，别动萝卜'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'别动萝卜');
  // A request made after the withdrawal is its own.
  assert.deepEqual(ofSaved('羊腩五公斤，不要，萝卜三公斤'),{ready:true,changes:[['萝卜','set','ready',[],{value:3,unit:'kg'}]],notes:[['keep','lamb']]},'the request made after it');
  // With no request right before it there is nothing it can take back: with nothing asked it asks nothing, with a request
  // made earlier it is not said which one is meant, so nothing of the sentence is confirmed on a guess.
  assert.deepEqual(ofSaved('羊腩，不要'),{ready:false,changes:[],notes:[]},'nothing asked');
  assert.deepEqual(ofSaved('不要，萝卜三公斤'),{ready:true,changes:[['萝卜','set','ready',[],{value:3,unit:'kg'}]],notes:[]},'nothing asked before it');
  // A row named between the request and the withdrawal: it is not said whether the row is the one kept or the request the one taken back.
  assert.deepEqual(ofSaved('萝卜三公斤，羊腩，不要'),{ready:false,changes:[['萝卜','set','needs-input',['unclear-request'],{value:3,unit:'kg'}]],notes:[]},'not said which');
  assert.deepEqual(ofSaved('萝卜三公斤，不要'),{ready:false,changes:[],notes:[['keep','radish']]},'the request right before it');
  // Said of the row that was just asked for, wherever its name stands and whatever the words: that request is taken back all the same.
  for(const text of ['羊腩五公斤，羊腩不要','羊腩五公斤，羊腩先别','羊腩五公斤，不要羊腩','羊腩五公斤，不要羊腩了','羊腩五公斤，羊腩不用了','羊腩五公斤，羊腩这个不要','羊腩五公斤，羊腩不要了','羊腩五公斤，先不要羊腩','羊腩五公斤，羊腩先不要','羊腩五公斤，羊腩保持'])
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  // Opened with a word of its own, said again, or said as "不对", "不是" or "保持": the same.
  for(const text of ['羊腩五公斤，还是不要了','羊腩五公斤，还是先别','羊腩五公斤，那就不要了','羊腩五公斤，不要了不要了','羊腩五公斤，不对','羊腩五公斤，不是','羊腩五公斤，保持'])
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  // Said of a row asked for earlier, with another request right before it: that row's request is taken back and the row is named
  // as kept, and the request right before it stands. Said of a row nothing was asked of, it is a keep of that row.
  assert.deepEqual(ofSaved('萝卜三公斤，羊腩五公斤，萝卜不要'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'of a row asked for earlier');
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜不要'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'of a row nothing was asked of');
  // A name the list does not have is not a row said of: the clause is not a withdrawal, and the request before it stands as before.
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜叶不要'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[]},'a longer name is not the row');
  assert.deepEqual(ofSaved('羊腩五公斤，香菇粉不要'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[]},'an alias inside a longer name is not the row');
  // Said of every request made, or of the whole draft ("取消", "重来", "当没说"): nothing is left to confirm, as with "算了".
  // A count at the start only points at what is taken back ("这两个都不要", "三个不要").
  for(const text of ['羊腩五公斤，萝卜三公斤，都不要','羊腩五公斤，萝卜三公斤，都不要了','羊腩五公斤，萝卜三公斤，全不要','羊腩五公斤，萝卜三公斤，全部不要','羊腩五公斤，萝卜三公斤，这两个都不要','羊腩五公斤，萝卜三公斤，都先别','羊腩五公斤，萝卜三公斤，取消','羊腩五公斤，萝卜三公斤，重来','羊腩五公斤，萝卜三公斤，当没说'])
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],notes:[['cancel',undefined]]},text);
  // A count that points without "都" takes back the request right before it, as a bare withdrawal does.
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜三公斤，三个不要'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'a count that points');
  // With a particle, a word of thanks, or said as "不算", "错了", "撤回": the request right before it is taken back.
  for(const text of ['羊腩五公斤，撤回','羊腩五公斤，不算','羊腩五公斤，错了','羊腩五公斤，说错了','羊腩五公斤，刚才的不算','羊腩五公斤，不要啦','羊腩五公斤，谢谢不要'])
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  // Said of two rows at once: both are kept by name and neither request is left.
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜三公斤，羊腩萝卜都不要'),{ready:false,changes:[],notes:[['keep','lamb'],['keep','radish']]},'of two rows');
  // Said of rows joined by a word or a mark ("和", "、", "跟"), and of rows whose names are not of one length or are one
  // character: every row named is kept by name, none of their requests is left, and a request made of another row stands.
  const chicken=w.row('鸡腿肉').ingredientRef,salt=w.row('盐').ingredientRef,mushroom=w.row('冬菇（厨师称香菇）').ingredientRef;
  const byName=id=>id===lamb?'lamb':id===radish?'radish':id===chicken?'chicken':id===salt?'salt':id===mushroom?'mushroom':id;
  const ofRows=text=>{const p=w.preview(text,w.reopen(saved),saved);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.operation,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,byName(n.ingredientRef)]).sort()};};
  for(const text of ['羊腩五公斤，萝卜三公斤，羊腩和萝卜都不要','羊腩五公斤，萝卜三公斤，羊腩、萝卜都不要','羊腩五公斤，萝卜三公斤，羊腩跟萝卜不要','羊腩五公斤，萝卜三公斤，羊腩和萝卜不要'])
    assert.deepEqual(ofRows(text),{ready:false,changes:[],notes:[['keep','lamb'],['keep','radish']]},text);
  assert.deepEqual(ofRows('萝卜三公斤，鸡腿肉两公斤，萝卜和鸡腿肉都不要'),{ready:false,changes:[],notes:[['keep','chicken'],['keep','radish']]},'names not of one length');
  assert.deepEqual(ofRows('萝卜三公斤，盐两公斤，萝卜、盐不要'),{ready:false,changes:[],notes:[['keep','radish'],['keep','salt']]},'a name of one character');
  assert.deepEqual(ofRows('羊腩五公斤，萝卜三公斤，香菇两公斤，羊腩和萝卜都不要'),{ready:true,changes:[['冬菇（厨师称香菇）','set','ready',[],{value:2,unit:'kg'}]],notes:[['keep','lamb'],['keep','radish']]},'a row not named keeps its request');
  assert.deepEqual(ofRows('羊腩五公斤，萝卜三公斤，羊腩和萝卜不要，香菇两公斤'),{ready:true,changes:[['冬菇（厨师称香菇）','set','ready',[],{value:2,unit:'kg'}]],notes:[['keep','lamb'],['keep','radish']]},'a request made after it is its own');
  // A row of the list next to a name the list does not have is not read on a guess: nothing is confirmed until the cook says which rows ("萝卜叶不要" on its own is still no row).
  assert.deepEqual(ofRows('羊腩五公斤，萝卜和香菇粉不要'),{ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]},'a join before a longer name');
  // The rows named in a clause of their own and the withdrawal said in the next one: still a name said between the requests
  // and the withdrawal, as "萝卜三公斤，羊腩，不要" is, and not read as meant for the rows just named.
  assert.deepEqual(ofRows('羊腩五公斤，萝卜三公斤，羊腩和萝卜，不要'),{ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}],['萝卜','set','needs-input',['unclear-request'],{value:3,unit:'kg'}]],notes:[]},'the rows named in a clause of their own');
  // Said again with its amount, in a clause that names no row ("不要五公斤", "别再来五公斤", "五公斤不要"): the one request
  // that asked for that amount is taken back and its row kept by name, whichever row asked for it. Two requests of one
  // amount, or none made of it: it is not said which is meant, and the sentence waits for the cook. With nothing asked it
  // asks nothing, as a refusal of an amount always did.
  for(const text of ['羊腩五公斤，不要五公斤','羊腩五公斤，别再来五公斤','羊腩五公斤，不要再来五公斤','羊腩五公斤，先别五公斤','羊腩五公斤，五公斤不要'])
    assert.deepEqual(ofSaved(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜三公斤，不要五公斤'),{ready:true,changes:[['萝卜','set','ready',[],{value:3,unit:'kg'}]],notes:[['keep','lamb']]},'of the amount, asked for before the request right before it');
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜五公斤，不要五公斤'),{ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}],['萝卜','set','needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]},'two requests of one amount');
  assert.deepEqual(ofSaved('羊腩五公斤，不要三公斤'),{ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]},'no request of that amount');
  assert.deepEqual(ofSaved('不要五公斤'),{ready:false,changes:[],notes:[['keep',undefined]]},'nothing asked before it');
  assert.deepEqual(ofSaved('羊腩五公斤，不要5000克'),{ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]},'the same amount in other words is not the amount said again');
  // Said again with its amount and with a row named: that row's keep, as "萝卜不要三公斤" always was; a request of another
  // row for that amount stands.
  assert.deepEqual(ofSaved('羊腩五公斤，萝卜不要五公斤'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'with the row named');
});

test('a withdrawal is never passed over in silence: an amount said again, said twice or in words of its own, an amount in a clause of its own with the withdrawal behind it, and rows joined by "or", next to a name the list does not have, or joined by a word that does not join',()=>{
  const w=world();
  const lamb=w.row(LAMB).ingredientRef,radish=w.row('萝卜').ingredientRef;
  const saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0108',RECEIPT);
  const of=text=>{const p=w.preview(text,w.reopen(saved),saved);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.operation,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,n.ingredientRef===lamb?'lamb':n.ingredientRef===radish?'radish':n.ingredientRef]).sort()};};
  const nothing={ready:false,changes:[],notes:[['keep','lamb']]};
  const unclear={ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}],['萝卜','set','needs-input',['unclear-request'],{value:3,unit:'kg'}]],notes:[]};
  // Said again with its amount and said twice in one clause, with another refusal on its own behind it, or with the amount
  // first each time: the one request that asked for that amount is taken back, as it is when said once.
  for(const text of ['羊腩五公斤，不要五公斤了不要五公斤','羊腩五公斤，不要五公斤不要五公斤','羊腩五公斤，五公斤不要五公斤不要','羊腩五公斤，不要五公斤了不要了','羊腩五公斤，五公斤不要了五公斤不要','羊腩五公斤，不要五公斤啦不要啦'])
    assert.deepEqual(of(text),nothing,text);
  // In words that are none of the shapes it is read by: the refusal still says again the amount of the request, and that request is taken back; it is never a keep with no row beside a request left ready.
  // In words that keep the refusal from being read as one ("不要大概五公斤"): the clause is a name the list does not have and waits, so the request before it is not confirmed either.
  assert.deepEqual(of('羊腩五公斤，别是五公斤'),nothing,'the amount first, the refusal behind it');
  assert.equal(of('羊腩五公斤，不要大概五公斤').ready,false,'in words that are none of the shapes it is read by');
  // Two amounts taken back in one clause: not read on a guess, and nothing of the sentence confirmed.
  assert.deepEqual(of('羊腩五公斤，萝卜三公斤，不要五公斤不要三公斤'),unclear,'two amounts in one clause');
  // The amount said again in a clause of its own, the withdrawal on its own right after it: read as one, and the request the bare amount repeated is not left beside the keep.
  assert.deepEqual(of('羊腩五公斤，五公斤，不要'),nothing,'the amount in a clause of its own');
  // Two rows joined by "or": both are kept by name, as with "和".
  for(const text of ['羊腩五公斤，萝卜三公斤，羊腩或萝卜不要','羊腩五公斤，萝卜三公斤，萝卜或羊腩都不要'])
    assert.deepEqual(of(text),{ready:false,changes:[],notes:[['keep','lamb'],['keep','radish']]},text);
  // A row of the list named next to a name the list does not have, or rows joined by a word that does not join: it is not said which rows are meant, and nothing of the sentence is confirmed on a guess.
  for(const text of ['羊腩五公斤，萝卜三公斤，萝卜和香菇粉不要','羊腩五公斤，萝卜三公斤，羊腩加萝卜不要'])
    assert.deepEqual(of(text),unclear,text);
  assert.deepEqual(of('羊腩五公斤，萝卜和香菇粉不要'),{ready:false,changes:[[LAMB,'set','needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]},'a row next to a name the list does not have');
  // A name the list does not have, on its own, is still no row: the requests before it stand.
  for(const text of ['羊腩五公斤，萝卜叶不要','羊腩五公斤，香菇粉不要'])
    assert.deepEqual(of(text),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[]},text);
  assert.deepEqual(of('羊腩五公斤，萝卜三公斤，萝卜叶不要'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}],['萝卜','set','ready',[],{value:3,unit:'kg'}]],notes:[]},'a longer name beside a request for the row its name starts with');
  // A request made in the same sentence for a row kept a moment before is the cook's last word on that row: its keep is not left beside it.
  assert.deepEqual(of('羊腩和萝卜不要，羊腩五公斤'),{ready:true,changes:[[LAMB,'set','ready',[],{value:5,unit:'kg'}]],notes:[['keep','radish']]},'a request behind the withdrawal');
});

test("Sol's eighth review: a withdrawal is said of the row it names, read as a request reads it, by its dish, its row number or the row picked; a name two rows share is the one of them this draft asked for, with both asked for the sentence waits for the cook, and the order of the rows changes none of it",()=>{
  const w=world();
  const garlic=dish=>w.template.items.find(item=>item.dish===dish&&item.label.startsWith('蒜')).ingredientRef;
  const lambGarlic=garlic('古法羊腩煲'),curryGarlic=garlic('土豆咖喱鸡'),lamb=w.row(LAMB).ingredientRef;
  const who=ref=>({[lambGarlic]:'lamb garlic',[curryGarlic]:'curry garlic',[lamb]:'lamb'})[ref]??ref;
  /** The sheet with the two garlic rows exchanged and every row numbered again where it stands: the same list in another order. */
  const swapped=template=>{
    const items=[...template.items],a=items.findIndex(item=>item.ingredientRef===lambGarlic),b=items.findIndex(item=>item.ingredientRef===curryGarlic);
    [items[a],items[b]]=[items[b],items[a]];
    return {...template,items:items.map((item,at)=>({...item,row:at+1}))};
  };
  for(const [order,template] of [['as listed',w.template],['garlic rows exchanged',swapped(w.template)]]){
    const read=(text,picks)=>{const p=w.preview(text,template,w.list,picks);return {ready:p.ready,changes:p.changes.map(c=>[who(c.ingredientRef)||c.label,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,who(n.ingredientRef)])};};
    const curry=template.items.find(item=>item.ingredientRef===curryGarlic).row;
    const curryTakenBack={ready:false,changes:[],notes:[['keep','curry garlic']]};
    // The draft asked for one garlic, the curry's: the bare name takes back that one, and the other dish's garlic is not named as kept.
    assert.deepEqual(read('土豆咖喱鸡的蒜参考三公斤，蒜不要'),curryTakenBack,order);
    // Said with the row picked for the name, or by the row's number on either side of the withdrawal: that row's request is taken back.
    assert.deepEqual(read('土豆咖喱鸡的蒜参考三公斤，蒜不要',{蒜:curry}),curryTakenBack,`${order}: picked`);
    for(const text of [`第${curry}行参考五公斤，不要第${curry}行`,`第${curry}行参考五公斤，第${curry}行不要`])assert.deepEqual(read(text),curryTakenBack,`${order}: ${text}`);
    // Two rows said by their numbers in one withdrawal: both are taken back, and a request of a third row stands.
    const lambRow=template.items.find(item=>item.ingredientRef===lambGarlic).row;
    assert.deepEqual(read(`第${lambRow}行参考两公斤，第${curry}行参考三公斤，羊腩一公斤，第${lambRow}行和第${curry}行都不要`),
      {ready:true,changes:[['lamb','ready',[],{value:1,unit:'kg'}]],notes:[['keep','lamb garlic'],['keep','curry garlic']]},`${order}: two row numbers`);
    // Said with its dish, after the withdrawal or before it: only that dish's garlic is taken back, and the other dish's request stands ready.
    for(const text of ['古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，土豆咖喱鸡的蒜不要','古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，不要土豆咖喱鸡的蒜'])
      assert.deepEqual(read(text),{ready:true,changes:[['lamb garlic','ready',[],{value:2,unit:'kg'}]],notes:[['keep','curry garlic']]},`${order}: ${text}`);
    // A dish whose name holds another row's name (羊腩 in 古法羊腩煲) is still the dish: its garlic is taken back, and the lamb row is not named.
    assert.deepEqual(read('古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，古法羊腩煲的蒜不要'),{ready:true,changes:[['curry garlic','ready',[],{value:3,unit:'kg'}]],notes:[['keep','lamb garlic']]},`${order}: the lamb dish`);
    // Both garlics asked for and the bare name taken back: it is not said which, so neither is left ready and nothing of the draft can be confirmed.
    const both='古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，蒜不要';
    assert.deepEqual(read(both),{ready:false,changes:[['lamb garlic','needs-input',['unclear-request'],{value:2,unit:'kg'}],['curry garlic','needs-input',['unclear-request'],{value:3,unit:'kg'}]],notes:[]},`${order}: both asked for`);
    assert.deepEqual(read(both,{蒜:curry}),{ready:true,changes:[['lamb garlic','ready',[],{value:2,unit:'kg'}]],notes:[['keep','curry garlic']]},`${order}: both asked for, one picked`);
    // A refusal said of the bare name is settled the same way.
    for(const text of ['土豆咖喱鸡的蒜参考三公斤，蒜不要参考了','土豆咖喱鸡的蒜参考三公斤，蒜先别清除','土豆咖喱鸡的蒜参考三公斤，蒜不要三公斤','土豆咖喱鸡的蒜参考三公斤，蒜先不改'])
      assert.deepEqual(read(text),curryTakenBack,`${order}: ${text}`);
    // A request that said the bare name and still waits for its row is taken back by the same name; with no garlic asked for, no row is guessed as kept.
    assert.deepEqual(read('蒜参考三公斤，蒜不要'),{ready:false,changes:[],notes:[['keep',undefined]]},`${order}: a request still waiting for its row`);
    assert.deepEqual(read('羊腩五公斤，蒜不要'),{ready:true,changes:[['lamb','ready',[],{value:5,unit:'kg'}]],notes:[['keep',undefined]]},`${order}: no garlic asked for`);
  }
  // Against saved amounts: what the withdrawal leaves is the only row a confirm writes, and the other garlic keeps the amount it had.
  const seed=w.preview('古法羊腩煲的蒜参考四公斤，土豆咖喱鸡的蒜参考一公斤');
  assert.equal(seed.ready,true);
  const saved=core.applyReferenceChanges(w.list,seed.changes,'req-0110',RECEIPT);
  const left=w.preview('古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，土豆咖喱鸡的蒜不要',w.reopen(saved),saved);
  assert.deepEqual([left.ready,left.changes.map(c=>[who(c.ingredientRef),c.quantity,c.before?.quantity])],[true,[['lamb garlic',{value:2,unit:'kg'},{value:4,unit:'kg'}]]]);
  const after=core.applyReferenceChanges(saved,left.changes,'req-0111',RECEIPT);
  const amountOf=ref=>after.items.find(item=>item.ingredientRef===ref).reference?.quantity;
  assert.deepEqual([amountOf(lambGarlic),amountOf(curryGarlic)],[{value:2,unit:'kg'},{value:1,unit:'kg'}]);
  // Both asked for again over saved amounts: nothing is ready, so there is nothing a confirm could take.
  const waiting=w.preview('古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，蒜不要',w.reopen(saved),saved);
  assert.deepEqual([waiting.ready,waiting.changes.filter(change=>change.status==='ready')],[false,[]]);
});

test('a withdrawal said with its day, its meal or "this list", or ending in 了, is read all the same: the row it names is taken back and the saved amount stands',()=>{
  const w=world();
  const lamb=w.row(LAMB).ingredientRef,radish=w.row('萝卜').ingredientRef;
  const saved=core.applyReferenceChanges(w.list,w.preview('羊腩参考三公斤').changes,'req-0112',RECEIPT);
  const of=text=>{const p=w.preview(text,w.reopen(saved),saved);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,n.ingredientRef===lamb?'lamb':n.ingredientRef===radish?'radish':n.ingredientRef])};};
  // The row said with its own dish, whose name holds the row's name (古法羊腩煲的羊腩, as the drill sentence says it), is that row. The day and
  // the meal only say when the row is used; a reference is one for the whole row, so they take nothing from the withdrawal.
  for(const text of ['羊腩五公斤，古法羊腩煲的羊腩不要','羊腩五公斤，午餐羊腩不要','羊腩五公斤，十二月十四日午餐的羊腩不要','羊腩五公斤，午餐的羊腩先不改','羊腩五公斤，这批羊腩不要','羊腩五公斤，午餐不要','羊腩五公斤，羊腩不要参考了','羊腩五公斤，羊腩先别清除了'])
    assert.deepEqual(of(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  assert.deepEqual(of('羊腩五公斤，萝卜三公斤，午餐羊腩和萝卜都不要'),{ready:false,changes:[],notes:[['keep','lamb'],['keep','radish']]},'two rows, with the meal');
  // A name the list does not have is still no row with the meal said: the request before it stands, as without the meal.
  assert.deepEqual(of('羊腩五公斤，午餐萝卜叶不要'),{ready:true,changes:[[LAMB,'ready',[],{value:5,unit:'kg'}]],notes:[]},'a longer name');
  // Said on its own with a meal that is only part of the list, or one the list does not have, it may be said of a request
  // other than the one right before it: nothing is taken back on a guess, and nothing of the draft is confirmed. A row
  // named with the meal is still that row.
  const two=world({meals:[[R1,'2026-12-14','lunch'],[R1,'2026-12-14','dinner'],[R2,'2026-12-14','lunch']]});
  const read=text=>{const p=two.preview(text);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.status,c.reasons]),notes:p.notes.map(n=>n.code)};};
  assert.deepEqual(read('鸡腿肉三公斤，萝卜两公斤，午餐不要'),{ready:false,changes:[['鸡腿肉','needs-input',['unclear-request']],['萝卜','needs-input',['unclear-request']]],notes:[]},'lunch, of a list of lunch and dinner');
  assert.deepEqual(read('鸡腿肉三公斤，萝卜两公斤，晚餐萝卜不要'),{ready:true,changes:[['鸡腿肉','ready',[]]],notes:['keep']},'a row named with the meal');
  assert.deepEqual(of('羊腩五公斤，晚餐不要'),{ready:false,changes:[[LAMB,'needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]},'a meal the list does not have');
});

test("Astra's ninth review: a row named in a withdrawal is found as a request finds it, whatever breath the transcription put around 的 and on whichever side of the name the withdrawal is said, with a particle after any word of withdrawal; a row named whole beside words that are not read waits, and a longer name is still no row",()=>{
  const w=world();
  const garlic=dish=>w.template.items.find(item=>item.dish===dish&&item.label.startsWith('蒜')).ingredientRef;
  const lambGarlic=garlic('古法羊腩煲'),curryGarlic=garlic('土豆咖喱鸡'),lamb=w.row(LAMB).ingredientRef,radish=w.row('萝卜').ingredientRef;
  const who=ref=>({[lambGarlic]:'lamb garlic',[curryGarlic]:'curry garlic',[lamb]:'lamb',[radish]:'radish'})[ref]??ref;
  /** The sheet with the two garlic rows exchanged and every row numbered again where it stands: the same list in another order. */
  const swapped=template=>{
    const items=[...template.items],a=items.findIndex(item=>item.ingredientRef===lambGarlic),b=items.findIndex(item=>item.ingredientRef===curryGarlic);
    [items[a],items[b]]=[items[b],items[a]];
    return {...template,items:items.map((item,at)=>({...item,row:at+1}))};
  };
  const both='古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，';
  const onlyLamb={ready:true,changes:[['lamb garlic','ready',[],{value:2,unit:'kg'}]],notes:[['keep','curry garlic']]};
  for(const [order,template] of [['as listed',w.template],['garlic rows exchanged',swapped(w.template)]]){
    const read=text=>{const p=w.preview(text,template,w.list);return {ready:p.ready,changes:p.changes.map(c=>[who(c.ingredientRef)||c.label,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,who(n.ingredientRef)])};};
    // Astra's sentences, a breath on either side of 的 or the withdrawal said before the name, and the same with a particle after it.
    for(const last of ['土豆咖喱鸡的 蒜不要','土豆咖喱鸡 的蒜不要','土豆咖喱鸡 的 蒜不要','撤回土豆咖喱鸡的蒜','撤回 土豆咖喱鸡 的 蒜','取消土豆咖喱鸡的蒜','土豆咖喱鸡的蒜撤回吧','把土豆咖喱鸡的蒜撤回了'])
      assert.deepEqual(read(both+last),onlyLamb,`${order}: ${last}`);
    // The requests said with the same breaths name the same rows.
    assert.deepEqual(read('古法羊腩煲 的 蒜参考两公斤，土豆咖喱鸡 的 蒜参考三公斤，撤回 土豆咖喱鸡 的 蒜'),onlyLamb,`${order}: breaths in the requests too`);
    // Only the curry's garlic asked for and taken back: nothing is left to confirm.
    assert.deepEqual(read('土豆咖喱鸡的蒜参考三公斤，土豆咖喱鸡 的 蒜不要'),{ready:false,changes:[],notes:[['keep','curry garlic']]},`${order}: only the curry's garlic`);
    // A row named whole in a withdrawal beside words that are not read: what is taken back is not said, and nothing of the draft is confirmed.
    assert.deepEqual(read(both+'土豆咖喱鸡的蒜我想想还是不要了'),{ready:false,changes:[['lamb garlic','needs-input',['unclear-request'],{value:2,unit:'kg'}],['curry garlic','needs-input',['unclear-request'],{value:3,unit:'kg'}]],notes:[]},`${order}: words not read`);
    // A longer name is still no row, a breath inside it too ("萝卜 叶", as a request reads it): the requests before it stand.
    for(const last of ['萝卜叶不要','萝卜 叶不要'])
      assert.deepEqual(read(`羊腩五公斤，萝卜三公斤，${last}`),{ready:true,changes:[['lamb','ready',[],{value:5,unit:'kg'}],['radish','ready',[],{value:3,unit:'kg'}]],notes:[]},`${order}: ${last}`);
  }
  // Said on its own or before the name with a particle after a word of withdrawal that is not a refusal: read as a withdrawal.
  const read=text=>{const p=w.preview(text);return {ready:p.ready,changes:p.changes.map(c=>[who(c.ingredientRef)||c.label,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,who(n.ingredientRef)])};};
  for(const text of ['羊腩五公斤，撤回吧','羊腩五公斤，撤回羊腩','羊腩五公斤，保持吧','羊腩五公斤，羊腩我想想还是不要了'])
    assert.deepEqual(read(text),text.endsWith('还是不要了')?{ready:false,changes:[['lamb','needs-input',['unclear-request'],{value:5,unit:'kg'}]],notes:[]}:{ready:false,changes:[],notes:[['keep','lamb']]},text);
  assert.deepEqual(read('羊腩五公斤，萝卜三公斤，取消吧'),{ready:false,changes:[],notes:[['cancel',undefined]]},'取消吧');
  // A word that points at what is taken back may follow the word of withdrawal as it may stand before it.
  for(const text of ['羊腩五公斤，撤回刚才说的','羊腩五公斤，不要刚才说的'])assert.deepEqual(read(text),{ready:false,changes:[],notes:[['keep','lamb']]},text);
  assert.deepEqual(read('羊腩五公斤，萝卜三公斤，不要这些'),{ready:false,changes:[],notes:[['cancel',undefined]]},'不要这些');
});

test("Astra's tenth review: a withdrawal of the whole draft reads the same whatever breath the transcription put inside its words; nothing of the draft is left to confirm, and \"撤回刚才说的\" still takes back the last request only",()=>{
  const w=world();
  const garlic=dish=>w.template.items.find(item=>item.dish===dish&&item.label.startsWith('蒜')).ingredientRef;
  const lambGarlic=garlic('古法羊腩煲'),curryGarlic=garlic('土豆咖喱鸡');
  const who=ref=>({[lambGarlic]:'lamb garlic',[curryGarlic]:'curry garlic'})[ref]??ref;
  /** The sheet with the two garlic rows exchanged and every row numbered again where it stands: the same list in another order. */
  const swapped=template=>{
    const items=[...template.items],a=items.findIndex(item=>item.ingredientRef===lambGarlic),b=items.findIndex(item=>item.ingredientRef===curryGarlic);
    [items[a],items[b]]=[items[b],items[a]];
    return {...template,items:items.map((item,at)=>({...item,row:at+1}))};
  };
  // The curry's garlic saved at 1 kg, and nothing saved: both are read.
  const seed=w.preview('土豆咖喱鸡的蒜参考一公斤');
  const saved=core.applyReferenceChanges(w.list,seed.changes,'req-0113',RECEIPT);
  /** What a preview says, without the words it quotes: a breath in the quote is the only difference allowed. */
  const read=(text,template,stored)=>{const p=w.preview(text,template,stored);return {ready:p.ready,changes:p.changes.map(c=>[who(c.ingredientRef)||c.label,c.operation,c.status,c.reasons,c.quantity]),notes:p.notes.map(n=>[n.code,who(n.ingredientRef)])};};
  /** The words with a breath between two of their characters, at every place one can stand. */
  const breaths=text=>[...text].slice(1).map((_,at)=>`${[...text].slice(0,at+1).join('')} ${[...text].slice(at+1).join('')}`);
  // Astra's scope: the fifteen ways of taking back the whole draft that the closed list has.
  const whole=['重新说','重新来','重来','取消','当没说','撤回这些','不要这些','算了','不要改','不用改','这两个不要','都不要了','刚才那个不要','撤回刚才那个','不要刚才那个'];
  assert.equal(whole.reduce((sum,text)=>sum+breaths(text).length,0),41);
  const asked=['土豆咖喱鸡的蒜参考三公斤，古法羊腩煲的蒜参考两公斤，','古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，'];
  let checked=0;
  for(const [kept,stored,base] of [['nothing saved',w.list,w.template],['curry 1 kg saved',saved,w.reopen(saved)]]){
    for(const [order,template] of [['as listed',base],['garlic rows exchanged',swapped(base)]]){
      for(const request of asked){
        for(const phrase of whole){
          const plain=read(request+phrase,template,stored);
          assert.deepEqual([plain.ready,plain.changes.filter(change=>change[2]==='ready')],[false,[]],`${kept}, ${order}: ${request}${phrase}`);
          for(const spoken of [phrase,...breaths(phrase)]){
            assert.deepEqual(read(request+spoken,template,stored),plain,`${kept}, ${order}: ${request}${spoken}`);
            checked++;
          }
        }
        // "撤回刚才说的" takes back the request right before it, with a breath anywhere in it too; the other request stands ready.
        const last=read(`${request}撤回刚才说的`,template,stored);
        assert.equal(last.changes.filter(change=>change[2]==='ready').length,1,`${kept}, ${order}: ${request}撤回刚才说的`);
        for(const spoken of breaths('撤回刚才说的'))assert.deepEqual(read(request+spoken,template,stored),last,`${kept}, ${order}: ${request}${spoken}`);
      }
    }
  }
  assert.equal(checked,448);
  // The day and the meal of a withdrawal said on its own are read without the breath too: "午 餐不要" on a list of lunch and
  // dinner waits as "午餐不要" does, and "明 天不要" as "明天不要"; neither takes back the request right before it on a guess.
  const two=world({meals:[[R1,'2026-12-14','lunch'],[R1,'2026-12-14','dinner'],[R2,'2026-12-14','lunch']]});
  const plainly=text=>{const p=two.preview(text);return {ready:p.ready,changes:p.changes.map(c=>[c.label,c.status,c.reasons]),notes:p.notes.map(n=>n.code)};};
  for(const [spoken,said] of [['午 餐不要','午餐不要'],['明 天不要','明天不要']]){
    const reading=plainly(`鸡腿肉三公斤，萝卜两公斤，${said}`);
    assert.deepEqual(reading,{ready:false,changes:[['鸡腿肉','needs-input',['unclear-request']],['萝卜','needs-input',['unclear-request']]],notes:[]},said);
    assert.deepEqual(plainly(`鸡腿肉三公斤，萝卜两公斤，${spoken}`),reading,spoken);
  }
});
