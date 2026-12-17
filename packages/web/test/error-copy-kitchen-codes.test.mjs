// 10 combined trial (Astra, thread_mxrzrludvw4ebupe#0001797541760671-000129-0d320381): 05's two 409s and 08's two 422s
// are in the shared contract table in three languages, so the plan page and every other reader show the page language,
// not the service's Chinese sentence. Bundles the real src/admin/kit.ts, as error-copy-trilingual does.
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test, after} from 'node:test';
const here = dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
const esbuild = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'error-kitchen-'));after(() => rm(dir, {recursive:true,force:true}));
const bundle = await esbuild.build({stdin:{contents:`export {contractErrorText,apiMessage} from './src/admin/kit';export {ApiError} from './src/api/types';`,resolveDir:join(here,'..'),loader:'ts'},bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent',loader:{'.css':'empty'}});
await writeFile(join(dir,'kit.mjs'), bundle.outputFiles[0].text);
const mod = await import(pathToFileURL(join(dir,'kit.mjs')));
const SAID = {CANDIDATE_SUPERSEDED:'这条做法已有新版本，请重新选择后再保存。', CANDIDATE_DIGEST_MISMATCH:'所选版本与候选不符，请重新选择后再保存。',
  recipe_archived:'这道菜所属的菜谱已归档，不能新排进计划，计划没有保存', recipe_archive_unreadable:'现在读不到这道菜所属菜谱是否已归档，计划没有保存'};

test('05\'s two 409s and 08\'s two 422s read in the page language through the shared table', () => {
  for (const [code, message] of Object.entries(SAID)) {
    const texts = ['zh','en','uk'].map(lang => mod.contractErrorText(code, lang));
    assert.ok(texts.every(Boolean), `${code} has all three languages`);
    assert.equal(new Set(texts).size, 3, `${code}: three different texts`);
    assert.ok(!/[一-鿿]/.test(texts[1]) && !/[一-鿿]/.test(texts[2]), `${code}: English and Ukrainian carry no Chinese`);
    const status = code.startsWith('CANDIDATE_') ? 409 : 422;
    for (const lang of ['en','uk']) assert.equal(mod.apiMessage(new mod.ApiError(status, code, message), lang), texts[lang === 'en' ? 1 : 2], `${code} via apiMessage in ${lang}`);
  }
});
