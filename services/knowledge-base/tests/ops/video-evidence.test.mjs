import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const suite of ['video-evidence-tests.py', 'folder-recipes-tests.py']) test(suite, () => {
  const result = spawnSync('python3', [fileURLToPath(new URL(suite, import.meta.url))], {
    encoding: 'utf8', timeout: 120000,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
