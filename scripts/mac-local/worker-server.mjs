/**
 * 在 Mac 上用 Node 跑真正的 Worker（packages/worker/dist，和 `pnpm -C packages/worker test` 用的是同一份），#196。
 *
 * 只做 HTTP 适配，鉴权、权限、限流、路径白名单、写 GitHub 全由 Worker 自己做：
 * - 只监听 127.0.0.1；Host 必须是 127.0.0.1:<端口>（挡 DNS 重绑定）；
 * - 带 Origin 的请求只认本机网页那一个来源；不带 Origin 的（curl）照常交给 Worker 鉴权；
 * - 只转发 Worker 用到的请求头，请求体最多 8 MiB + 64 KiB（知识库上传的上限），具体上限 Worker 再按路由卡；
 * - 日志是 Worker 自己的 {time, role, endpoint, status}，这里不记请求体、不记令牌。
 *
 * 单独跑：node scripts/mac-local/worker-server.mjs [--config <文件>]（平时由 start.mjs 起）。
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { forwardHeaders } from '../remote-test/http-adapter.mjs';
import { DEFAULT_CONFIG, REPO_ROOT, loadConfig } from './config.mjs';

export const WORKER_DIST = join(REPO_ROOT, 'packages/worker/dist/index.js');
export const MAX_BODY = 8 * 1024 * 1024 + 64 * 1024;

const refuse = (res, status, code, message) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ ok: false, errors: [{ path: '', code, message }] }));
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) { req.resume(); return null; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 返回还没 listen 的 http.Server。worker 是 dist/index.js 的 default export，env 来自 validateConfig。 */
export function createWorkerServer({ worker, env, port, originals, folder }) {
  const host = `127.0.0.1:${port}`;
  const origin = env.ALLOWED_ORIGIN;
  return createServer(async (req, res) => {
    try {
      if (req.headers.host !== host) return refuse(res, 403, 'forbidden', '只能用 127.0.0.1 访问本机 Worker');
      if (req.headers.origin !== undefined && req.headers.origin !== origin) return refuse(res, 403, 'forbidden', '这个网页来源不能用本机 Worker');
      // Session capabilities and the local plan picker share the Worker authorization policy.
      if (env.LOCAL_REPOSITORY && req.method === 'GET' && (req.url === '/local/capabilities' || req.url === '/local/plans')) {
        const {resolveRole, isAllowed} = await import('../../packages/worker/dist/auth.js');
        const role = await resolveRole(env, req.headers.authorization ?? null);
        res.setHeader('Access-Control-Allow-Origin', origin);
        if (!role) return refuse(res, 401, 'unauthorized', '请重新打开登录链接');
        const canManageKitchen = ['GET /knowledge/recipes', 'POST /plan/:planId', 'POST /publish']
          .every(endpoint => isAllowed(endpoint, role, env));
        const canAccessFavorites = isAllowed('GET /knowledge/favorites/items/:id/captures', role, env);
        // 实做记录只给师傅和管理员（ADR-0013 §5）：本机团队绑定对采购的放宽不适用于它，所以单给一个标志。
        const canRecordCooking = isAllowed('GET /cooking-logs', role, env);
        const canAssignPrep = isAllowed('POST /prep-boards/:planId', role, env);
        if (req.url === '/local/plans' && !canManageKitchen) return refuse(res,403,'forbidden','无法读取团队菜单');
        const result = req.url === '/local/plans'
          ? await (await import('./team-plans.mjs')).teamPlans(env.LOCAL_REPOSITORY)
          : {canManageKitchen,canAccessFavorites,canRecordCooking,canAssignPrep};
        res.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
        res.end(JSON.stringify(result));
        return;
      }
      const processing=folder && req.url==='/knowledge/favorites/processing' && ['GET','POST'].includes(req.method);
      const gallery=folder && req.method==='GET' && /^\/knowledge\/favorites\/gallery\/(\d{1,24})\/([1-9]\d{0,3})$/.exec(req.url);
      if (processing || gallery) {
        const { resolveRole } = await import('../../packages/worker/dist/auth.js');
        const role = await resolveRole(env, req.headers.authorization ?? null);
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Cache-Control', 'no-store');
        if (!role || (role !== 'admin' && (role !== 'chef' || req.method !== 'GET'))) {
          return refuse(res, role ? 403 : 401, 'forbidden', '厨师和管理员可查看原图和进度，管理员可启动解析');
        }
        if (gallery) {
          const page=await folder.galleryPage(gallery[1],Number(gallery[2]));
          if (!page) return refuse(res,404,'not_found','本机未找到这页原图');
          res.writeHead(200,{'Content-Type':page.mime,'Content-Length':page.bytes.length,
            'X-Content-Type-Options':'nosniff','X-Gallery-Pages':page.total,'Access-Control-Expose-Headers':'X-Gallery-Pages'});
          res.end(page.bytes);
          return;
        }
        const result = await (req.method === 'POST' ? folder.start() : folder.status());
        res.writeHead(req.method === 'POST' ? 202 : 200, {'Content-Type':'application/json; charset=utf-8'});
        res.end(JSON.stringify({...result, canStart:role === 'admin'}));
        return;
      }
      const movie = originals && ['GET','HEAD'].includes(req.method) && /^\/knowledge\/favorites\/originals\/([a-f0-9]{64})$/.exec(req.url);
      if (movie) {
        const { resolveRole } = await import('../../packages/worker/dist/auth.js');
        const { serveOriginal } = await import('./source-video.mjs');
        const role = await resolveRole(env, req.headers.authorization ?? null);
        return await serveOriginal(req,res,originals,movie[1],role,origin);
      }
      const body = ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? Buffer.alloc(0) : await readBody(req);
      if (body === null) return refuse(res, 413, 'too_large', '请求太大了');
      const headers = new Headers();
      for (const name of forwardHeaders) if (typeof req.headers[name] === 'string') headers.set(name, req.headers[name]);
      const request = new Request(`http://${host}${req.url}`, { method: req.method, headers, body: body.length ? body : undefined });
      const response = await worker.fetch(request, env);
      const bytes = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(bytes);
    } catch (error) {
      // 不打印请求，只记出错的类别。
      console.error(JSON.stringify({ time: new Date().toISOString(), event: 'adapter_error', name: error?.name ?? 'Error' }));
      if (!res.headersSent) refuse(res, 500, 'upstream_error', '本机 Worker 出错了，看启动窗口的日志');
      else res.destroy();
    }
  });
}

export async function startWorkerServer({ config, workerPath = WORKER_DIST }) {
  const worker = (await import(pathToFileURL(workerPath).href)).default;
  const env = { ...config.workerEnv };
  if (config.localStore) {
    const { LocalRepository } = await import('./local-repository.mjs');
    env.LOCAL_REPOSITORY = new LocalRepository(config.localStore, config.web.origin);
  }
  const folder = config.localStore ? (await import('./folder-job.mjs')).folderJob(config) : undefined;
  const server = createWorkerServer({worker, env, port:config.ports.worker, folder,
    originals:config.localStore && join(config.localStore,'originals')});
  server.requestTimeout = 180_000; // 发布要等 Actions 认领 run，最长 PUBLISH_CLAIM_TIMEOUT_MS。
  server.headersTimeout = 15_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.ports.worker, '127.0.0.1', resolve);
  });
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const at = process.argv.indexOf('--config');
  const file = at > 0 ? process.argv[at + 1] : DEFAULT_CONFIG;
  const { errors, config } = loadConfig(file, {local:process.argv.includes('--local')});
  if (errors.length) {
    for (const line of errors) console.error(`✗ ${line}`);
    process.exit(2);
  }
  const server = await startWorkerServer({ config }).catch(error => {
    console.error(error?.code === 'EADDRINUSE' ? `✗ ${config.ports.worker} 端口已被占用` : `✗ Worker 起不来：${error?.message}`);
    process.exit(1);
  });
  console.log(JSON.stringify({ event: 'ready', service: 'worker', port: config.ports.worker }));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
    // 浏览器的长连接会让 close 一直等；正在发布的请求最多再给 5 秒。
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
