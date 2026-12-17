import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';

const here=dirname(fileURLToPath(import.meta.url)),web=join(here,'..');
const require=createRequire(import.meta.url);
// The page is bundled the way the production build bundles it: Rollup decides what a module's import leaves behind.
const vite=await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')),'dist/node/index.js')).href);
const dir=mkdtempSync(join(tmpdir(),'purchase-reference-bundle-'));
after(()=>rmSync(dir,{recursive:true,force:true}));
// The page's own modules, with nothing of them used: what is left in the bundle is what their import leaves behind.
writeFileSync(join(dir,'entry.js'),[
 `export * from ${JSON.stringify(join(web,'src/pages/purchase'))};`,
 `export * from ${JSON.stringify(join(web,'src/api/team-meals'))};`,
 `export {renderCandidates,shoppingText} from ${JSON.stringify(join(web,'src/pages/purchase-list'))};`,
 `export {createShoppingList,projectTeamMeals,estimateShoppingList} from ${JSON.stringify(join(web,'node_modules/@canteenos/core'))};`,
].join('\n'));

test('the page bundles none of the spoken parser: nothing its modules leave behind on import is the parser',async()=>{
 // The page asks the service to judge the cook's words and parses nothing itself. It imports the parser's module for its
 // other exports, so whatever that module runs when it is imported is bundled with every page. The fourth review's
 // rework left one such statement there, and the first screen's entry carried 432 bytes of the parser's patterns. It was
 // found when the size was measured again, by no test: this is that test.
 const out=await vite.build({configFile:false,root:web,logLevel:'silent',build:{write:false,minify:'esbuild',rollupOptions:{input:join(dir,'entry.js'),output:{format:'es'}}}});
 const files=(Array.isArray(out)?out.flatMap(o=>o.output):out.output).filter(f=>f.type==='chunk');
 const code=files.map(f=>f.code).join('\n');
 // Words of the parser's patterns, spelled the way only a pattern source spells them.
 const words=['不用|不要|不必','先|暂时|暂且','参考|设为|设置|设成','另外|然后|接着|最后','每份|每一份|每人|每个|净料|出成'];
 const found=words.filter(word=>code.includes(word));
 assert.deepEqual(found,[],`the page's bundle carries the parser's words: ${found.join(' ')}\n${code.slice(0,700)}`);
});
