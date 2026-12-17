import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

// The menu page's look-back entry into the cooking log (ADR-0013 §5). It is built only for a
// kitchen session and always names the plan and the exact menu revision being viewed.
const vr = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vr.resolve('esbuild')));
const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(join(tmpdir(), 'cooking-log-entry-'));
after(() => rm(temp, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: { contents: `export {render as menu} from './src/pages/menu';
    export {projectTeamMeals} from '@canteenos/core';
    export {ensureKitchenAccess} from './src/admin/local-access';
    export {clearToken} from './src/admin/token';`, resolveDir: web },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_LOCAL_MODE: '1', VITE_WORKER_URL: 'https://fixture.invalid' }) },
});
await writeFile(join(temp, 'menu.mjs'), bundle.outputFiles[0].text);
// 托管模式的构建（没有 VITE_LOCAL_MODE）：托管部署没有私有存储，Worker 对谁都关闭实做记录。
const hostedBundle = await esbuild.build({
  stdin: { contents: `export {render as menu} from './src/pages/menu';
    export {projectTeamMeals} from '@canteenos/core';
    export {ensureKitchenAccess, canRecordCooking, kitchenAccess} from './src/admin/local-access';
    export {clearToken} from './src/admin/token';
    export {render as cookingLog} from './src/pages/admin/cooking-log';`, resolveDir: web },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_WORKER_URL: 'https://fixture.invalid' }) },
});
await writeFile(join(temp, 'hosted.mjs'), hostedBundle.outputFiles[0].text);
const pages = await import(pathToFileURL(join(temp, 'menu.mjs')));
const hosted = await import(pathToFileURL(join(temp, 'hosted.mjs')));

const session = new Map();
globalThis.sessionStorage = { getItem: k => session.get(k) ?? null, removeItem: k => session.delete(k), setItem: (k, v) => session.set(k, String(v)) };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.document = { body: new Element('body'), activeElement: null, createElement: t => new Element(t), createTextNode: t => new Element('', t) };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.location = { hash: '#/menu' };
const revision = 'a'.repeat(40), publishedRevision = '9'.repeat(40), planId = 'week-new';
const meals = [{ date: '2026-12-14', mealType: 'lunch', dishRef: 'cabbage' }];
// 页面只接深冻结的投影，与真实发布读取器给出的相同。
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const published = () => freeze(structuredClone(pages.projectTeamMeals({ menuPlans: { [planId]: plan }, dishes: catalog.dishes, ingredients: catalog.ingredients, techniques: [] },
  { sourceRevision: publishedRevision, selection: meals.map(({ date, mealType }) => ({ date, mealType, menuPlanRef: planId })) })));
const plan = { schemaVersion: '3', name: { zh: '团队菜单' }, meals };
const catalog = {
  commit: revision, techniques: [], suppliers: [], translations: { machine: 0, human: 0, stale: 0 },
  dishes: { cabbage: { schemaVersion: '3', name: { zh: '酸辣白菜' }, components: [{ ingredientRef: 'leaf' }], image: { src: '../images/leaf.png' } } },
  ingredients: { leaf: { schemaVersion: '3', name: { zh: '白菜叶' } } },
};
let serve;
globalThis.fetch = (...args) => serve(...args);
const href = (page, rest) => '#/' + page + (rest ? '/' + rest : '');
const turn = () => new Promise(resolve => setImmediate(resolve));
async function open(options = {}) {
  pages.clearToken();
  const calls = [];
  serve = async (raw) => {
    const url = new URL(raw);
    // 与真实本机服务一致：采购账户也共享厨房（能排菜），只是没有「能记实做」这个标志。
    if (url.pathname === '/local/capabilities') return Response.json({ canManageKitchen: true, ...(options.role === 'legacy' ? {} : { canRecordCooking: options.role !== 'buyer' }) });
    calls.push(url.pathname);
    if (url.pathname === '/source/plan/' + planId) return Response.json({ commit: revision, blobSha: 'b'.repeat(40), content: plan });
    if (url.pathname === '/catalog') return Response.json(options.catalog ?? catalog);
    if (url.pathname === '/asset') return new Response('image', { headers: { 'X-Source-Revision': revision, 'Content-Type': 'image/png' } });
    return Response.json({}, { status: 404 });
  };
  if (!options.guest) {
    session.set('canteenos.token', 'T'.repeat(43));
    await pages.ensureKitchenAccess();
  }
  const el = new Element('section');
  document.body.append(el);
  const ctx = {
    lang: 'zh', t: k => k, route: 'menu', rest: '', planId,
    refreshLocalPublication: async () => {}, publication: options.publication ?? null, publicationError: null,
    planSelection: options.local === false ? { id: planId, choices: [], href }
      : { id: planId, teamRevision: revision, teamPlans: options.teamPlans ?? [{ id: planId, pending: true }], href },
    data: { loadPublishedTeamPlan() { calls.push('publication'); return options.publishedPlan; } },
  };
  await pages.menu(el, ctx);
  for (let i = 0; i < 4; i++) await turn();
  return { el, calls };
}
const entries = (el) => el.querySelectorAll('a').filter(a => (a.getAttribute('href') ?? '').startsWith('#/admin/cooking-log'));

test('菜单回看入口：师傅看已保存的菜单，「菜单版本」里有实做记录，带着这份计划和读到的版本', async () => {
  const { el, calls } = await open();
  assert.match(el.textContent, /酸辣白菜/, '菜单画出来了');
  assert.deepEqual(entries(el).map(a => a.getAttribute('href')), [`#/admin/cooking-log?plan=${planId}&revision=${revision}`]);
  assert.match(entries(el)[0].textContent, /实做记录/);
  const details = entries(el)[0].parentNode;
  assert.equal(details.tagName, 'DETAILS', '入口在「菜单版本」的折叠块里');
  assert.match(details.textContent, /菜单版本/);
  assert.ok(details.textContent.includes(revision), '入口和它所指的版本号在一起');
  assert.ok(!calls.some(path => path.startsWith('/cooking-logs')), '入口只是一个链接，不读实做记录');
  el.remove();
});

test('菜单回看入口：看发布出去的旧版菜单时，入口指向那一版的版本号', async () => {
  // 没有本机团队菜单可挑时，师傅看的就是发布出去的那一版。
  const { el } = await open({ local: false, publication: { kind: 'team-meals', manifest: { plans: [planId] } },
    publishedPlan: { kind: 'team-meals', planId, sourceRevision: publishedRevision, issues: [], projection: published() } });
  assert.match(el.textContent, /酸辣白菜/, '发布出去的菜单画出来了');
  assert.deepEqual(entries(el).map(a => a.getAttribute('href')), [`#/admin/cooking-log?plan=${planId}&revision=${publishedRevision}`]);
  el.remove();
});

test('菜单回看入口：访客和本机采购账户看不到；会话结束后入口原地移除，页面其余部分不动', async () => {
  const guest = await open({ guest: true, publication: { kind: 'team-meals', manifest: { plans: [planId] } },
    publishedPlan: { kind: 'team-meals', planId, sourceRevision: publishedRevision, issues: [], projection: published() } });
  assert.deepEqual(entries(guest.el), [], '访客没有入口');
  guest.el.remove();
  const buyer = await open({ role: 'buyer', publication: { kind: 'team-meals', manifest: { plans: [planId] } },
    publishedPlan: { kind: 'team-meals', planId, sourceRevision: publishedRevision, issues: [], projection: published() } });
  assert.match(buyer.el.textContent, /酸辣白菜/, '采购账户照常看发布出去的菜单');
  assert.deepEqual(entries(buyer.el), [], '采购账户能管厨房、看得到菜单，但没有入口');
  // 服务没给这个标志（旧版本机服务）：按不能处理，不给入口
  const legacy = await open({ role: 'legacy' });
  assert.match(legacy.el.textContent, /酸辣白菜/);
  assert.deepEqual(entries(legacy.el), [], '没有标志就没有入口');
  legacy.el.remove();
  buyer.el.remove();
  // 师傅看发布出去的菜单：会话结束时只摘掉入口，页面其余部分原地不动。
  const publication = { kind: 'team-meals', manifest: { plans: [planId] } };
  const publishedPlan = { kind: 'team-meals', planId, sourceRevision: publishedRevision, issues: [], projection: published() };
  const chef = await open({ local: false, publication, publishedPlan });
  assert.match(chef.el.textContent, /酸辣白菜/);
  assert.equal(entries(chef.el).length, 1);
  const links = () => chef.el.querySelectorAll('a').map(a => a.getAttribute('href'));
  const before = links();
  pages.clearToken();
  assert.deepEqual(entries(chef.el), [], '退出后入口消失');
  // 摘掉的只有后台入口：原有的「查看／补齐资料」和这一页的实做记录；公开的链接原样原位留着。
  const removed = before.filter(href => !links().includes(href));
  assert.deepEqual(removed, [`#/admin/dish/cabbage`, `#/admin/cooking-log?plan=${planId}&revision=${publishedRevision}`]);
  assert.deepEqual(links(), before.filter(href => !removed.includes(href)));
  assert.match(chef.el.textContent, /酸辣白菜/, '发布出去的菜单照常留着');
  chef.el.remove();
  // 师傅看已保存的（私有）菜单：会话结束时整页按原有逻辑清掉，入口自然也不在。
  const saved = await open();
  assert.equal(entries(saved.el).length, 1);
  pages.clearToken();
  assert.deepEqual(entries(saved.el), [], '退出后入口消失');
  assert.doesNotMatch(saved.el.textContent, /酸辣白菜|团队菜单/, '退出后私有菜单内容也清掉');
  saved.el.remove();
});

test('托管模式（非本机构建）：没有私有存储，菜单页没有实做记录入口；直接打开这一页也一次都不读', async () => {
  // 托管的服务不分角色，持令牌者能管厨房；但没有本机仓库绑定，实做记录对谁都关闭。
  hosted.clearToken();
  assert.deepEqual([hosted.canRecordCooking(), hosted.kitchenAccess()], [false, false], '没有令牌');
  session.set('canteenos.token', 'T'.repeat(43));
  const calls = [];
  serve = async (raw) => {
    const url = new URL(raw); calls.push(url.pathname);
    if (url.pathname === '/source/plan/' + planId) return Response.json({ commit: revision, blobSha: 'b'.repeat(40), content: plan });
    if (url.pathname === '/catalog') return Response.json(catalog);
    if (url.pathname === '/asset') return new Response('image', { headers: { 'X-Source-Revision': revision, 'Content-Type': 'image/png' } });
    return Response.json({}, { status: 404 });
  };
  await hosted.ensureKitchenAccess();
  assert.deepEqual([hosted.canRecordCooking(), hosted.kitchenAccess()], [false, true], '持令牌者能管厨房，但不能记实做');
  const el = new Element('section'); document.body.append(el);
  await hosted.menu(el, {
    lang: 'zh', t: k => k, route: 'menu', rest: '', planId, refreshLocalPublication: async () => {},
    publication: { kind: 'team-meals', manifest: { plans: [planId] } }, publicationError: null,
    planSelection: { id: planId, choices: [], href },
    data: { loadPublishedTeamPlan() { return { kind: 'team-meals', planId, sourceRevision: publishedRevision, issues: [], projection: published() }; } },
  });
  for (let i = 0; i < 4; i++) await turn();
  assert.match(el.textContent, /酸辣白菜/, '托管下菜单照常');
  assert.deepEqual(entries(el), [], '托管下没有实做记录入口');
  // 直接打开这一页：守卫拦下、说明原因，一次都不读
  const page = new Element('section'); document.body.append(page);
  location.hash = `#/admin/cooking-log?plan=${planId}`;
  await hosted.cookingLog(page, { lang: 'zh', t: k => k, route: 'admin', rest: '', planId, setReloadCoverage() {} }, '');
  assert.match(page.textContent, /只有师傅和管理员能查看和勾选实做记录/);
  assert.equal(page.querySelectorAll('input[data-cooking-cell]').length, 0);
  assert.ok(!calls.some(path => path.startsWith('/cooking-logs')), '一次实做记录的请求都没发');
  assert.ok(!calls.includes('/local/capabilities'), '托管下不读本机能力');
  el.remove(); page.remove();
});
