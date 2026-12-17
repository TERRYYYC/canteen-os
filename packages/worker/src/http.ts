/**
 * CORS、统一响应形状、统一错误。
 *
 * CORS 逐字照 ADR-0007 §1 / 契约 §1.0：
 *   Access-Control-Allow-Origin: https://terryyyc.github.io   （逐字，不用通配符）
 *   Vary: Origin
 *   允许 Authorization 头；预检缓存 600 秒；**不开 Allow-Credentials**（不使用 cookie）。
 */
import type { ErrorCode, FieldError } from "./types.js";

export const DEFAULT_ALLOWED_ORIGIN = "https://terryyyc.github.io";

/** 预检允许的请求头。If-Match 是乐观锁（契约 §3.2），X-Image-* 是 POST /image 的元数据（§9.1）。 */
export const ALLOWED_HEADERS = [
  "Authorization",
  "Content-Type",
  "If-Match",
  "Idempotency-Key",
  "If-None-Match",
  "X-Image-License",
  "X-Image-Author",
  "X-Image-Source-Url",
  "X-Image-Name",
].join(", ");

export function corsHeaders(allowedOrigin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    Vary: "Origin",
    "Access-Control-Expose-Headers": "X-Source-Revision, ETag, Idempotency-Replayed, Retry-After",
  };
}

export function preflightResponse(allowedOrigin: string): Response {
  return new Response(null, {
    status: 200,
    headers: {
      ...corsHeaders(allowedOrigin),
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": ALLOWED_HEADERS,
      "Access-Control-Max-Age": "600",
    },
  });
}

export function jsonResponse(
  body: unknown,
  status: number,
  allowedOrigin: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(allowedOrigin),
      ...extraHeaders,
    },
  });
}

/**
 * 端点抛这个，路由统一转成 `{ ok:false, errors:[…] }`。
 * 契约 §1.8：errors[].path 是 JSON Pointer，message 前端**原样显示**，不二次编造。
 */
export class HttpError extends Error {
  readonly status: number;
  readonly errors: FieldError[];
  readonly headers: Record<string, string>;

  constructor(status: number, errors: FieldError[], headers: Record<string, string> = {}) {
    super(errors[0]?.message ?? `HTTP ${status}`);
    this.name = "HttpError";
    this.status = status;
    this.errors = errors;
    this.headers = headers;
  }
}

/** Only this conflict carries a machine-readable list of rows needing review. */
export class ReviewRequiredError extends HttpError {
  readonly reviewRequired: string[];
  constructor(ids: string[]) {
    super(409, [{ path: '/items', code: 'review_required', message: '请先保存复核结果，再确认本次判断' }]);
    this.reviewRequired = [...new Set(ids)].sort((a, b) => a.localeCompare(b, 'en'));
  }
}

/** 契约 §1.8 的中文提示语（D-02）。前端原样显示。 */
const MESSAGES: Record<ErrorCode, string> = {
  review_required: "请先保存复核结果，再确认本次判断",
  unresolved_reference: "这个材料的资料不可用，暂时不能确认",
  invalid_selection: "清单范围或候选内容不正确",
  invalid_precondition: "保存条件格式不正确",
  precondition_required: "新建或更新必须提供保存条件",
  invalid_revision: "版本必须是完整的小写提交 SHA",
  revision_unavailable: "这个版本不在受控分支历史中",
  basis_unavailable: "清单的来源版本不可用",
  invalid_source: "已存资料格式不合法",
  format_downgrade: "不能删除或降级已升级的资料",
  asset_unavailable: "同版图片不可用",
  external_asset_unpinned: "外部图片未保留同版字节",
  bad_id: "名称只能用小写字母、数字和短横线",
  bad_path: "这个位置不允许写入",
  bad_json: "数据没发全，重试一次",
  bad_image: "这张图片打不开，换一张再试",
  unauthorized: "链接失效了，找 Terry 要新的",
  forbidden: "你这条链接不能做这件事",
  not_found: "没找到这个版本",
  conflict: "有人刚改过，刷新后重试",
  too_large: "照片太大了，从后台页面正常上传",
  rate_limited: "操作太频繁，等几分钟再试",
  upstream_error: "GitHub 那边出问题了，先看看 PAT 是不是到期了",
  dispatch_unavailable: "发布功能暂时关着",
  not_configured: "这项功能还没配好，找 Terry",
  quantity_source_required: "份数按每份记的菜，每个用量都要写明出处",
  rule_reference_invalid: "按师傅规则填的值没有对上规则表",
  recipe_unknowns_unclassified: "这一版有还没分类的「视频里没说清」条目，分完类再排进菜单",
  recipe_unknowns_misplaced: "「视频里没说清」的条目指向这一版里没有的步骤或材料，改好存成新版本再排进菜单",
  recipe_unknowns_conflicting: "同一处有几件要提前做的事，请在知识库里把它们分别指到要做的那样材料上，再存成新版本",
  stale_template: "清单已经更新，请重新导出模板再预览",
  row_changed: "这一行被拆分或合并过，请重新导出模板",
  request_mismatch: "这个请求编号保存过别的内容，请重新预览后再确认",
  reference_stale: "换了资料版本，本次参考量不沿用；请重新口述或填写",
  fixed_snapshot_unverifiable: "这一版菜谱已经排进过菜单，但核实不了当时用的食材或技法，不能再次固定",
  snapshot_changed: "这一版要固定的内容和核对时不同，没有写入",
  recipe_archived: "这道菜所属的菜谱已归档，不能新排进计划，计划没有保存",
  recipe_archive_unreadable: "现在读不到这道菜所属菜谱是否已归档，计划没有保存",
};

const STATUS: Record<ErrorCode, number> = {
  review_required: 409, unresolved_reference: 422,
  invalid_selection: 400,
  invalid_precondition: 400, precondition_required: 428, invalid_revision: 400,
  revision_unavailable: 422, basis_unavailable: 422, invalid_source: 422,
  format_downgrade: 409, asset_unavailable: 422, external_asset_unpinned: 422,
  bad_id: 400,
  bad_path: 400,
  bad_json: 400,
  bad_image: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  too_large: 413,
  rate_limited: 429,
  upstream_error: 502,
  dispatch_unavailable: 503,
  not_configured: 503,
  quantity_source_required: 422,
  rule_reference_invalid: 422,
  recipe_unknowns_unclassified: 422,
  recipe_unknowns_misplaced: 422,
  recipe_unknowns_conflicting: 422,
  stale_template: 409, row_changed: 409, request_mismatch: 409, reference_stale: 409,
  fixed_snapshot_unverifiable: 409,
  snapshot_changed: 409,
  // A plan refused before writing for a new row's recipe: a definite 4xx, never a conflict or an unknown outcome.
  recipe_archived: 422,
  recipe_archive_unreadable: 422,
};

export function fail(
  code: ErrorCode,
  opts: { path?: string; message?: string; headers?: Record<string, string> } = {},
): HttpError {
  return new HttpError(
    STATUS[code],
    [{ path: opts.path ?? "", code, message: opts.message ?? MESSAGES[code] }],
    opts.headers ?? {},
  );
}

/** 一句话的中英乌三语。 */
export type Words = { zh: string; en: string; uk: string };

/**
 * 写入前的拒绝：每条带中文 message 和三语 messages。detail 是具体值（如规则 id），按 #113 的习惯拼在冒号后面。
 */
export function refusal(code: ErrorCode, items: { path: string; words: Words; detail?: string }[]): HttpError {
  const join = (text: string, sep: string, detail?: string) => (detail ? `${text}${sep}${detail}` : text);
  return new HttpError(STATUS[code], items.map(({ path, words, detail }) => ({
    path, code, message: join(words.zh, "：", detail),
    messages: { zh: join(words.zh, "：", detail), en: join(words.en, ": ", detail), uk: join(words.uk, ": ", detail) },
  })));
}

/** ajv 校验失败：一次可能有多条，逐条给前端标黄。 */
export function validationFailure(errors: FieldError[]): HttpError {
  return new HttpError(400, errors);
}
