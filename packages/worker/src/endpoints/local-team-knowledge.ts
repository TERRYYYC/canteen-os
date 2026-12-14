import { favoriteDouyinUrl, recipeDouyinUrl } from "@canteenos/core";
import type { Ctx } from "../context.js";
import { fail } from "../http.js";

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  if (!value || Array.isArray(value) || typeof value !== "object") throw fail("upstream_error");
  return value as Fields;
}

function pick(value: unknown, ...keys: string[]): Fields {
  const data = fields(value);
  return Object.fromEntries(keys.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
}

function recipe(value: unknown) {
  return pick(value, "recipeFormatVersion", "title", "description", "tags", "baseServings", "ingredients", "steps");
}

// Only these responses leave the local KB as working recipes for a team member
// without access to the owner's originals. Never pass through unrecognized data.
export function teamView(endpoint: string, value: unknown, ok: boolean): unknown {
  const data = fields(value);
  if (!ok) return { error: pick(data.error, "code", "message") };
  const items = (project: (row: unknown) => Fields) => {
    if (!Array.isArray(data.items)) throw fail("upstream_error");
    return data.items.map(project);
  };
  switch (endpoint) {
    case "GET /knowledge/recipes":
      return { items: items(row => pick(row, "id", "version", "title", "description", "tags", "updatedAt")), nextCursor: data.nextCursor };
    case "GET /knowledge/recipes/:id/revisions":
      return { items: items(row => pick(row, "version", "createdAt")) };
    case "GET /knowledge/recipes/:id/revisions/:version/adoption":
      return { ...pick(data, "recipeId", "recipeVersion"), current: pick(data.current, "version", "archived"),
        origin: pick(data.origin, "kind", "originalRecipeVersion"), kitchenApproval: null };
    case "POST /knowledge/recipes":
    case "PUT /knowledge/recipes/:id":
    case "GET /knowledge/recipes/:id":
    case "GET /knowledge/recipes/:id/revisions/:version":
      return { ...pick(data, "id", "version", "createdAt", "updatedAt", "archivedAt"), recipe: recipe(data.recipe),
        douyinUrl: recipeDouyinUrl(fields(data.recipe).sources, data.sourceRecords) };
    case "GET /knowledge/favorites/items":
      return { items: items(row => ({
        douyinUrl: favoriteDouyinUrl(fields(row)),
        // digest names the exact version a person selects; a save checks it is still the latest (ADR-0013 §6).
        candidateSummary: pick(fields(row).candidateSummary, "candidateId", "digest", "title", "status", "ingredientCount", "stepCount"),
      })), nextCursor: data.nextCursor };
    case "GET /knowledge/favorites/candidates/:id":
    case "POST /knowledge/favorites/candidates/:id/review":
      // recipeVersion is the saved original, effectiveRecipeVersion the classified revision written in the same
      // transaction; plans pin the effective one. Nothing else from the private candidate passes through.
      return { ...pick(data, "id", "digest", "status", "recipeId", "recipeVersion", "effectiveRecipeVersion"), recipe: recipe(data.recipe) };
    default:
      throw fail("forbidden");
  }
}

export function validateTeamRequest(ctx: Ctx): void {
  const query = ctx.url.searchParams;
  if (ctx.endpoint === "GET /knowledge/favorites/items") {
    if (query.get("state") !== "needs_review" || query.has("folder") ||
        (query.has("scope") && query.get("scope") !== "recipe")) throw fail("forbidden");
  }
  if (ctx.request.method === "GET") return;
  if (!ctx.body || typeof ctx.body !== "object" || Array.isArray(ctx.body)) throw fail("bad_json");
  const body = ctx.body as Fields;
  if (ctx.endpoint === "POST /knowledge/favorites/candidates/:id/review") {
    if (body.decision !== "approve") throw fail("forbidden");
    return;
  }
  for (const key of ["sources", "assets", "unknowns"]) {
    const rows = body[key];
    if (rows !== undefined && (!Array.isArray(rows) || rows.length)) throw fail("forbidden");
  }
}

// The KB treats a note without a position as applying to the whole dish.
// A note whose last target was deleted belongs only to the earlier revision.
function remainingNotes(notes: unknown[], ingredients: Set<unknown>, steps: Set<unknown>): Fields[] {
  const result: Fields[] = [];
  const seen = new Set<string>();
  for (const item of notes) {
    const note = { ...fields(item) };
    const positioned = note.ingredientRowId !== undefined || note.stepId !== undefined;
    if (!ingredients.has(note.ingredientRowId)) delete note.ingredientRowId;
    if (!steps.has(note.stepId)) delete note.stepId;
    if (positioned && note.ingredientRowId === undefined && note.stepId === undefined) continue;

    // Two notes can become identical after one of their two positions is lost.
    const key = JSON.stringify(note, Object.keys(note).sort());
    if (!seen.has(key)) result.push(note);
    seen.add(key);
  }
  return result;
}

// A recipe the Mac purchase account creates starts without standard-ingredient bindings: binding is a chef or admin's
// choice or an adopted rule (ADR-0013 §6, bc59641; Sol's review of d62bdb2, finding 3). Everything else goes through.
export function withoutBindings(ctx: Ctx): string {
  const body = fields(ctx.body);
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients.map(value => { const { ingredientId: _ignored, ...row } = fields(value); return row; }) : body.ingredients;
  return JSON.stringify(ingredients === undefined ? body : { ...body, ingredients });
}

// The editor cannot round-trip fields that it never saw. Reattach those fields
// from its immutable baseline so that retries recreate the identical write, even
// if a more recent edit has already advanced the current revision.
export function restorePrivateFields(ctx: Ctx, value: unknown, version: number): string {
  const revision = fields(value);
  if (revision.id !== ctx.params.id || revision.version !== version) throw fail("upstream_error");
  const saved = fields(revision.recipe);
  if (!Array.isArray(saved.sources) || !Array.isArray(saved.assets)) throw fail("upstream_error");
  const body = fields(ctx.body);
  // PUT replaces the recipe. The KB defaults omitted collections to empty arrays.
  const rowIds = (rows: unknown) => new Set<unknown>(Array.isArray(rows) ? rows.map(row => row?.id) : []);
  const steps = rowIds(body.steps);
  const assets = saved.assets.map(value => {
    const { stepId, ...asset } = fields(value);
    // Match removeStep in the full editor. Preserve the asset and any video clip.
    return stepId !== undefined && !steps.has(stepId) ? { ...asset, role:"reference" } : value;
  });
  // A Mac purchase account edits recipes but never their standard-ingredient bindings (ADR-0013 §6, bc59641): each
  // row keeps the binding of the revision it edited, so a client that drops the field cannot drop a binding either.
  const bindings = new Map((Array.isArray(saved.ingredients) ? saved.ingredients : []).map(value => [fields(value).id, fields(value).ingredientId]));
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients.map(value => {
    const { ingredientId: _ignored, ...row } = fields(value);
    const kept = bindings.get(row.id);
    return kept === undefined ? row : { ...row, ingredientId: kept };
  }) : body.ingredients;
  const restored = { ...body, ...(ingredients === undefined ? {} : { ingredients }), sources:saved.sources, assets };
  if (saved.unknowns === undefined) return JSON.stringify(restored);
  if (!Array.isArray(saved.unknowns)) throw fail("upstream_error");
  // An explicit [] is required when the last attached note leaves this version.
  const unknowns = remainingNotes(saved.unknowns, rowIds(body.ingredients), steps);
  return JSON.stringify({ ...restored, unknowns });
}
