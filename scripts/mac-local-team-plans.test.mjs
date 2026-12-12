import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { teamPlans } from './mac-local/team-plans.mjs';

test('member picker includes every saved team plan at one revision, including edits to already published weeks', async t => {
  const current = mkdtempSync(join(tmpdir(), 'team-plans-'));
  t.after(() => rmSync(current, {recursive:true,force:true}));
  const revision = 'b'.repeat(40), published = 'a'.repeat(40);
  writeFileSync(join(current, 'build.json'),JSON.stringify({commit:published,plans:['week-0','week-1']}));
  const rows = Array.from({length:34},(_,i)=>({path:'data/menu-plans/week-'+i+'.json',type:'blob',sha:String(i)}));
  let reads=0;
  const index = await teamPlans({
    current, getHeadSha(){reads++;return revision;},
    getTree(ref) {
      if(ref===published)return [rows[0],{...rows[1],sha:'old'}];
      assert.equal(ref,revision);
      return [...rows,{path:'data/dishes/private.json',type:'blob',sha:'private'}];
    },
    getBlobText(sha){
      return JSON.stringify({schemaVersion:'3',name:{zh:'菜单'+sha,extra:'private'},meals:[{date:'2026-12-15',dishRef:'private'}]});
    },
  });
  assert.equal(reads,1);
  assert.equal(index.revision,revision);
  assert.equal(index.plans.length,34);
  assert.deepEqual(index.plans.filter(p=>!p.pending).map(p=>p.id),['week-0']);
  assert.deepEqual(index.plans.find(p=>p.id==='week-1'),{id:'week-1',name:{zh:'菜单1'},start:'2026-12-15',end:'2026-12-15',pending:true});
  assert.ok(!JSON.stringify(index).includes('private'));
});
