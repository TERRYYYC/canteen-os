/**
 * 四个写入端点（契约 §1.1 / §1.2 / §1.3 + 2026-09-08 决议追加第 2 条）：
 *
 *   POST /plan/:planId      → data/menu-plans/<planId>.json
 *   POST /ingredient/:id    → data/ingredients/<id>.json      （D-01：路径带 :id，不动 schema）
 *   POST /dish/:id/draft    → data/dishes/<id>.json           （无条件写 status: "draft"）
 *   POST /dish/:id          → data/dishes/<id>.json           （status 由请求体决定，可直接 active）
 *
 * 业务合理性一概不判（ADR-0007「没有审阅环节」）；只有 D-10 的两类**只警告不拒绝**的检查。
 */
import type { Ctx } from "../context.js";
import { addWarning, githubClient } from "../context.js";
import type { FileContent, Repository } from "../github.js";
import { fail, HttpError, refusal, validationFailure, type Words } from "../http.js";
import { recipeArchivedNow } from "./knowledge-materializations.js";
import { ID_RE, entityPath, looksLikeTraversal } from "../paths.js";
import { parseSource } from "../source.js";
import { planRangeError } from "../plan-range.js";
import { stableSerialize } from "../serialize.js";
import { validateEntity } from "../validate.js";
import { writePrecondition } from "../preconditions.js";
import { commitSingleFile } from "../write.js";

/** 保留旧 week-N，同时接受不会跨年碰撞的 week-YYYY-N。其他 ID 仍只警告。 */
const WEEK_ID_RE = /^week-(?:\d{1,2}|\d{4}-(?:[1-9]|[1-4]\d|5[0-3]))$/;

export interface WriteResponse {
  ok: true;
  commit: string;
  blobSha: string;
  unchanged: boolean;
  warnings: string[];
}

export function assertId(raw: string): string {
  if (looksLikeTraversal(raw)) throw fail("bad_path");
  if (!ID_RE.test(raw)) throw fail("bad_id");
  return raw;
}

export function asObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw validationFailure([{ path: "", code: "type", message: "这里应该是一组字段" }]);
  }
  return body as Record<string, unknown>;
}

function ifMatch(ctx: Ctx): string | null {
  const header = ctx.request.headers.get("If-Match");
  if (header === null || header.trim() === "") {
    // §3.2：不带 If-Match 只做 ref 级检查（等价 last-write-wins），响应里说清楚。
    addWarning(ctx, "no-if-match");
    return null;
  }
  return header.trim().replace(/^"|"$/g, "");
}

/** 仓库里现有的路径集合，用来做 D-10 的悬空引用检查。一次 tree 调用拿全。 */
async function repoPaths(gh: Repository, branch: string): Promise<Set<string>> {
  const entries = await gh.getTree(branch, true);
  return new Set(entries.filter((e) => e.type === "blob").map((e) => e.path));
}

async function techniqueIds(gh: Repository, branch: string): Promise<Set<string>> {
  const file = await gh.getFile("data/techniques.json", branch);
  if (!file) return new Set();
  try {
    const parsed = JSON.parse(file.text) as Array<{ id?: unknown }>;
    return new Set(parsed.map((t) => String(t.id)).filter((id) => id !== "undefined"));
  } catch {
    return new Set();
  }
}

export async function handlePlan(ctx: Ctx): Promise<WriteResponse> {
  const planId = assertId(ctx.params.planId ?? "");
  const body = asObject(ctx.body);

  const result = validateEntity("plan", body);
  if (!result.valid) throw validationFailure(result.errors);

  if (!WEEK_ID_RE.test(planId)) addWarning(ctx, "plan-id-shape");

  const gh = githubClient(ctx);

  const meals = Array.isArray(body.meals) ? (body.meals as Array<Record<string, unknown>>) : [];
  const dishRefs = new Set(meals.map((m) => String(m.dishRef)));

  const dateRange = body.dateRange as { start?: unknown } | undefined;
  const start =
    typeof dateRange?.start === "string"
      ? dateRange.start
      : typeof meals[0]?.date === "string"
        ? String(meals[0]?.date)
        : planId;

  return writeEntity(ctx, gh, {
    path: entityPath("plan", planId),
    value: body,
    verify: async (head, current) => {
      if (dishRefs.size > 0) {
        const paths = await repoPaths(gh, head);
        for (const ref of dishRefs) {
          if (!paths.has(`data/dishes/${ref}.json`)) {
            addWarning(ctx, "dangling-ref");
            break;
          }
        }
      }
      await refuseArchivedPlacements(ctx, current, meals);
    },
    subject: () => `data(plan): 排 ${start} 那周（${meals.length} 道菜）`,
  });
}

const KB_DISH = /^kb-([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})-v([1-9]\d{0,8})$/;
const ARCHIVED_WORDS: Words = {
  zh: "这道菜所属的菜谱已归档，只能留在原有的计划行里，不能新排进来；计划没有保存",
  en: "This dish's recipe is archived: it stays in the plan rows that already had it but cannot be placed anew; the plan was not saved",
  uk: "Рецепт цієї страви заархівовано: він лишається в рядках плану, де вже був, але його не можна додати заново; план не збережено",
};
const UNREADABLE_WORDS: Words = {
  zh: "现在读不到这道菜所属的菜谱是否已归档，计划没有保存；能读到后再保存",
  en: "Whether this dish's recipe is archived cannot be read now; the plan was not saved; save again once it can be read",
  uk: "Зараз не вдається прочитати, чи заархівовано рецепт цієї страви; план не збережено; збережіть знову, коли це стане можливим",
};
/**
 * knowledge-base.md 394f8d0: an archived recipe only replays its full history; it is no ground to place it anew. Every way
 * a dish comes into a plan (import, Add, a swapped row, the weekly panel, any client) meets here. A row is new when its
 * date, meal and dish occur more often than in the plan saved at this head; each new dish fixed from the knowledge base
 * (only the fix writes `kb-<recipe>-v<version>`) is read now. Archived refuses the save; unreadable too (the base not set
 * up, unreachable or answering incompletely), as for the fix. Saved rows, archived history included, and edits that keep a
 * row's date, meal and dish (servings) are not read. Both refusals are a definite 422: nothing was written.
 */
async function refuseArchivedPlacements(ctx: Ctx, current: FileContent | null, meals: Array<Record<string, unknown>>): Promise<void> {
  const slot = (m: Record<string, unknown>) => `${String(m.date)}|${String(m.mealType)}|${String(m.dishRef)}`;
  const saved = new Map<string, number>();
  let previous: unknown = null;
  // An unreadable saved plan: every row counts as new.
  if (current) try { previous = JSON.parse(current.text); } catch { previous = null; }
  const rows = previous && typeof previous === "object" && Array.isArray((previous as { meals?: unknown }).meals) ? (previous as { meals: unknown[] }).meals : [];
  for (const m of rows) if (m && typeof m === "object") { const k = slot(m as Record<string, unknown>); saved.set(k, (saved.get(k) ?? 0) + 1); }
  const seen = new Map<string, number>(), fresh = new Map<string, number>();
  meals.forEach((m, index) => {
    const k = slot(m), n = (seen.get(k) ?? 0) + 1, ref = String(m.dishRef);
    seen.set(k, n);
    if (n > (saved.get(k) ?? 0) && KB_DISH.test(ref) && !fresh.has(ref)) fresh.set(ref, index);
  });
  if (!fresh.size) return;
  const read = await Promise.all([...fresh].map(async ([ref, index]) => {
    const [, a, b, c, d, e, version] = KB_DISH.exec(ref)!;
    try { return { ref, index, archived: await recipeArchivedNow(ctx, `${a}-${b}-${c}-${d}-${e}`, Number(version)) }; }
    catch { return { ref, index, archived: null }; }
  }));
  const item = (words: Words) => ({ ref, index }: { ref: string; index: number }) => ({ path: `/meals/${index}/dishRef`, words, detail: ref });
  const errors = [
    ...refusal("recipe_archived", read.filter(r => r.archived === true).map(item(ARCHIVED_WORDS))).errors,
    ...refusal("recipe_archive_unreadable", read.filter(r => r.archived === null).map(item(UNREADABLE_WORDS))).errors,
  ];
  if (errors.length) throw new HttpError(422, errors);
}

export async function handleIngredient(ctx: Ctx): Promise<WriteResponse> {
  const id = assertId(ctx.params.id ?? "");
  if(id.startsWith('kbi-'))throw fail('bad_path',{message:'固定版本的食材资料不能原地修改'});
  const body = asObject(ctx.body);

  const result = validateEntity("ingredient", body);
  if (!result.valid) throw validationFailure(result.errors);

  // D-10：pcs 食材设了 yield —— schema 只在 description 里禁止，这里只警告不拒绝。
  if (body.baseUnit === "pcs" && body.yield !== undefined) addWarning(ctx, "yield-on-pcs");

  const gh = githubClient(ctx);
  return writeEntity(ctx, gh, {
    path: entityPath("ingredient", id),
    value: body,
    subject: (exists) => `data(ingredient): ${exists ? "更新" : "新增"} ${id}`,
  });
}

export async function handleDishDraft(ctx: Ctx): Promise<WriteResponse> {
  return dishWrite(ctx, true);
}

export async function handleDish(ctx: Ctx): Promise<WriteResponse> {
  return dishWrite(ctx, false);
}

async function dishWrite(ctx: Ctx, forceDraft: boolean): Promise<WriteResponse> {
  const id = assertId(ctx.params.id ?? "");
  if(id.startsWith('kb-'))throw fail('bad_path',{message:'固定版本的菜谱不能原地修改'});
  const body = asObject(ctx.body);

  const result = validateEntity("dish", body);
  if (!result.valid) throw validationFailure(result.errors);
  if ((body.provenance as { source?: unknown } | undefined)?.source === 'knowledge') {
    throw validationFailure([{ path: '/provenance/source', code: 'forbidden', message: '知识库菜谱只能通过审核定版流程写入' }]);
  }

  if (forceDraft) {
    // §1.3：请求体带了别的值也覆盖成 draft，并在 warnings 里说明。
    if (typeof body.status === "string" && body.status !== "draft") addWarning(ctx, "status-forced");
    body.status = "draft";
  }

  const gh = githubClient(ctx);

  const components = Array.isArray(body.components)
    ? (body.components as Array<Record<string, unknown>>)
    : [];
  // A recorded cut belongs to an immutable KB revision and is copied only when that revision is pinned.
  if (components.some(component => Object.hasOwn(component, "prepCut"))) throw fail("forbidden");
  const steps = Array.isArray(body.steps) ? (body.steps as Array<Record<string, unknown>>) : [];

  const ingredientRefs = new Set(components.map((c) => String(c.ingredientRef)));
  const techRefs = new Set<string>();
  for (const c of components) {
    const prep = c.prep as { techniqueRef?: unknown } | undefined;
    if (typeof prep?.techniqueRef === "string") techRefs.add(prep.techniqueRef);
  }
  for (const s of steps) {
    if (typeof s.techniqueRef === "string") techRefs.add(s.techniqueRef);
  }


  const subject = forceDraft
    ? () => `data(dish): 草稿 ${id}`
    : (exists: boolean) => `data(dish): ${exists ? "更新" : "新增"} ${id}`;

  return writeEntity(ctx, gh, { path: entityPath("dish", id), value: body, subject,
    verify: async (head) => {
      if (ingredientRefs.size > 0) {
        const paths = await repoPaths(gh, head);
        for (const ref of ingredientRefs) {
          if (!paths.has(`data/ingredients/${ref}.json`)) {
            addWarning(ctx, "dangling-ref");
            break;
          }
        }
      }
      if (techRefs.size > 0) {
        const known = await techniqueIds(gh, head);
        for (const ref of techRefs) {
          if (!known.has(ref)) {
            addWarning(ctx, "dangling-ref");
            break;
          }
        }
      }
    },
  });
}

async function writeEntity(
  ctx: Ctx,
  gh: Repository,
  params: { path: string; value: unknown; subject: (exists: boolean) => string; verify?: (head: string, current: FileContent | null) => Promise<void> },
): Promise<WriteResponse> {
  const content = stableSerialize(params.value);
  const outcome = await commitSingleFile(gh, {
    path: params.path,
    bytes: new TextEncoder().encode(content),
    subject: params.subject,
    role: ctx.role,
    endpoint: ctx.endpointConcrete,
    ifMatch: params.path.startsWith("data/ingredients/") ? ifMatch(ctx) : null,
    precondition: params.path.startsWith("data/ingredients/") ? undefined : writePrecondition(ctx.request.headers),
    verify: async (head, current) => {
      if (params.path.startsWith("data/ingredients/") && current) {
        const previous=parseSource(current.text,'ingredient',params.path) as {schemaVersion?:string};
        if(previous.schemaVersion==='3'&&(params.value as {schemaVersion?:string}).schemaVersion!=='3')throw fail('format_downgrade');
      }
      if (!params.path.startsWith("data/ingredients/")) {
        const kind = params.path.startsWith("data/menu-plans/") ? "plan" : "dish";
        const next = params.value as { schemaVersion?: string };
        if (current) {
          const previous = parseSource(current.text, kind, params.path) as { schemaVersion?: string };
          if (previous.schemaVersion === "3" && next.schemaVersion !== "3") throw fail("format_downgrade");
        }
        if (kind === "plan") {
          const path = planRangeError(params.value);
          if (path) throw fail("invalid_selection", { path });
        }
      }
      ctx.warnings = ctx.warnings.filter(w => w !== "dangling-ref");
      await params.verify?.(head, current);
    },
  });

  return {
    ok: true,
    commit: outcome.commit,
    blobSha: outcome.blobSha,
    unchanged: outcome.unchanged,
    warnings: ctx.warnings,
  };
}
