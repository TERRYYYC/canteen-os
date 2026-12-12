import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  assert.equal(JSON.parse(readFileSync(join(dir,'published','build.json'))).commit, first);
  await repo.dispatchWorkflow('', 'main', {request_id:'test-publication'});
  assert.equal(JSON.parse(readFileSync(join(dir,'published','build.json'))).commit, saved);
  assert.equal((await open().listRuns())[0].conclusion, 'success');
});
