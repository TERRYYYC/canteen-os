// Dev tool, not part of npm test: regenerates the interface samples handed to 04 and 08 from the real API.
//   node tests/fixtures/kitchen-catalog/make-samples.mjs        (run from services/knowledge-base)
// The Mac purchase projection uses the built Worker: npm --prefix ../../packages/worker run build first.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../../apps/api/app.mjs';
import { rowFingerprint } from '../../../apps/api/kitchen-locator.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const { teamView } = await import(new URL('../../../../../packages/worker/dist/endpoints/local-team-knowledge.js', import.meta.url).href);
const dataDir = await mkdtemp(join(tmpdir(), 'kb-samples-'));
const app = await buildApp({ dataDir });
const call = async (method, path, payload, headers = {}) => {
  const response = await app.inject({ method, url: `/api/v1${path}`, headers: { host: '127.0.0.1:4390',
    ...(method === 'GET' ? {} : { 'x-kb-client': 'agent', 'idempotency-key': randomUUID() }), ...headers }, ...(payload === undefined ? {} : { payload }) });
  return { status: response.statusCode, body: response.json() };
};
async function source(contentId, recipe) {
  await call('POST', '/favorites/import/apply', { folder: '吃的', claimedCount: 1, rows: [{ index: '1', folder: '吃的', kind: 'note', content_id: contentId,
    url: `https://www.douyin.com/note/${contentId}`, author: '合成样例', card_alt: '菜', display_text: '菜' }] });
  const item = (await call('GET', '/favorites/items')).body.items.find(x => x.contentId === contentId);
  return { item, candidate: await propose(item, recipe) };
}
async function propose(item, recipe) {
  const words = recipe.steps.map(s => s.text.zh).join('');
  const capture = (await call('POST', `/favorites/items/${item.id}/captures`, { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: item.url, text: words, segments: [{ kind: 'post_text', locator: '正文', text: words }] } })).body;
  const quote = { locator: '正文', quote: words };
  return (await call('POST', `/favorites/items/${item.id}/candidates`, { captureId: capture.id, recipe,
    fieldEvidence: { title: quote, ingredients: recipe.ingredients.map(() => quote), steps: recipe.steps.map(() => quote) }, imageCandidates: [] })).body;
}
const dish = (title, names) => ({ title: { zh: title }, ingredients: names.map(zh => ({ id: randomUUID(), name: { zh }, amount: { kind: 'unknown' } })),
  steps: [{ id: randomUUID(), text: { zh: `${title}的做法。` } }] });
const review = body => ({ decision: 'approve', reviewer: 'web', note: '', ...body });
const mac = (endpoint, response) => teamView(endpoint, response.body, response.status < 400);

try {
  const first = await source('7000000000000000301', dish('合成样例·胡椒牛肉', ['牛里脊', '白胡椒粉']));
  const c = first.candidate;
  await call('POST', '/kitchen/batches', { batchVersion: '1', generator: { name: 'kitchen-classify', version: '1', model: 'synthetic', instructions: '0'.repeat(64) },
    items: [{ subject: { kind: 'candidate', candidateId: c.id, digest: c.digest }, rows: c.recipe.ingredients.map((row, i) => ({ rowId: row.id,
      fingerprint: rowFingerprint(c.recipe, row), role: i === 0 ? 'main' : 'seasoning', roleBasis: '按本菜用途', identity: { status: 'undetermined', reason: '样例不判身份' } })) }] });
  const list = await call('GET', '/favorites/items?state=needs_review');
  const save = review({ digest: c.digest });
  const firstSave = await call('POST', `/favorites/candidates/${c.id}/review`, save, { 'x-kb-client': 'web' });
  const v2 = await call('GET', `/recipes/${firstSave.body.recipeId}`);
  await call('PUT', `/recipes/${firstSave.body.recipeId}`, { ...v2.body.recipe, title: { zh: '合成样例·胡椒牛肉（失联期间被编辑）' } }, { 'x-kb-client': 'web', 'if-match': '"v2"' });
  const retry = await call('POST', `/favorites/candidates/${c.id}/review`, save, { 'x-kb-client': 'web' });
  const detail = await call('GET', `/favorites/candidates/${c.id}`);
  const current = await call('GET', `/recipes/${firstSave.body.recipeId}`);

  const plain = await source('7000000000000000302', dish('合成样例·清炒时蔬', ['油麦菜']));
  const plainSave = await call('POST', `/favorites/candidates/${plain.candidate.id}/review`, review({ digest: plain.candidate.digest }), { 'x-kb-client': 'web' });
  const old = await source('7000000000000000303', dish('合成样例·番茄炒蛋', ['番茄', '鸡蛋']));
  const newer = await propose(old.item, dish('合成样例·番茄炒蛋（新版）', ['番茄', '鸡蛋', '葱']));
  const superseded = await call('POST', `/favorites/candidates/${old.candidate.id}/review`, review({ digest: old.candidate.digest }), { 'x-kb-client': 'web' });
  const mismatch = await call('POST', `/favorites/candidates/${newer.id}/review`, review({ digest: old.candidate.digest }), { 'x-kb-client': 'web' });

  const pick = ({ id, digest, status, recipeId, recipeVersion, effectiveRecipeVersion }) => ({ id, digest, status, recipeId, recipeVersion, effectiveRecipeVersion });
  const samples = {
    sampleVersion: '1',
    contract: 'services/knowledge-base/docs/KITCHEN-CATALOG.md#转存回执',
    note: 'Synthetic data from the real KB API (make-samples.mjs). recipeVersion = saved original; effectiveRecipeVersion = revision written in the same transfer transaction. Pin effectiveRecipeVersion; fall back to recipeVersion only when an old receipt lacks the field.',
    listSummary: { request: 'GET /api/v1/favorites/items?state=needs_review', status: list.status, candidateSummary: list.body.items.find(x => x.candidateSummary.candidateId === c.id).candidateSummary },
    firstSave: { request: { path: `POST /api/v1/favorites/candidates/${c.id}/review`, body: save }, status: firstSave.status, receipt: pick(firstSave.body) },
    editedWhileDisconnected: { currentVersion: current.body.version },
    retryAfterV3: { request: 'same path and body as firstSave', status: retry.status, receipt: pick(retry.body) },
    candidateGetAfterRetry: { request: `GET /api/v1/favorites/candidates/${c.id}`, status: detail.status, receipt: pick(detail.body) },
    pinRequest: { path: `POST /knowledge-materializations/recipes/${firstSave.body.recipeId}`, body: { recipeVersion: retry.body.effectiveRecipeVersion } },
    noClassification: { status: plainSave.status, receipt: pick(plainSave.body) },
    supersededBeforeFirstSave: { status: superseded.status, body: superseded.body },
    digestMismatch: { status: mismatch.status, body: mismatch.body },
    macPurchaseProjection: {
      note: 'packages/worker teamView for the approved Mac purchase account; nothing else from the private candidate passes.',
      listSummary: mac('GET /knowledge/favorites/items', list).items.find(x => x.candidateSummary.candidateId === c.id).candidateSummary,
      candidateGet: (({ recipe, ...rest }) => rest)(mac('GET /knowledge/favorites/candidates/:id', detail)),
      reviewReceipt: (({ recipe, ...rest }) => rest)(mac('POST /knowledge/favorites/candidates/:id/review', retry)),
    },
  };
  await writeFile(join(here, 'transfer-receipts.json'), `${JSON.stringify(samples, null, 1)}\n`);
  console.log(JSON.stringify({ firstSave: samples.firstSave.receipt, retryAfterV3: samples.retryAfterV3.receipt, current: current.body.version,
    superseded: superseded.status, mismatch: mismatch.status, mac: samples.macPurchaseProjection.reviewReceipt }, null, 1));
} finally {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}
