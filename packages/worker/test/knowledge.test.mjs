import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GitHubClient } from '../dist/github.js';
import { API, FakeRepo, REPO, WORKER, makeEnv, makeFetch, bearer } from './helpers.mjs';

const worker = (await import(WORKER)).default;
const { KNOWLEDGE_ROUTES, KNOWLEDGE_JSON_MAX_BYTES, KNOWLEDGE_UPLOAD_MAX_BYTES } = await import('../dist/knowledge-routes.js');
const id = '3f4c6638-dcf8-4231-966c-1c5e2816c059';
const tagPath = '/knowledge/kitchen/dish-tags';
const tagSubject = { kind: 'recipe', id, version: 2 };
const baseTags = { cuisine: 'unknown', heat: 'unknown', category: 'unknown', methods: [] };
const tagEdit = { ...tagSubject, revision: 0, baseTags,
  tags: { cuisine: 'sichuan', heat: 'spicy', category: 'hot', methods: ['stir_fry', 'simmer'] } };
const tagReceipt = { ...tagSubject, tags: tagEdit.tags, title: { zh: '样例' }, revision: 1, origin: 'chef' };
const tagRequest = { body: tagEdit, headers: { 'Idempotency-Key': 'tag-edit-first' } };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6D4sAAAAASUVORK5CYII=', 'base64');
const asJson = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function fixture(respond = async req => req.url.includes('/kitchen/ingredient-index?') || req.url.includes('/kitchen/dish-tags?') ? asJson({ items: [], total: 0, nextCursor: null })
  : req.url.endsWith('/kitchen/dish-tags') ? asJson(tagReceipt)
  : req.url.endsWith('/content') ? new Response(png, { headers: { 'Content-Type': 'image/png' } }) : asJson({ id, version: 2 }, req.method === 'POST' ? 201 : 200), overrides = {}) {
  const seen = [];
  let gitCalls = 0;
  const { env, logs, clock } = makeEnv(null, {
    GITHUB_PAT: undefined,
    KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4390',
    __fetch: async () => { gitCalls++; throw Error('GitHub must not be called'); },
    __knowledgeFetch: async (input, init) => {
      const request = new Request(input, init);
      seen.push(request);
      return respond(request, init);
    },
    ...overrides,
  });
  return { env, logs, clock, seen, get gitCalls() { return gitCalls; } };
}

function send(f, method, path, { role = 'chef', body, headers = {}, raw } = {}) {
  const h = new Headers(role ? bearer(role) : {});
  for (const [name, value] of Object.entries(headers)) h.set(name, value);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  return worker.fetch(new Request(`http://worker.example${path}`, {
    method, headers: h,
    ...(raw !== undefined ? { body: raw, duplex: 'half' } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), f.env);
}

test('all knowledge routes require Bearer; source and image bytes stay chef-private', async () => {
  for (const [method, template] of KNOWLEDGE_ROUTES) {
    const path = template.replace(':id', id).replace(':version', '1') + (template.endsWith('/source-illustrations') ? '?version=1' : '');
    const upload = path.endsWith('/upload');
    const request = method === 'GET' ? {} : path === tagPath ? tagRequest
      : upload ? { raw: '--test--\r\n', headers: { 'Content-Type': 'multipart/form-data; boundary=test' } } : { body: {} };
    for (const role of [null, 'buyer', 'chef', 'admin']) {
      const f = fixture();
      const response = await send(f, method, path, { ...request, role });
      const privateRecipe = template.startsWith('/knowledge/recipes') || template.startsWith('/knowledge/kitchen');
      const expected = role === null ? 401 : role === 'buyer' && (method !== 'GET' || path.startsWith('/knowledge/favorites') || privateRecipe || template === '/knowledge/assets/:id/content') ? 403 : method === 'POST' ? 201 : 200;
      assert.equal(response.status, expected, `${role} ${method} ${path}: ${await response.text()}`);
      assert.equal(f.seen.length, expected < 400 ? 1 : 0);
      assert.equal(f.gitCalls, 0);
    }
  }
});

test('buyer cannot read source transcripts through current, historical or legacy recipe detail', async () => {
  for (const path of [`/knowledge/recipes/${id}`, `/knowledge/recipes/${id}/revisions/1`, `/knowledge/recipes/${id}/legacy`]) {
    const f=fixture(async()=>asJson({id,sourceRecords:[{textContent:'PRIVATE_TRANSCRIPT_SENTINEL'}]}));
    const denied=await send(f,'GET',path,{role:'buyer'});
    assert.equal(denied.status,403,path);
    assert.equal(f.seen.length,0,'a denied caller must not reach the private KB');
    const chef=await send(f,'GET',path,{role:'chef'});
    assert.equal(chef.status,200,path);
    assert.match(await chef.text(),/PRIVATE_TRANSCRIPT_SENTINEL/);
  }
});

test('buyer cannot read private media URLs from the knowledge recipe list', async () => {
  const f=fixture(async()=>asJson({items:[{id,cover:{url:'https://private.example.invalid/?token=PRIVATE_MEDIA_SENTINEL'}}]}));
  const denied=await send(f,'GET','/knowledge/recipes',{role:'buyer'});
  assert.equal(denied.status,403);
  assert.equal(f.seen.length,0);
  const chef=await send(f,'GET','/knowledge/recipes',{role:'chef'});
  assert.equal(chef.status,200);
  assert.match(await chef.text(),/PRIVATE_MEDIA_SENTINEL/);
});

test('favorites inbox has fixed routes, private access and bounded query forwarding', async () => {
  const f = fixture();
  const response = await send(f, 'GET', '/knowledge/favorites/items?folder=%E5%90%83%E7%9A%84&state=evidence_pending&limit=50');
  assert.equal(response.status, 200);
  // ADR-0013 §6: the Worker, not the caller, asks for the translation sidecar on display reads.
  assert.equal(f.seen[0].url, 'http://127.0.0.1:4390/api/v1/favorites/items?folder=%E5%90%83%E7%9A%84&state=evidence_pending&limit=50&translations=1');
  assert.equal((await send(fixture(), 'GET', '/knowledge/favorites/items', { role: 'buyer' })).status, 403);
  assert.equal((await send(fixture(), 'GET', '/knowledge/favorites/items?sourceUrl=https://outside.invalid')).status, 400);
  assert.equal((await send(fixture(), 'POST', `/knowledge/favorites/items/${id}/captures`, { body: {} })).status, 201);
  assert.equal((await send(fixture(), 'POST', `/knowledge/favorites/items/${id}/candidates`, { body: {} })).status, 201);
  assert.equal((await send(fixture(), 'POST', `/knowledge/favorites/candidates/${id}/review`, { body: {} })).status, 201);
});

test('favorites search forwards Chinese text with filters and cursor, preserving candidate summaries', async () => {
  const body = { items: [{ id, author: '厨房作者', state: 'evidence_ready',
    candidateSummary: { title: { zh: '陈皮排骨' }, status: 'needs_review', ingredientCount: 12, stepCount: 8 } }],
  nextCursor: 'eyJpbmRleCI6Mn0' };
  const f = fixture(async () => asJson(body));
  const query = new URLSearchParams({ folder: '吃的', state: 'evidence_ready', q: '陈皮 排骨', cursor: 'eyJpbmRleCI6MX0', limit: '20' });
  const response = await send(f, 'GET', `/knowledge/favorites/items?${query}`);
  assert.equal(response.status, 200);
  assert.equal(f.seen[0].url, `http://127.0.0.1:4390/api/v1/favorites/items?${query}&translations=1`);
  assert.deepEqual(await response.json(), body);
  assert.equal(f.seen[0].headers.get('x-kb-client'), 'web');
  assert.equal(f.seen[0].headers.get('authorization'), null);
  assert.equal(f.gitCalls, 0);
  const literal = '陈皮&sourceUrl=https://outside.invalid';
  const escaped = await send(f, 'GET', `/knowledge/favorites/items?q=${encodeURIComponent(literal)}`);
  assert.equal(escaped.status, 200);
  const forwarded = new URL(f.seen[1].url);
  assert.equal(forwarded.pathname, '/api/v1/favorites/items');
  assert.equal(forwarded.searchParams.get('q'), literal);
  assert.deepEqual([...forwarded.searchParams.keys()], ['q', 'translations'], 'the literal stays inside q; only the Worker adds the sidecar request');
  assert.equal(forwarded.searchParams.get('translations'), '1');
});

test('favorites search permits an empty q but rejects duplicate, control and overlong values without contacting KB', async () => {
  const empty = fixture();
  assert.equal((await send(empty, 'GET', '/knowledge/favorites/items?q=')).status, 200);
  assert.equal(empty.seen[0].url, 'http://127.0.0.1:4390/api/v1/favorites/items?q=&translations=1');
  for (const query of ['q=a&q=b', 'q=%0Aevil', `q=${'中'.repeat(201)}`, 'q=ok&sourceUrl=https%3A%2F%2Foutside.invalid']) {
    const f = fixture();
    assert.equal((await send(f, 'GET', `/knowledge/favorites/items?${query}`)).status, 400, query);
    assert.equal(f.seen.length, 0, query);
  }
  for (const role of [null, 'buyer']) {
    const f = fixture();
    assert.equal((await send(f, 'GET', '/knowledge/favorites/items?q=%E9%99%88%E7%9A%AE', { role })).status, role ? 403 : 401);
    assert.equal(f.seen.length, 0);
  }
});

test('source illustrations are chef-private and tied to one fixed recipe revision', async () => {
  const body={recipeId:id,recipeVersion:2,candidateId:id,approvedCandidateVersion:1,illustrations:[],stepLinks:[]};
  const f=fixture(async()=>asJson(body));
  const path=`/knowledge/recipes/${id}/source-illustrations?version=2`;
  const response=await send(f,'GET',path);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),body);
  assert.equal(f.seen[0].url,`http://127.0.0.1:4390/api/v1/recipes/${id}/source-illustrations?version=2`);
  assert.equal((await send(fixture(),'GET',path,{role:'admin'})).status,200);
  assert.equal((await send(fixture(),'GET',path,{role:'buyer'})).status,403);
  for(const suffix of ['', '?version=0', '?version=01', '?version=9007199254740992', '?version=1&version=2', '?version=2&url=https://outside.invalid']) {
    const denied=fixture();
    assert.equal((await send(denied,'GET',`/knowledge/recipes/${id}/source-illustrations${suffix}`)).status,400,suffix);
    assert.equal(denied.seen.length,0);
  }
});

test('private KB image bytes never reach an anonymous or buyer caller',async()=>{
  for(const [role,expected] of [[null,401],['buyer',403],['chef',200],['admin',200]]){
    const f=fixture();
    const response=await send(f,'GET',`/knowledge/assets/${id}/content`,{role});
    assert.equal(response.status,expected,`${role} image access`);
    assert.equal(f.seen.length,expected===200?1:0);
  }
});

test('PUT keeps raw decimal strings, preconditions and KB error bodies, and does not forward old credentials or ambient headers', async () => {
  const upstreamBody = { error: { code: 'VERSION_CONFLICT', message: '此菜谱已经更新。', details: { currentVersion: 7 } } };
  const f = fixture(async req => {
    assert.equal(req.method, 'PUT');
    assert.equal(req.url, `http://127.0.0.1:4390/api/v1/recipes/${id}`);
    assert.deepEqual([...req.headers.keys()].sort(), ['content-type', 'idempotency-key', 'if-match', 'x-kb-client']);
    assert.equal(req.headers.get('x-kb-client'), 'web');
    assert.equal(req.headers.get('if-match'), '"v2"');
    assert.equal(req.headers.get('idempotency-key'), 'stable-retry-key');
    assert.equal(await req.text(), '{"amount":"0.123456789012345678901234567890123456"}');
    return asJson(upstreamBody, 409, { ETag: '"v7"', 'Idempotency-Replayed': 'true', 'Retry-After': '3', 'Set-Cookie': 'must-not-leak=1', Location: 'https://outside.invalid/', Server: 'private-server' });
  });
  const response = await send(f, 'PUT', `/knowledge/recipes/${id}`, {
    raw: '{"amount":"0.123456789012345678901234567890123456"}',
    headers: { 'Content-Type': 'application/json', 'If-Match': '"v2"', 'Idempotency-Key': 'stable-retry-key', Cookie: 'private=secret', Origin: 'https://browser.invalid', 'X-KB-Client': 'agent', 'X-Forwarded-Host': 'outside.invalid', 'X-Arbitrary': 'ignored' },
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), upstreamBody);
  for (const [key, expected] of [['etag', '"v7"'], ['idempotency-replayed', 'true'], ['retry-after', '3'], ['cache-control', 'no-store'], ['x-content-type-options', 'nosniff']]) assert.equal(response.headers.get(key), expected);
  for (const key of ['set-cookie', 'location', 'server']) assert.equal(response.headers.get(key), null);
  assert.match(response.headers.get('access-control-expose-headers'), /ETag.*Idempotency-Replayed/);
  assert.equal(f.gitCalls, 0);
  assert.deepEqual(Object.keys(f.logs[0]).sort(), ['endpoint', 'role', 'status', 'time']);
  assert.equal(f.logs[0].endpoint, 'PUT /knowledge/recipes/:id');
});

test('upstream creates, idempotency replies, errors and image bytes preserve their status and payload', async () => {
  for (const status of [201, 400, 404, 409, 422, 428, 429, 500, 503]) {
    const body = status === 201 ? { id, version: 1 } : { error: { code: `UPSTREAM_${status}`, message: '知识库原样错误。' } };
    const f = fixture(async () => asJson(body, status, { 'Idempotency-Replayed': 'true' }));
    const response = await send(f, 'POST', '/knowledge/recipes', { body: { title: { zh: '红烧肉' } }, headers: { 'Idempotency-Key': 'create-key' } });
    assert.equal(response.status, status); assert.deepEqual(await response.json(), body);
    assert.equal(response.headers.get('idempotency-replayed'), 'true');
  }
  const f = fixture();
  const image = await send(f, 'GET', `/knowledge/assets/${id}/content`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
});

test('fixed path and query whitelist refuses alternate proxy destinations, aliases and unsupported methods', async () => {
  const failures = [
    ['GET', '/knowledge/recipes?url=http://outside.invalid', 400],
    ['GET', '/knowledge/recipes?q=one&q=two', 400],
    ['GET', '/knowledge/recipes?limit=101', 400],
    ['GET', '/knowledge/recipes?limit=00', 400],
    ['GET', '/knowledge/recipes?q=%00', 400],
    ['GET', `/knowledge/recipes?q=${'x'.repeat(201)}`, 400],
    ['GET', `/knowledge/recipes/${id}?revision=1`, 400],
    ['GET', `/knowledge/recipes/${id.toUpperCase()}`, 400],
    ['GET', '/knowledge/recipes/not-a-uuid', 400],
    ['GET', `/knowledge/recipes/${id}/revisions/01`, 400],
    ['GET', `/knowledge/recipes/${id}/revisions/9007199254740992`, 400],
    ['GET', `/knowledge/recipes/${id.replace('3', '%33')}`, 400],
    ['GET', '/knowledge//recipes', 400],
    ['GET', '/knowledge/recipes/', 400],
    ['GET', '/knowledge/recipes/%2Fsecret', 400],
    ['GET', '/knowledge/proxy', 404],
    ['DELETE', `/knowledge/recipes/${id}`, 404],
    ['DELETE', '/knowledge/ingredients', 404],
    ['GET', '/knowledge/ingredients?tag=one', 400],
    ['GET', '/knowledge/techniques?after=one', 400],
    ['GET', `/knowledge/ingredients?cursor=${'x'.repeat(1001)}`, 400],
  ];
  for (const [method, path, expected] of failures) {
    const f = fixture();
    assert.equal((await send(f, method, path)).status, expected, path);
    assert.equal(f.seen.length, 0, path); assert.equal(f.gitCalls, 0);
  }
  for (const path of ['/knowledge/recipes?q=%E7%BA%A2%E7%83%A7%E8%82%89&tag=test&limit=100&cursor=opaque_cursor', '/knowledge/ingredients?q=salt&limit=20&cursor=opaque_cursor', '/knowledge/techniques?q=%E7%82%92&limit=1&cursor=opaque_cursor']) {
    const f = fixture();
    assert.equal((await send(f, 'GET', path)).status, 200);
    assert.equal(new URL(f.seen[0].url).searchParams.get('cursor'), 'opaque_cursor');
  }
});

test('missing or unsafe trusted URL fails closed, independent of request URL and Git fetch configuration', async () => {
  for (const url of [undefined, '', 'https://outside.invalid', 'http://localhost:4390', 'http://127.0.0.1:4380', 'http://127.0.0.1:4393', 'http://127.0.0.1:4392@outside.invalid', 'http://127.0.0.1:4390/api/v1', 'http://127.0.0.1:4390?target=x', 'http://127.0.0.1:4390#x']) {
    const f = fixture(undefined, { KNOWLEDGE_BASE_URL: url });
    const response = await send(f, 'GET', '/knowledge/health');
    assert.equal(response.status, 503); assert.equal((await response.json()).error.code, 'KNOWLEDGE_NOT_CONFIGURED');
    assert.equal(f.seen.length, 0); assert.equal(f.gitCalls, 0);
  }
  const recovery = fixture(undefined, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4391/' });
  assert.equal((await send(recovery, 'GET', '/knowledge/health')).status, 200);
  assert.equal(recovery.seen[0].url, 'http://127.0.0.1:4391/api/v1/health');
  const isolated = fixture(undefined, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4392' });
  assert.equal((await send(isolated, 'GET', '/knowledge/health')).status, 200);
  assert.equal(isolated.seen[0].url, 'http://127.0.0.1:4392/api/v1/health');
});

test('network failure, redirection, invalid response and whole-body timeout are explicit; none fall back to Git', async () => {
  for (const respond of [
    async () => { throw Error('secret internal endpoint'); },
    async (_req, init) => { assert.equal(init.redirect, 'manual'); return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1:4380/' } }); },
    async () => new Response('<html>secret internal endpoint</html>', { headers: { 'Content-Type': 'text/html' } }),
    async () => new Response('{broken', { headers: { 'Content-Type': 'application/json' } }),
  ]) {
    const f = fixture(respond);
    const response = await send(f, 'GET', '/knowledge/recipes');
    assert.equal(response.status, 502);
    assert.ok(!(await response.text()).includes('secret internal endpoint'));
    assert.equal(f.gitCalls, 0);
  }
  for (const bodyStall of [false, true]) {
    let signal;
    let bodyCancelled = false;
    const f = fixture(async (req, init) => {
      signal = init.signal;
      if (bodyStall) return new Response(new ReadableStream({ start() {}, cancel() { bodyCancelled = true; } }), { headers: { 'Content-Type': 'application/json' } });
      return new Promise(() => {});
    }, { KNOWLEDGE_TIMEOUT_MS: '100' });
    const response = await send(f, 'GET', '/knowledge/recipes');
    assert.equal(response.status, 504); assert.equal((await response.json()).error.code, 'KNOWLEDGE_TIMEOUT');
    assert.equal(signal.aborted, true); assert.equal(f.gitCalls, 0);
    if (bodyStall) assert.equal(bodyCancelled, true, 'deadline must release the stalled upstream response reader');
  }
});

test('PUT JSON is bounded at 4 MiB; old JSON remains 256 KiB; streams are cancelled at their bound', async () => {
  const raw = '{"text":"' + 'x'.repeat(KNOWLEDGE_JSON_MAX_BYTES - 11) + '"}';
  assert.equal(Buffer.byteLength(raw), KNOWLEDGE_JSON_MAX_BYTES);
  const f = fixture(async req => { assert.equal((await req.arrayBuffer()).byteLength, KNOWLEDGE_JSON_MAX_BYTES); return asJson({ id }); });
  assert.equal((await send(f, 'PUT', `/knowledge/recipes/${id}`, { raw, headers: { 'Content-Type': 'application/json' } })).status, 200);
  const over = fixture();
  assert.equal((await send(over, 'PUT', `/knowledge/recipes/${id}`, { raw: raw + ' ', headers: { 'Content-Type': 'application/json' } })).status, 413);
  assert.equal(over.seen.length, 0);
  assert.equal((await send(fixture(), 'POST', '/plan/week-43', { raw, headers: { 'Content-Type': 'application/json' } })).status, 413);
  let cancelled = false;
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(KNOWLEDGE_JSON_MAX_BYTES + 1)); }, cancel() { cancelled = true; } });
  assert.equal((await send(fixture(), 'PUT', `/knowledge/recipes/${id}`, { raw: stream, headers: { 'Content-Type': 'application/json' } })).status, 413);
  assert.equal(cancelled, true);
  assert.equal((await send(fixture(), 'PUT', `/knowledge/recipes/${id}`, { raw: '{broken', headers: { 'Content-Type': 'application/json' } })).status, 400);
});

test('multipart uploads retain boundary and bytes with 8 MiB plus 64 KiB envelope cap', async () => {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(8 * 1024 * 1024)], { type: 'image/png' }), 'large.png');
  const prepared = new Request('http://form.invalid', { method: 'POST', body: form });
  const bytes = await prepared.arrayBuffer();
  const type = prepared.headers.get('content-type');
  assert.ok(bytes.byteLength > 8 * 1024 * 1024 && bytes.byteLength <= KNOWLEDGE_UPLOAD_MAX_BYTES);
  const f = fixture(async req => {
    assert.equal(req.headers.get('content-type'), type);
    assert.deepEqual(Buffer.from(await req.arrayBuffer()), Buffer.from(bytes));
    return asJson({ id, kind: 'image' }, 201);
  });
  assert.equal((await send(f, 'POST', '/knowledge/assets/upload', { raw: bytes, headers: { 'Content-Type': type } })).status, 201);
  for (const options of [
    { raw: new Uint8Array(KNOWLEDGE_UPLOAD_MAX_BYTES + 1), headers: { 'Content-Type': type } },
    { raw: '', headers: { 'Content-Type': type, 'Content-Length': String(KNOWLEDGE_UPLOAD_MAX_BYTES + 1) } },
  ]) {
    const over = fixture(); assert.equal((await send(over, 'POST', '/knowledge/assets/upload', options)).status, 413); assert.equal(over.seen.length, 0);
  }
  for (const contentType of ['application/json', 'multipart/form-data', `multipart/form-data; boundary=${'x'.repeat(71)}`]) {
    const invalid = fixture(); assert.equal((await send(invalid, 'POST', '/knowledge/assets/upload', { raw: '--invalid--', headers: { 'Content-Type': contentType } })).status, 400); assert.equal(invalid.seen.length, 0);
  }
});

test('knowledge rates are isolated from old read/write budgets and OPTIONS permits PUT and idempotency headers', async () => {
  const f = fixture();
  f.env.__rateStore.set('chef:write', Array(60).fill(f.clock.t));
  f.env.__rateStore.set('chef:read', Array(600).fill(f.clock.t));
  assert.equal((await send(f, 'GET', '/knowledge/recipes')).status, 200);
  assert.equal((await send(f, 'POST', '/knowledge/recipes', { body: {} })).status, 201);
  f.env.__rateStore.set('chef:knowledge-write', Array(60).fill(f.clock.t));
  const denied = await send(f, 'PUT', `/knowledge/recipes/${id}`, { body: {} });
  assert.equal(denied.status, 429); assert.ok(Number(denied.headers.get('retry-after')) > 0);
  assert.equal(f.seen.length, 2);
  const options = await send(f, 'OPTIONS', `/knowledge/recipes/${id}`, { role: null });
  assert.equal(options.status, 200);
  assert.match(options.headers.get('access-control-allow-methods'), /PUT/);
  assert.match(options.headers.get('access-control-allow-headers'), /Idempotency-Key/);
  assert.equal(options.headers.get('access-control-allow-credentials'), null);
});

test('candidate source-frame attachment is an explicit private write route',async()=>{
 const path=`/knowledge/favorites/candidates/${id}/illustrations`;
 const f=fixture();assert.equal((await send(f,'POST',path,{body:{rightsState:'unknown'}})).status,201);
 assert.equal(f.seen[0].url,`http://127.0.0.1:4390/api/v1/favorites/candidates/${id}/illustrations`);
 assert.equal((await send(fixture(),'POST',path,{role:'buyer',body:{}})).status,403);
 assert.equal((await send(fixture(),'POST',path,{role:null,body:{}})).status,401);
});

test('Mac team can find and save recipe drafts without opening private favorites or original media',async()=>{
  const summary={candidateId:id,title:{zh:'白菜'},status:'needs_review',ingredientCount:2,stepCount:1};
  const item={id,cardAlt:'PRIVATE',candidateSummary:{...summary,thumbnailAssetId:'PRIVATE'}};
  const candidate={id,status:'needs_review',recipe:{title:{zh:'白菜'},sources:[],assets:[]},fieldEvidence:{quote:'PRIVATE'},illustrations:[{url:'PRIVATE'}]};
  const f=fixture(async req=>asJson(req.url.includes('/items?')?{items:[item],nextCursor:'next'}:
    req.method==='POST'?{...candidate,status:'approved',recipeId:id,recipeVersion:1}:candidate),{LOCAL_REPOSITORY:{}});
  const buyer={role:'buyer'};
  for (const path of ['/favorites/items','/favorites/items?state=needs_review&q=secret&scope=source',
    '/favorites/items?state=approved','/favorites/items?state=needs_review&folder=x','/favorites/items/'+id+'/captures',
    '/assets/'+id+'/content','/recipes/'+id+'/legacy','/recipes/'+id+'/source-illustrations?version=1']) {
    assert.equal((await send(f,'GET','/knowledge'+path,buyer)).status,403,path);
  }
  const path='/knowledge/favorites/candidates/'+id;
  assert.equal((await send(f,'POST',path+'/review',{...buyer,body:{decision:'reject'}})).status,403);
  assert.equal(f.seen.length,0);
  const result=await send(f,'GET','/knowledge/favorites/items?state=needs_review&q=白菜&scope=recipe',buyer);
  assert.equal(result.status,200);
  // ADR-0013 §6: a restricted team search covers only the fields the team view shows (never rawText).
  assert.equal(new URL(f.seen.at(-1).url).searchParams.get('scope'),'visible');
  assert.deepEqual(await result.json(),{items:[{candidateSummary:summary}],nextCursor:'next'});
  assert.equal((await send(f,'GET',path,buyer)).status,200);
  const detail=await (await send(f,'GET',path,buyer)).json();
  assert.equal(detail.recipe.title.zh,'白菜');
  assert.doesNotMatch(JSON.stringify(detail),/PRIVATE/);
  const reply=await send(f,'POST',path+'/review',{...buyer,body:{decision:'approve',reviewer:'web',note:''}});
  const saved=await reply.json();
  assert.equal(saved.recipeId,id);assert.equal(saved.recipeVersion,1);
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE/);
});

test('Mac team receives the selected version and both receipt versions, and nothing private (ADR-0013 §6)',async()=>{
  const digest='d'.repeat(64);
  const summary={candidateId:id,digest,title:{zh:'白菜'},status:'needs_review',ingredientCount:2,stepCount:1};
  const item={id,cardAlt:'PRIVATE',candidateSummary:{...summary,thumbnailAssetId:'PRIVATE',unresolvedCount:9}};
  const candidate={id,digest,status:'needs_review',sourceItemId:'PRIVATE',captureId:'PRIVATE',recipe:{title:{zh:'白菜'},sources:[],assets:[]},
    fieldEvidence:{quote:'PRIVATE'},unresolved:['PRIVATE'],illustrations:[{url:'PRIVATE'}]};
  const approved={...candidate,status:'approved',reviewer:'PRIVATE',reviewNote:'PRIVATE',recipeId:id,recipeVersion:1,effectiveRecipeVersion:2};
  const f=fixture(async req=>asJson(req.url.includes('/items?')?{items:[item],nextCursor:null}:req.method==='POST'?approved:candidate),{LOCAL_REPOSITORY:{}});
  const buyer={role:'buyer'};
  const list=await (await send(f,'GET','/knowledge/favorites/items?state=needs_review',buyer)).json();
  assert.deepEqual(list.items[0].candidateSummary,summary);
  const path='/knowledge/favorites/candidates/'+id;
  const detail=await (await send(f,'GET',path,buyer)).json();
  assert.deepEqual([detail.id,detail.digest,detail.status],[id,digest,'needs_review']);
  const reply=await send(f,'POST',path+'/review',{...buyer,body:{decision:'approve',reviewer:'web',note:'',digest}});
  assert.equal(reply.status,200);
  const saved=await reply.json();
  assert.deepEqual([saved.recipeId,saved.recipeVersion,saved.effectiveRecipeVersion,saved.digest],[id,1,2,digest]);
  assert.equal(JSON.parse(await f.seen.at(-1).text()).digest,digest,'the selected version reaches the KB check');
  for(const value of [list,detail,saved])assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);
});

test('Mac recipe edits preserve exactly the hidden records from If-Match, including on replay',async()=>{
  const recipe={title:{zh:'白菜'},ingredients:[],steps:[],recipeFormatVersion:'3',assets:[{assetId:'PRIVATE'}],
    sources:[{sourceId:'PRIVATE',evidence:{text:'PRIVATE'}}],unknowns:[{kind:'other',text:'PRIVATE'}]};
  const source={id,version:2,recipe,legacy:'PRIVATE',media:[{url:'PRIVATE'}],sourceRecords:[{textContent:'PRIVATE'}]};
  const f=fixture(async req=>asJson(new URL(req.url).pathname.endsWith('/recipes')?{items:[{id,title:recipe.title,cover:{url:'PRIVATE'}}],nextCursor:null}:
    new URL(req.url).pathname.endsWith('/adoption')?{recipeId:id,recipeVersion:2,current:{version:2,archived:false},origin:{kind:'favorite',originalRecipeVersion:1},kitchenApproval:{reviewer:'PRIVATE',note:'PRIVATE'}}:source,200,{'ETag':'"v2"'}),{LOCAL_REPOSITORY:{}});
  const buyer={role:'buyer'},path='/knowledge/recipes/'+id;
  for(const uri of ['/knowledge/recipes',path,path+'/revisions/2',path+'/revisions/2/adoption']) {
    const result=await send(f,'GET',uri,buyer);
    assert.equal(result.status,200);assert.doesNotMatch(await result.text(),/PRIVATE/);
  }
  const headers={'If-Match':'"v2"','Idempotency-Key':'same-save'};
  for(let i=0;i<2;i++) {
    const result=await send(f,'PUT',path,{...buyer,headers,body:{title:{zh:'素白菜'},recipeFormatVersion:'3',assets:[],sources:[],unknowns:[]}});
    assert.equal(result.status,200);
    assert.doesNotMatch(await result.text(),/PRIVATE/);
    assert.equal(result.headers.get('etag'),'"v2"');
    assert.ok(f.seen.at(-2).url.endsWith('/revisions/2'));
    assert.equal(f.seen.at(-1).headers.get('Idempotency-Key'),'same-save');
    const body=await f.seen.at(-1).json();
    assert.equal(body.title.zh,'素白菜');
    for (const field of ['sources','assets','unknowns']) assert.deepEqual(body[field],recipe[field]);
  }
  assert.equal((await send(f,'PUT',path,{...buyer,headers,body:{sources:[{sourceId:id}]}})).status,403);
  assert.equal((await send(f,'POST','/knowledge/recipes',{...buyer,body:{assets:[{assetId:id}]}})).status,403);
  assert.equal((await send(f,'POST',path+'/archive',{...buyer,body:{}})).status,403);
});

test('Mac purchase edits never change standard-ingredient bindings, and never drop them (ADR-0013 §6)',async()=>{
  const kept='00000000-0000-4000-8000-00000000000a',other='00000000-0000-4000-8000-00000000000b',fresh='00000000-0000-4000-8000-00000000000c';
  const pepper='11111111-1111-4111-8111-111111111111',forged='22222222-2222-4222-8222-222222222222';
  const recipe={title:{zh:'胡椒豆腐'},recipeFormatVersion:'3',ingredients:[{id:kept,name:{zh:'白胡椒粉'},ingredientId:pepper},{id:other,name:{zh:'豆腐'}}],steps:[],sources:[],assets:[]};
  const f=fixture(async()=>asJson({id,version:2,recipe},200,{'ETag':'"v2"'}),{LOCAL_REPOSITORY:{}});
  const result=await send(f,'PUT','/knowledge/recipes/'+id,{role:'buyer',headers:{'If-Match':'"v2"','Idempotency-Key':'bind-save'},
    body:{...recipe,ingredients:[{id:kept,name:{zh:'白胡椒粉（现磨）'}},{id:other,name:{zh:'豆腐'},ingredientId:forged},{id:fresh,name:{zh:'葱'},ingredientId:forged}]}});
  assert.equal(result.status,200);
  const sent=await f.seen.at(-1).json();
  assert.deepEqual(sent.ingredients.map(row=>[row.id,row.name.zh,row.ingredientId]),[[kept,'白胡椒粉（现磨）',pepper],[other,'豆腐',undefined],[fresh,'葱',undefined]]);
});

test('Mac edits keep hidden notes on surviving row IDs and detach media from deleted steps', async () => {
  const removed = '00000000-0000-4000-8000-000000000001';
  const kept = '00000000-0000-4000-8000-000000000002';
  const other = '00000000-0000-4000-8000-000000000003';
  const ingredients = [removed, kept].map(id => ({id, name:{zh:'白菜'}, role:'main'}));
  const steps = [removed, kept].map(id => ({id, text:{zh:'切丝'}}));
  const whole = {kind:'other', text:'PRIVATE dish'};
  const ingredient = {ingredientRowId:kept, kind:'amount', text:'PRIVATE weight'};
  const step = {stepId:kept, kind:'heat', text:'PRIVATE heat'};
  const clip = {assetId:other, role:'step', stepId:removed, clip:{start:1, end:3}};
  const image = {assetId:id, role:'step', stepId:kept};
  const recipe = {
    recipeFormatVersion:'3', title:{zh:'白菜'}, ingredients, steps,
    sources:[{sourceId:id}], assets:[clip, image], unknowns:[
      whole, ingredient, step, {ingredientRowId:removed, text:'PRIVATE first row'},
      {stepId:removed, text:'PRIVATE first step'},
      {ingredientRowId:removed, stepId:kept, text:'PRIVATE both'},
      {stepId:removed, ...ingredient},
    ],
  };
  const source = {id, version:2, recipe};
  const f = fixture(async () => asJson(source), {LOCAL_REPOSITORY:{}});
  const update = async (rows, actions, key) => {
    const res = await send(f,'PUT','/knowledge/recipes/'+id,{
      role:'buyer', headers:{'If-Match':'"v2"', 'Idempotency-Key':key},
      body:{recipeFormatVersion:'3',title:recipe.title,ingredients:rows,steps:actions,unknowns:[]},
    });
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /PRIVATE|assetId|sourceId/);
    assert.ok(f.seen.at(-2).url.endsWith('/revisions/2'));
    return f.seen.at(-1).json();
  };
  // Identical labels and equal IDs across the two collections must not rebind a note.
  const first = await update(ingredients.slice(1), steps, 'remove-row');
  assert.deepEqual(first.unknowns, [whole, ingredient, step, recipe.unknowns[4],
    {stepId:kept, text:'PRIVATE both'}, recipe.unknowns[6]]);
  assert.deepEqual(first.assets, recipe.assets);
  const second = await update(ingredients, steps.slice(1), 'remove-step');
  assert.deepEqual(second.unknowns, [whole, ingredient, step, recipe.unknowns[3], recipe.unknowns[5]]);
  assert.deepEqual(second.assets, [{role:'reference',assetId:other,clip:clip.clip}, image]);
  assert.deepEqual(second.sources, recipe.sources);
  assert.deepEqual(await update(ingredients, steps.slice(1), 'remove-step'), second);
  assert.deepEqual((await update([], [], 'remove-both')).unknowns, [whole]);
  recipe.unknowns = [{ingredientRowId:removed, stepId:removed, text:'PRIVATE last'}];
  assert.deepEqual((await update([], [], 'last-note')).unknowns, []);
  assert.deepEqual((await update([...ingredients].reverse(), [...steps].reverse(), 'move')).unknowns, recipe.unknowns);
});

test('Mac buyers get only the Douyin work attached to the requested recipe revision or draft', async()=>{
  const contentId='7000000000000196001', url='https://www.douyin.com/video/'+contentId;
  const note='https://www.douyin.com/note/7000000000000196002';
  const record={id,kind:'video',url,metadata:{platform:'douyin',contentId,reviewer:'PRIVATE'},textContent:'PRIVATE'};
  const summary={candidateId:id,title:{zh:'白菜'},status:'needs_review',ingredientCount:2,stepCount:1};
  const candidate={platform:'douyin',contentId,kind:'video',url,candidateSummary:summary,author:'PRIVATE',folder:'PRIVATE'};
  const path='/knowledge/recipes/'+id;
  const f=fixture(req=>{
    if(req.url.includes('/items?')) return asJson({items:[candidate],nextCursor:null});
    const old=new URL(req.url).pathname.endsWith('/revisions/1');
    const source=old?record:{...record,kind:'web',url:note,metadata:{platform:'douyin',contentId:note.split('/').at(-1)}};
    return asJson({id,version:old?1:2,recipe:{title:summary.title,sources:[{sourceId:id,evidence:{text:'PRIVATE'}}]},
      media:[{url:'PRIVATE'}],sourceRecords:[source],legacy:'PRIVATE'});
  },{LOCAL_REPOSITORY:{}});
  for (const [uri,expected] of [[path,note],[path+'/revisions/1',url]]) {
    const result=await send(f,'GET',uri,{role:'buyer'});
    assert.equal(result.headers.get('cache-control'),'no-store');
    assert.deepEqual(await result.json(),{id,version:expected===note?2:1,recipe:{title:summary.title},douyinUrl:expected});
    assert.equal((await send(f,'GET',uri,{role:null})).status,401);
  }
  const list=await send(f,'GET','/knowledge/favorites/items?state=needs_review',{role:'buyer'});
  assert.deepEqual(await list.json(),{items:[{candidateSummary:summary,douyinUrl:url}],nextCursor:null});
  assert.equal(f.seen.length,3);
});

test('Mac buyer projection never guesses a work from private, invalid, ambiguous or unlinked sources',async()=>{
  const contentId='7000000000000196001', url='https://www.douyin.com/video/'+contentId;
  const source={id,kind:'video',url,metadata:{platform:'douyin',contentId}};
  const other='7000000000000196002';
  for(const records of [[],[{...source,id:'unlinked'}],[{...source,metadata:{}}],[{...source,kind:'web'}],
    [{id,kind:'video',url:url.replace('/video/','/note/')}],[{id,kind:'text',url}],[{id,kind:'file',url}],
    [{...source,metadata:{platform:'other',contentId}}],[{...source,metadata:{platform:'douyin',contentId:other}}],
    [source,{...source,id:'second',url:url.replace(contentId,other),metadata:{platform:'douyin',contentId:other}}],
    ...['javascript:alert(1)','file:///tmp/private',url+'?token=PRIVATE',url+'#PRIVATE',url+'/more',url+'\n',
      url.replace('www.','www.evil.'),url.replace('.com/','.com@other.invalid/'),url.replace('https:','http:')].map(url=>[{...source,url}])]){
    const f=fixture(()=>asJson({id,version:1,recipe:{title:{zh:'人工'},sources:[{sourceId:id},{sourceId:'second'}]},
      sourceRecords:records,media:[{url}],douyinUrl:url}),{LOCAL_REPOSITORY:{}});
    const result=await send(f,'GET','/knowledge/recipes/'+id,{role:'buyer'});
    assert.deepEqual(await result.json(),{id,version:1,recipe:{title:{zh:'人工'}}});
  }
});

test('Mac buyers see an explicitly attached web or video work, with the same uniqueness rule as favorites', async () => {
  const url='https://www.douyin.com/video/7000000000000196001', note='https://www.douyin.com/note/7000000000000196002';
  const favorite={id,kind:'video',url,metadata:{platform:'douyin',contentId:url.split('/').at(-1)}};
  const manual={id:'manual',kind:'web',url,textContent:'PRIVATE'};
  const video={...manual,kind:'video'};
  const recipe={title:{zh:'白菜'}};
  for (const [records,expected] of [
    [[video],url], [[favorite,video],url], [[favorite,{...video,url:url.slice(0,-1)+'2'}],undefined],
    [[{...video,url:url+'?token=PRIVATE'}],undefined],
    [[manual],url], [[{...manual,url:note}],note], [[favorite,manual],url],
    [[favorite,{...manual,url:note}],undefined], [[{...manual,url:url+'?token=PRIVATE'}],undefined],
    [[favorite,{...manual,id:'unlinked',url:note}],url], [[manual,{id:'other',kind:'web',url:'https://example.org'}],url],
  ]) {
    const f=fixture(()=>asJson({id,version:2,recipe:{...recipe,sources:[{sourceId:id},{sourceId:'manual'},{sourceId:'other'}]},
      sourceRecords:records}),{LOCAL_REPOSITORY:{}});
    const result=await send(f,'GET','/knowledge/recipes/'+id+'/revisions/2',{role:'buyer'});
    assert.deepEqual(await result.json(),{id,version:2,recipe,...(expected?{douyinUrl:expected}:{})});
  }
});

test('a recipe the Mac purchase account creates starts without standard-ingredient bindings (Sol, d62bdb2 finding 3)',async()=>{
  const forged='22222222-2222-4222-8222-222222222222',row1='00000000-0000-4000-8000-0000000000d1',row2='00000000-0000-4000-8000-0000000000d2';
  const f=fixture(async()=>asJson({id,version:1,recipe:{}},201,{'ETag':'"v1"'}),{LOCAL_REPOSITORY:{}});
  const body={title:{zh:'采购新增·葱油拌面'},recipeFormatVersion:'3',ingredients:[{id:row1,name:{zh:'葱'},ingredientId:forged},{id:row2,name:{zh:'面条'}}],steps:[],sources:[],assets:[]};
  const result=await send(f,'POST','/knowledge/recipes',{role:'buyer',headers:{'Idempotency-Key':'buyer-create'},body});
  assert.equal(result.status,201,await result.text());
  const sent=await f.seen.at(-1).json();
  assert.deepEqual(sent.ingredients.map(row=>[row.id,row.name.zh,row.ingredientId]),[[row1,'葱',undefined],[row2,'面条',undefined]],'binding is a chef or admin choice or an adopted rule');
  assert.equal(sent.title.zh,'采购新增·葱油拌面','everything else goes through as written');
  const chef=fixture(async()=>asJson({id,version:1,recipe:{}},201,{'ETag':'"v1"'}),{LOCAL_REPOSITORY:{}});
  await send(chef,'POST','/knowledge/recipes',{role:'chef',headers:{'Idempotency-Key':'chef-create'},body});
  assert.equal((await chef.seen.at(-1).json()).ingredients[0].ingredientId,forged,'a chef may choose a binding when creating');
});

test('ingredient index is chef/admin only, including on Mac, with bounded requests and projected names', async () => {
  const path = '/knowledge/kitchen/ingredient-index';
  const item = { kind: 'candidate', id, version: 'a'.repeat(64), title: { zh: '样例' }, translatedTitle: { en: 'Example' },
    ingredients: [{ name: { zh: '蒜' }, standard: { zh: '大蒜' }, translatedName: { uk: 'Часник' }, state: 'bound' }] };
  const page = { total: 2, nextCursor: 'b'.repeat(64) + '_1', items: [item] };
  const polluted = structuredClone(page);
  polluted.source = 'PRIVATE';
  const dish = polluted.items[0], row = dish.ingredients[0];
  dish.title.notes = dish.translatedTitle.zh = dish.steps = dish.url = 'PRIVATE';
  row.name.rawText = row.standard.alias = row.translatedName.quote = row.ingredientId = row.preparation = 'PRIVATE';
  const f = fixture(async () => asJson(polluted, 200, { 'Content-Disposition': 'PRIVATE' }), { LOCAL_REPOSITORY: {} });
  for (const role of [null, 'buyer']) assert.equal((await send(f, 'GET', path, { role })).status, role ? 403 : 401);
  for (const query of ['q=foo', 'translations=1', 'cursor=X&cursor=X', 'limit=1&limit=1', 'limit=101', 'cursor=invalid']) {
    assert.equal((await send(f, 'GET', path + '?' + query)).status, 400);
  }
  assert.equal(f.seen.length, 0);
  for (const role of ['chef', 'admin']) {
    const response = await send(f, 'GET', path + '?limit=1', { role });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Disposition'), null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), page);
    assert.equal(f.seen.at(-1).url, 'http://127.0.0.1:4390/api/v1/kitchen/ingredient-index?limit=1&translations=1');
  }
});

test('ingredient index fails closed on upstream errors, nested payloads and malformed IDs or cursors', async () => {
  const path = '/knowledge/kitchen/ingredient-index';
  const dish = { kind: 'recipe', id, version: 3, title: { zh: '样例' }, ingredients: [] };
  const valid = { items: [dish], total: 1, nextCursor: null };
  for (const [body, status] of [
    [{ error: { details: 'PRIVATE' } }, 409],
    [{ ...valid, items: [{ ...dish, id: 'PRIVATE' }] }, 200],
    [{ ...valid, items: [{ ...dish, title: { zh: { quote: 'PRIVATE' } } }] }, 200],
    [{ ...valid, items: [{ ...dish, ingredients: [{ name: { zh: '洋葱' }, state: 'PRIVATE' }] }] }, 200],
    [{ ...valid, nextCursor: 'PRIVATE' }, 200],
  ]) {
    const f = fixture(async () => asJson(body, status));
    const response = await send(f, 'GET', path);
    assert.equal(response.status, status === 200 ? 502 : status);
    assert.doesNotMatch(await response.text(), /PRIVATE/);
  }
});

test('ingredient index only accepts a complete versioned lookup and rejects responses for another version', async () => {
  const path = '/knowledge/kitchen/ingredient-index?kind=recipe&id=' + id;
  const dish = { kind: 'recipe', id, version: 3, title: { zh: '样例' }, ingredients: [] };
  const f = fixture(async () => asJson({ items: [dish], total: 1, nextCursor: null }));
  for (const suffix of ['', '&version=0', '&version=3&limit=1', '&version=3&version=3', '&version=bad']) {
    assert.equal((await send(f, 'GET', path + suffix)).status, 400);
  }
  assert.equal(f.seen.length, 0);
  assert.equal((await send(f, 'GET', path + '&version=3')).status, 200);
  assert.equal((await send(f, 'GET', path + '&version=2')).status, 502);
});

test('dish tags stay private on Mac and expose only versioned names, tags and the next page', async () => {
  const cursor = 'b'.repeat(64) + '_1';
  const candidate = { ...tagReceipt, kind: 'candidate', version: 'a'.repeat(64), revision: 0, origin: 'curated',
    title: { zh: '樣例', uk: 'Приклад' }, translatedTitle: { en: 'Example' } };
  const page = { items: [candidate], total: 2, nextCursor: cursor };
  const dirty = structuredClone(page);
  const row = dirty.items[0];
  dirty.batch = row.baseTags = row.source = row.steps = row.title.notes = row.translatedTitle.zh = row.tags.evidence = 'PRIVATE';
  const f = fixture(async req => asJson(req.url.includes('cursor=') ? { items: [tagReceipt], total: 2, nextCursor: null } : dirty,
    200, { 'Content-Disposition': 'PRIVATE', ETag: 'PRIVATE' }), { LOCAL_REPOSITORY: {} });
  for (const role of [null, 'buyer']) {
    for (const method of ['GET', 'PUT']) {
      const denied = await send(f, method, tagPath, { ...(method === 'PUT' ? tagRequest : {}), role });
      assert.equal(denied.status, role ? 403 : 401);
    }
  }
  for (const query of ['q=x', 'kind=recipe', 'translations=1', 'limit=1&limit=2', 'limit=101', 'limit=00',
    'cursor=x', 'cursor=' + cursor + '&cursor=' + cursor, 'cursor=' + 'b'.repeat(64) + '_0']) {
    assert.equal((await send(f, 'GET', tagPath + '?' + query)).status, 400, query);
  }
  assert.equal((await send(f, 'PUT', tagPath + '?limit=1', tagRequest)).status, 400);
  assert.equal((await send(f, 'POST', tagPath, tagRequest)).status, 404);
  assert.equal(f.seen.length, 0);
  const response = await send(f, 'GET', tagPath + '?limit=1');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Content-Disposition'), null);
  assert.equal(response.headers.get('ETag'), null);
  assert.deepEqual(await response.json(), page);
  const next = await send(f, 'GET', tagPath + '?cursor=' + cursor, { role: 'admin' });
  assert.deepEqual(await next.json(), { items: [tagReceipt], total: 2, nextCursor: null });
  assert.deepEqual(f.seen.map(req => req.url), ['limit=1', 'cursor=' + cursor].map(query =>
    'http://127.0.0.1:4390/api/v1/kitchen/dish-tags?' + query + '&translations=1'));
  assert.equal(f.gitCalls, 0);
});

test('dish tags forward only validated edits and resets with the original request key and a narrow receipt', async () => {
  const reset = { kind: 'candidate', id, version: 'a'.repeat(64), revision: 4, baseTags: tagEdit.tags, tags: null };
  for (const [role, body, receipt] of [
    ['admin', tagEdit, tagReceipt],
    ['chef', reset, { ...tagReceipt, kind: reset.kind, version: reset.version, tags: baseTags, revision: 5, origin: 'suggested' }],
  ]) {
    const f = fixture(async () => asJson({ ...receipt, baseTags: 'PRIVATE', rawText: 'PRIVATE', tags: { ...receipt.tags, capture: 'PRIVATE' } },
      200, { 'Idempotency-Replayed': 'true', 'Content-Disposition': 'PRIVATE' }), { LOCAL_REPOSITORY: {} });
    const response = await send(f, 'PUT', tagPath, { role, body, headers: { ...tagRequest.headers, Cookie: 'PRIVATE' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('idempotency-replayed'), 'true');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Content-Disposition'), null);
    assert.deepEqual(await response.json(), receipt);
    assert.equal(f.seen.length, 1);
    const [request] = f.seen;
    assert.equal(request.method, 'PUT');
    assert.equal(request.url, 'http://127.0.0.1:4390/api/v1/kitchen/dish-tags');
    assert.deepEqual(Object.fromEntries(request.headers), { 'content-type': 'application/json', 'idempotency-key': 'tag-edit-first', 'x-kb-client': 'web' });
    assert.deepEqual(await request.json(), body);
    assert.equal(f.gitCalls, 0);
  }
});

test('dish tags reject invalid edit identities, fields and missing keys before reaching the KB', async () => {
  const f = fixture();
  assert.equal((await send(f, 'PUT', tagPath, { body: tagEdit })).status, 400);
  assert.equal((await send(f, 'PUT', tagPath, { body: tagEdit, headers: { ...tagRequest.headers, 'If-Match': '"v2"' } })).status, 400);
  for (const invalid of [
    { kind: 'dish' }, { id: 'wrong' }, { version: '2' }, { version: 0 }, { kind: 'candidate' },
    { kind: 'candidate', version: 'a'.repeat(63) }, { revision: -1 }, { revision: 0.5 }, { revision: Number.MAX_SAFE_INTEGER }, { revision: 2 ** 53 },
    { title: 'PRIVATE' }, { origin: 'chef' }, { tags: undefined }, { tags: {} },
    { baseTags: undefined }, { baseTags: undefined, tags: null }, { baseTags: null }, { baseTags: {} },
    ...[{ methods: Array(17).fill('grill') }, { methods: ['a-b'] }, { heat: '' }, { category: 'a'.repeat(33) },
      { cuisine: 'SECRET' }, { evidence: 'PRIVATE' }].flatMap(fields => [
        { tags: { ...tagEdit.tags, ...fields } }, { baseTags: { ...baseTags, ...fields } },
      ]),
  ]) {
    const response = await send(f, 'PUT', tagPath, { ...tagRequest, body: { ...tagEdit, ...invalid } });
    assert.equal(response.status, 400, JSON.stringify(invalid));
  }
  assert.equal(f.seen.length, 0);
});

test('dish tags never forward malformed rows, mismatched receipts, cursor jumps or private conflict details', async () => {
  const cursor = 'b'.repeat(64) + '_1';
  const page = { items: [tagReceipt], total: 1, nextCursor: null };
  for (const invalid of [
    { total: 0 }, { nextCursor: 'PRIVATE' }, { total: 2, nextCursor: 'b'.repeat(64) + '_2' },
    ...[{ id: 'PRIVATE' }, { kind: 'candidate' }, { version: '2' }, { revision: -1 }, { origin: 'PRIVATE' },
      { title: { zh: { quote: 'PRIVATE' } } }, { translatedTitle: { en: ['PRIVATE'] } }, { tags: null },
      { tags: { ...tagEdit.tags, methods: ['PRIVATE'] } }].map(fields => ({ items: [{ ...tagReceipt, ...fields }] })),
  ]) {
    const f = fixture(async () => asJson({ ...page, ...invalid }));
    const response = await send(f, 'GET', tagPath + '?limit=1');
    assert.equal(response.status, 502, JSON.stringify(invalid));
    assert.doesNotMatch(await response.text(), /PRIVATE/);
  }
  const mixed = fixture(async () => asJson({ ...page, nextCursor: 'c'.repeat(64) + '_2', total: 3 }));
  assert.equal((await send(mixed, 'GET', tagPath + '?limit=1&cursor=' + cursor)).status, 502);
  const pastEnd = fixture(async () => asJson({ ...page, items: [] }));
  assert.equal((await send(pastEnd, 'GET', tagPath + '?cursor=' + cursor)).status, 502);
  for (const invalid of [{ version: 3 }, { revision: 0 }, { id: 'f'.repeat(8) + id.slice(8) }, { origin: 'suggested' },
    { tags: { ...tagEdit.tags, heat: 'none' } }]) {
    const f = fixture(async () => asJson({ ...tagReceipt, ...invalid }));
    assert.equal((await send(f, 'PUT', tagPath, tagRequest)).status, 502);
  }
  for (const code of ['INDEX_CHANGED', 'TAG_REVISION_CONFLICT', 'VERSION_CONFLICT', 'IDEMPOTENCY_KEY_REUSED']) {
    const f = fixture(async () => asJson({ error: { code, message: 'PRIVATE', details: 'PRIVATE' } }, 409));
    const response = code === 'INDEX_CHANGED' ? await send(f, 'GET', tagPath) : await send(f, 'PUT', tagPath, tagRequest);
    assert.equal(response.status, 409);
    const result = await response.json();
    assert.equal(result.error.code, code);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
});

test('dish tag errors retain only known codes with their matching status', async () => {
  for (const [code, status, expected] of [
    ['INVALID_DISH_TAGS', 400, 400], ['INVALID_BODY', 400, 400], ['INVALID_VERSION', 400, 400], ['INVALID_ID', 400, 400],
    ['IDEMPOTENCY_KEY_REQUIRED', 400, 400],
    ['DATABASE_BUSY', 503, 503], ['PERSON_ONLY', 403, 403], ['TAG_REVISION_CONFLICT', 503, 502], ['PRIVATE', 409, 502],
  ]) {
    const f = fixture(async () => asJson({ error: { code, message: 'PRIVATE', details: 'PRIVATE' } }, status));
    const response = await send(f, 'PUT', tagPath, tagRequest);
    assert.equal(response.status, expected, code);
    const result = await response.json();
    assert.equal(result.error.code, expected === 502 ? 'KNOWLEDGE_BAD_RESPONSE' : code);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
});

const companion = process.env.KB_SOURCE_ROOT;
async function localKnowledge(t) {
  const { buildApp } = await import(pathToFileURL(join(companion, 'apps/api/app.mjs')));
  const dataDir = await mkdtemp(join(tmpdir(), 'worker-kb-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  app = await buildApp({ dataDir });
  return fixture(async req => {
    const url = new URL(req.url);
    const answer = await app.inject({ method: req.method, url: url.pathname + url.search,
      headers: { host: url.host, ...Object.fromEntries(req.headers) },
      ...(req.method === 'GET' ? {} : { payload: await req.text() }) });
    return new Response(answer.body, { status: answer.statusCode, headers: answer.headers });
  }, { LOCAL_REPOSITORY: {} });
}

test('a Worker edit and replay against the local KB protect the original recipe and reject a stale tag edit', { skip: !companion }, async t => {
  const f = await localKnowledge(t);
  const created = await send(f, 'POST', '/knowledge/recipes', { headers: { 'Idempotency-Key': 'tag-recipe' },
    body: { title: { zh: '试验菜' }, tags: ['PRIVATE'], ingredients: [], steps: [] } });
  assert.equal(created.status, 201);
  const recipe = await created.json();
  const first = (await (await send(f, 'GET', tagPath)).json()).items[0];
  assert.equal(first.id, recipe.id);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE/);
  const put = (key, { kind, id, version, revision, tags: baseTags }, tags = tagEdit.tags) =>
    send(f, 'PUT', tagPath, { headers: { 'Idempotency-Key': key }, body: { kind, id, version, revision, baseTags, tags } });
  const reclassified = await send(f, 'PUT', '/knowledge/recipes/' + first.id + '/classification', {
    headers: { 'Idempotency-Key': 'reclassify', 'If-Match': '"v1"' }, body: { course: 'soup' },
  });
  assert.equal(reclassified.status, 200);
  const current = (await (await send(f, 'GET', tagPath)).json()).items[0];
  assert.equal(current.version, first.version);
  assert.equal(current.revision, first.revision);
  assert.notDeepEqual(current.tags, first.tags);
  const outdated = await put('outdated', first);
  assert.equal(outdated.status, 409);
  assert.equal((await outdated.json()).error.code, 'TAG_REVISION_CONFLICT');
  const changed = await put('change', current);
  assert.equal(changed.status, 200);
  assert.equal(changed.headers.get('Idempotency-Replayed'), 'false');
  const receipt = await changed.json();
  assert.deepEqual(receipt, { ...current, revision: 1, origin: 'chef', tags: tagEdit.tags });
  const stale = await put('stale', current);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'TAG_REVISION_CONFLICT');
  const reset = await put('reset', receipt, null);
  assert.deepEqual(await reset.json(), { ...current, revision: 2 });
  const replay = await put('change', current);
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
  assert.deepEqual(await replay.json(), receipt);
  const reread = await send(f, 'GET', tagPath);
  assert.deepEqual((await reread.json()).items, [{ ...current, revision: 2 }]);
  const unchanged = await send(f, 'GET', '/knowledge/recipes/' + recipe.id);
  assert.deepEqual((await unchanged.json()).recipe, recipe.recipe);
  assert.equal(f.gitCalls, 0);
});

test('Worker and KB keep chef cuts through buyer edits and retries, and pin the requested revision only', { skip: !companion }, async t => {
  const f = await localKnowledge(t);
  const repo = new FakeRepo();
  repo.commit({ 'README.md': 'base' });
  f.env.LOCAL_REPOSITORY = new GitHubClient({ repo: REPO, branch: 'main', apiBase: API, token: 'fixture', fetch: makeFetch(repo) });
  const cuts = [{ action: 'slice', sizeMm: 1.001 }, { action: 'chunks' }, { action: 'segments', stage: 'after-cooking' }];
  const created = await send(f, 'POST', '/knowledge/recipes', { headers: { 'Idempotency-Key': 'create' }, body: {
    recipeFormatVersion: '3', title: { zh: '试验菜' }, steps: [{ id: crypto.randomUUID(), text: { zh: '依次加入' } }],
    ingredients: cuts.map((_, i) => ({ id: crypto.randomUUID(), name: { zh: '胡萝卜' }, rawText: '原文' + i })),
  } });
  assert.equal(created.status, 201);
  const { id, recipe } = await created.json();
  const path = '/knowledge/recipes/' + id;
  const edit = (role, version, key, body) => send(f, 'PUT', path, { role, body,
    headers: { 'If-Match': '"v' + version + '"', 'Idempotency-Key': key } });
  const selected = structuredClone(recipe);
  selected.ingredients.forEach((row, i) => { row.prepCut = cuts[i]; });
  assert.equal((await edit('chef', 1, 'select', selected)).status, 200);
  assert.equal((await edit('chef', 2, 'drop', recipe)).status, 409);
  const buyerView = (await (await send(f, 'GET', path, { role: 'buyer' })).json()).recipe;
  assert.doesNotMatch(JSON.stringify(buyerView), /rawText|prepCut/);
  buyerView.ingredients.reverse();
  const moved = await edit('buyer', 2, 'move', buyerView);
  assert.equal(moved.status, 200);
  const expected = structuredClone(selected);
  expected.ingredients.reverse();
  assert.deepEqual((await (await send(f, 'GET', path)).json()).recipe, expected);
  const clear = structuredClone(expected);
  clear.ingredients[1].prepCut = null;
  assert.equal((await edit('admin', 3, 'clear', clear)).status, 200);
  const replay = await edit('buyer', 2, 'move', buyerView);
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
  assert.equal(await replay.text(), await moved.text());
  assert.equal((await edit('buyer', 2, 'stale', buyerView)).status, 409);
  for (const version of [3, 4]) {
    const pinned = await send(f, 'POST', '/knowledge-materializations/recipes/' + id, { body: { recipeVersion: version } });
    assert.equal(pinned.status, 200, await pinned.clone().text());
    const dish = JSON.parse(repo.fileText('data/dishes/' + (await pinned.json()).dishRef + '.json'));
    assert.deepEqual(dish.components.map(row => row.prepCut), [cuts[2], version === 3 ? cuts[1] : undefined, cuts[0]]);
    assert.deepEqual(dish.components.map(row => row.knowledgeIngredientId), expected.ingredients.map(row => row.id));
    assert.ok(dish.components.every(row => !row.qty && !row.prep));
  }
});

test('Mac buyer reorders rows and retains private recipe cuts only on the same unchanged ingredient', async () => {
  const first = '00000000-0000-4000-8000-000000000001', second = '00000000-0000-4000-8000-000000000002';
  const standard = '00000000-0000-4000-8000-000000000003';
  const a = { id: first, name: { zh: '洋葱', uk: 'Цибуля' }, ingredientId: standard };
  const b = { id: second, name: { zh: '洋葱' }, ingredientId: standard };
  const prepCut = { action: 'rings', sizeMm: 3, stage: 'chef-only' };
  const recipe = { recipeFormatVersion: '3', title: { zh: '洋葱' }, ingredients: [{ ...a, prepCut }, b], steps: [], sources: [], assets: [] };
  const f = fixture(async () => asJson({ id, version: 2, recipe }, 200, { ETag: '"v2"' }), { LOCAL_REPOSITORY: {} });
  const buyer = { role: 'buyer', headers: { 'If-Match': '"v2"', 'Idempotency-Key': 'buyer-save' } };
  const path = '/knowledge/recipes/' + id;
  for (const url of [path, path + '/revisions/2']) {
    const response = await send(f, 'GET', url, buyer);
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /prepCut|chef-only/);
  }
  const moved = { ...recipe, ingredients: [b, { ...a, name: { uk: 'Цибуля', zh: '洋葱' }, originalAmount: '半个' }] };
  for (let i = 0; i < 2; i++) {
    const response = await send(f, 'PUT', path, { ...buyer, body: moved });
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /prepCut/);
    const sent = await f.seen.at(-1).json();
    assert.deepEqual(sent.ingredients, [b, { ...a, originalAmount: '半个', prepCut }]);
    assert.match(f.seen.at(-2).url, /revisions\/2$/);
  }
  for (const ingredients of [[{ ...a, name: { zh: '黄瓜' } }, b], [{ ...a, ingredientId: first }, b],
    [{ ...a, id: standard }, b], [a, a], [b], [], undefined]) {
    const rejected = await send(f, 'PUT', path, { ...buyer, body: { ...recipe, ingredients } });
    assert.equal(rejected.status, 403, JSON.stringify(ingredients));
  }
  assert.equal(f.seen.filter(r => r.method === 'PUT').length, 2);
  for (const ingredients of [[{ ...a, prepCut: { action: 'bad' } }], [{ ...a, prepCut }, a]]) {
    const broken = fixture(async () => asJson({ id, version: 2, recipe: { ...recipe, ingredients } }), { LOCAL_REPOSITORY: {} });
    const response = await send(broken, 'PUT', path, { ...buyer, body: moved });
    assert.equal(response.status, 502, JSON.stringify(ingredients));
    assert.deepEqual(broken.seen.map(request => request.method), ['GET']);
  }
});

test('Mac buyer cannot set or clear cuts through recipe creation or replacement, while chef and admin keep their writes', async () => {
  const row = { id: '00000000-0000-4000-8000-000000000001', name: { zh: '洋葱' } };
  const recipe = { recipeFormatVersion: '3', title: row.name, ingredients: [row], sources: [], assets: [] };
  const f = fixture(async () => asJson({ id, version: 1, recipe }), { LOCAL_REPOSITORY: {} });
  for (const [method, url] of [['POST', '/knowledge/recipes'], ['PUT', '/knowledge/recipes/' + id]]) {
    const headers = { 'Idempotency-Key': 'edit', ...(method === 'PUT' ? { 'If-Match': '"v1"' } : {}) };
    for (const prepCut of [{ action: 'rings' }, null]) {
      const body = { ...recipe, ingredients: [{ ...row, prepCut }] };
      const before = f.seen.length;
      assert.equal((await send(f, method, url, { role: 'buyer', headers, body })).status, 403);
      assert.equal(f.seen.length, before, 'denied before forwarding');
      if (method === 'POST' && prepCut === null) continue;
      for (const role of ['chef', 'admin']) {
        assert.equal((await send(f, method, url, { role, headers, body })).status, 200);
        assert.deepEqual(await f.seen.at(-1).json(), body);
      }
    }
  }
});
