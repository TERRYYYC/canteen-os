import type { Ctx } from "../context.js";
import { INDEX_CURSOR, UUID } from "./kitchen-index.js";
import { INDEX_ENDPOINT, ingredientPage, validIndexTarget } from "./ingredient-index.js";
import { READ_DISH_TAGS, WRITE_DISH_TAGS, dishTagEdit, dishTagResponse } from "./dish-tags.js";
import { BodyTooLarge, boundedBytes } from "../bounded-body.js";
import { fail, HttpError } from "../http.js";
import { restorePrivateFields, teamView, validateTeamRequest, withoutBindings } from "./local-team-knowledge.js";

const RESPONSE_MAX_BYTES = 16 * 1024 * 1024;
const FORWARD_RESPONSE_HEADERS = ["Content-Type", "ETag", "Idempotency-Replayed", "Retry-After", "Content-Disposition"];

function projected(value: unknown, status = 200, replayed?: string | null): Response {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (replayed === "true" || replayed === "false") headers.set("Idempotency-Replayed", replayed);
  return new Response(JSON.stringify(value), { status, headers });
}
function error(status: number, code: string, message: string): Response {
  return projected({ error: { code, message } }, status);
}

function targetPath(ctx: Ctx): string {
  for (const [key, value] of Object.entries(ctx.params)) {
    if (key === "id" && !UUID.test(value)) throw fail("bad_id", { message: "菜谱和素材 ID 必须是小写 UUID" });
    if (key === "version" && (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))) throw fail("bad_path", { message: "历史版本必须是正整数" });
  }
  const template = ctx.endpoint.slice(ctx.request.method.length + 1);
  const canonical = template.replace(/:([a-z]+)/g, (_match, key: string) => ctx.params[key] ?? "");
  if (canonical !== ctx.url.pathname) throw fail("bad_path", { message: "知识库接口路径不正确" });
  const sourceIllustrations = ctx.endpoint === "GET /knowledge/recipes/:id/source-illustrations";
  const allowed = ctx.request.method !== "GET" ? new Map<string, number>()
    : canonical === "/knowledge/recipes" ? new Map([["q", 200], ["tag", 100], ["cursor", 2000], ["limit", 3]])
      : sourceIllustrations ? new Map([["version", 16]])
      : canonical === "/knowledge/favorites/items" ? new Map([["folder", 200], ["state", 40], ["q", 200], ["scope", 6], ["cursor", 1000], ["limit", 3]])
      : canonical === "/knowledge/kitchen/catalog" ? new Map([["cursor", 1000], ["limit", 3]])
      : ctx.endpoint === INDEX_ENDPOINT ? new Map([["cursor", 74], ["limit", 3], ["kind", 9], ["id", 36], ["version", 64]])
      : ctx.endpoint === READ_DISH_TAGS ? new Map([["cursor", 74], ["limit", 3]])
      : ctx.endpoint === "GET /knowledge/recipes/:id/revisions/:version/eligibility" ? new Map([["fingerprint", 64]])
      : ["/knowledge/ingredients", "/knowledge/techniques"].includes(canonical)
        ? new Map([["q", 200], ["cursor", 1000], ["limit", 3]]) : new Map<string, number>();
  const seen = new Set<string>();
  ctx.url.searchParams.forEach((value, key) => {
    const max = allowed.get(key);
    if (max === undefined || seen.has(key) || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw fail("bad_path", { message: "知识库查询参数不正确" });
    if (key === "cursor" && (ctx.endpoint === INDEX_ENDPOINT || ctx.endpoint === READ_DISH_TAGS) && !INDEX_CURSOR.test(value)) throw fail("bad_path", { message: "分页游标格式不正确" });
    if (key === "limit" && (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > 100)) throw fail("bad_path", { message: "每页数量必须为 1 到 100" });
    if (key === "version" && ctx.endpoint !== INDEX_ENDPOINT && (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))) throw fail("bad_path", { message: "菜谱版本必须是正整数" });
    seen.add(key);
  });
  if (ctx.endpoint === INDEX_ENDPOINT && !validIndexTarget(ctx.url.searchParams)) throw fail("bad_path", { message: "请指定菜谱或候选的准确版本" });
  if (sourceIllustrations && !seen.has("version")) throw fail("bad_path", { message: "必须指定固定菜谱版本" });
  return `/api/v1${canonical.slice("/knowledge".length)}`;
}

// ADR-0013 §3/§6: pages read machine translations beside the document; the KB adds them only on request. The Worker
// asks for them here, for display reads only; callers cannot. The fixer (knowledge-materializations.ts) reads without
// them, so a translation never enters a snapshot hash, and write receipts stay byte-identical.
const TRANSLATED_READS = new Set([
  INDEX_ENDPOINT, READ_DISH_TAGS,
  "GET /knowledge/recipes", "GET /knowledge/recipes/:id", "GET /knowledge/recipes/:id/revisions/:version",
  "GET /knowledge/favorites/items", "GET /knowledge/favorites/candidates/:id",
  "GET /knowledge/ingredients/:id", "GET /knowledge/ingredients/:id/revisions/:version",
]);
function targetQuery(ctx: Ctx, team: boolean): string {
  const query = new URLSearchParams(ctx.url.searchParams);
  if (TRANSLATED_READS.has(ctx.endpoint)) query.set("translations", "1");
  // A restricted team member's recipe search covers only the fields its view shows (ADR-0013 §6), never rawText.
  if (team && ctx.endpoint === "GET /knowledge/favorites/items" && query.get("scope") === "recipe") query.set("scope", "visible");
  return query.size ? `?${query.toString()}` : "";
}

function requestHeaders(ctx: Ctx): Headers {
  // Deliberately do not clone incoming headers: in particular no old Bearer,
  // Cookie, Origin, Host, X-Forwarded-* or caller-controlled X-KB-Client.
  const headers = new Headers({ "X-KB-Client": "web" });
  if (ctx.request.method === "GET") return headers;
  const contentType = ctx.request.headers.get("Content-Type") ?? "";
  if (ctx.endpoint === "POST /knowledge/assets/upload") {
    if (!/^multipart\/form-data;\s*boundary=(?:"[0-9A-Za-z'()+_,./:=? -]{1,70}"|[0-9A-Za-z'()+_,./:=?-]{1,70})$/i.test(contentType)) {
      throw fail("bad_image", { message: "图片上传需要有效的 multipart boundary" });
    }
  } else if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(contentType)) {
    throw fail("bad_json", { message: "知识库资料需要 application/json" });
  }
  headers.set("Content-Type", contentType);
  for (const key of ["If-Match", "Idempotency-Key"]) {
    const value = ctx.request.headers.get(key);
    if (value !== null) {
      if (value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw fail("invalid_precondition");
      headers.set(key, value);
    }
  }
  return headers;
}

export async function handleKnowledge(ctx: Ctx): Promise<Response> {
  const path = targetPath(ctx);
  const headers = requestHeaders(ctx);
  let tagEdit: ReturnType<typeof dishTagEdit> | undefined;
  if (ctx.endpoint === WRITE_DISH_TAGS) {
    if (!headers.get("Idempotency-Key")) return error(400, "IDEMPOTENCY_KEY_REQUIRED", "修改菜品标签需要请求编号");
    if (headers.has("If-Match")) throw fail("invalid_precondition");
    try { tagEdit = dishTagEdit(ctx.body); }
    catch { return error(400, "INVALID_DISH_TAGS", "请检查菜品版本和标签"); }
  }
  const teamRecipe = ctx.env.LOCAL_REPOSITORY && ctx.role === "buyer" &&
    (ctx.url.pathname.startsWith("/knowledge/recipes") || ctx.url.pathname.startsWith("/knowledge/favorites"));
  if (teamRecipe) validateTeamRequest(ctx);
  // Literal loopback addresses only, with explicit deployment/recovery/test ports.
  // No credentials, path prefix, query, fragment, hostname resolution or redirect.
  const configured = ctx.env.KNOWLEDGE_BASE_URL;
  if (typeof configured !== "string" || !/^http:\/\/127\.0\.0\.1:(?:4390|4391|4392)\/?$/.test(configured)) {
    return error(503, "KNOWLEDGE_NOT_CONFIGURED", "菜谱知识库尚未连接，请联系管理员");
  }
  const timeout = ctx.env.KNOWLEDGE_TIMEOUT_MS === undefined ? 10000 : Number(ctx.env.KNOWLEDGE_TIMEOUT_MS);
  if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 30000) return error(503, "KNOWLEDGE_NOT_CONFIGURED", "菜谱知识库连接配置不正确");
  const controller = new AbortController();
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; controller.abort(); reject(new Error("knowledge timeout")); }, timeout);
  });
  try {
    const operation = async (): Promise<Response> => {
      // __fetch belongs exclusively to the modeled GitHub API, never this service.
      const send = ctx.env.__knowledgeFetch ?? fetch;
      const base = configured.replace(/\/$/, "") + path;
      const url = base + targetQuery(ctx, Boolean(teamRecipe));
      let body: BodyInit = tagEdit ? JSON.stringify(tagEdit) : new Uint8Array(ctx.rawBody ?? []).buffer;
      if (teamRecipe && ctx.endpoint === "PUT /knowledge/recipes/:id") {
        const match = headers.get("If-Match");
        if (!match) throw fail("precondition_required");
        const version = Number(match.slice(2,-1));
        if (!/^"v[1-9][0-9]*"$/.test(match) || !Number.isSafeInteger(version)) throw fail("invalid_precondition");
        // The editor's immutable baseline, read exactly as stored (no sidecar).
        const previous = await send(`${base}/revisions/${version}`, {
          method:"GET", headers:{"X-KB-Client":"web"}, redirect:"manual", signal:controller.signal,
        });
        if (previous.status !== 200 || !/^application\/json(?:;|$)/i.test(previous.headers.get("Content-Type") ?? "")) {
          void previous.body?.cancel().catch(() => {});
          throw fail(previous.status === 404 ? "not_found" : "upstream_error");
        }
        const snapshot = await boundedBytes(previous.body, RESPONSE_MAX_BYTES, controller.signal);
        body = restorePrivateFields(ctx, JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(snapshot)), version);
      } else if (teamRecipe && ctx.endpoint === "POST /knowledge/recipes") body = withoutBindings(ctx);
      const upstream = await send(url, {
        method: ctx.request.method, headers, redirect: "manual", signal: controller.signal,
        ...(ctx.request.method === "GET" ? {} : { body }),
      });
      if (upstream.status < 200 || upstream.status >= 600 || (upstream.status >= 300 && upstream.status < 400)) {
        void upstream.body?.cancel().catch(() => {});
        return error(502, "KNOWLEDGE_BAD_RESPONSE", "菜谱知识库返回了无法识别的响应，请保留输入后重试");
      }
      if (ctx.endpoint === INDEX_ENDPOINT && upstream.status !== 200) {
        void upstream.body?.cancel().catch(() => {});
        if (upstream.status === 409) return error(409, "INDEX_CHANGED", "菜谱库已更新，请重新读取食材索引");
        if (upstream.status === 400) return error(400, "INVALID_QUERY", "请重新读取食材索引");
        return error(502, "KNOWLEDGE_BAD_RESPONSE", "无法读取食材索引");
      }
      const bytes = await boundedBytes(upstream.body, RESPONSE_MAX_BYTES, controller.signal);
      const contentType = upstream.headers.get("Content-Type") ?? "";
      const isImage = ctx.endpoint === "GET /knowledge/assets/:id/content" && upstream.ok;
      if (isImage ? !/^image\/(?:png|jpeg|webp)(?:;|$)/i.test(contentType) : !/^application\/json(?:;|$)/i.test(contentType)) {
        return error(502, "KNOWLEDGE_BAD_RESPONSE", "菜谱知识库返回了无法识别的响应，请保留输入后重试");
      }
      let responseBody: BodyInit = new Uint8Array(bytes).buffer;
      if (!isImage) {
        try {
          const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
          if (ctx.endpoint === INDEX_ENDPOINT) return projected(ingredientPage(value, ctx.url.searchParams));
          if (ctx.endpoint === READ_DISH_TAGS || tagEdit) {
            return projected(dishTagResponse(value, upstream.status, ctx.url.searchParams, tagEdit), upstream.status,
              tagEdit ? upstream.headers.get("Idempotency-Replayed") : undefined);
          }
          if (teamRecipe) responseBody = JSON.stringify(teamView(ctx.endpoint, value, upstream.ok));
        }
        catch { return error(502, "KNOWLEDGE_BAD_RESPONSE", "菜谱知识库返回了不完整资料，请保留输入后重试"); }
      }
      const responseHeaders = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      for (const key of FORWARD_RESPONSE_HEADERS) {
        const value = upstream.headers.get(key);
        if (value !== null) responseHeaders.set(key, value);
      }
      return new Response(responseBody, { status: upstream.status, headers: responseHeaders });
    };
    return await Promise.race([operation(), deadline]);
  } catch (cause) {
    if (cause instanceof HttpError) throw cause;
    if (expired) return error(504, "KNOWLEDGE_TIMEOUT", "菜谱知识库连接超时，请保留输入后重试");
    if (cause instanceof BodyTooLarge) return error(502, "KNOWLEDGE_BAD_RESPONSE", "菜谱知识库响应过大，请联系管理员");
    return error(502, "KNOWLEDGE_UNAVAILABLE", "暂时无法连接菜谱知识库，请保留输入后重试");
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
