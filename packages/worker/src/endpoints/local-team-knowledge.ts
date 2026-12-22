import { favoriteDouyinUrl, isRecipeCut, recipeDouyinUrl } from "@canteenos/core";
import { publicSource } from "../knowledge-materialization.js";
import { stableSerialize } from "../serialize.js";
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The shared locator's row fields (kitchen-locator.mjs) a team member can see; rawText is source evidence, not shown.
const ROW_FIELDS = ["name", "preparation", "original", "kitchenPrep.note", "kitchenPrep.size"];
// ADR-0013 §3: machine translations beside the document. Only their known shape passes; anything else is dropped.
function languages(value: unknown): Fields | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Fields = {};
  for (const lang of ["en", "uk"]) {
    const entry = (value as Fields)[lang] as Fields | undefined;
    if (entry && typeof entry === "object" && typeof entry.text === "string" && entry.text.length <= 20000 && entry.origin === "machine") out[lang] = { text: entry.text, origin: "machine" };
  }
  return Object.keys(out).length ? out : undefined;
}
function rows(value: unknown, fieldNames: string[]): Fields | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Fields = {};
  for (const [id, fieldsOf] of Object.entries(value as Fields)) {
    if (!UUID.test(id) || !fieldsOf || typeof fieldsOf !== "object") continue;
    const kept = Object.fromEntries(fieldNames.flatMap(name => { const v = languages((fieldsOf as Fields)[name]); return v ? [[name, v]] : []; }));
    if (Object.keys(kept).length) out[id] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}
export function translations(value: unknown): Fields | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const data = value as Fields;
  const out: Fields = {};
  for (const key of ["title", "description"]) { const v = languages(data[key]); if (v) out[key] = v; }
  const ingredients = rows(data.ingredients, ROW_FIELDS), steps = rows(data.steps, ["text"]);
  if (ingredients) out.ingredients = ingredients;
  if (steps) out.steps = steps;
  return Object.keys(out).length ? out : undefined;
}
const withTranslations = (target: Fields, source: unknown): Fields => {
  const value = translations((source as Fields | undefined)?.translations);
  return value ? { ...target, translations: value } : target;
};

// ADR-0013 §6: rows and steps are projected field by field. rawText (the recorded source line) stays with the owner;
// restorePrivateFields puts it back on save, so a team edit never drops it.
const ROW_KEYS = ["id", "name", "ingredientId", "role", "amount", "preparation", "kitchenPrep", "originalAmount", "originalQty", "qty", "qtySource"];
const AMOUNT_KEYS = ["kind", "value", "unit", "raw"];
const KITCHEN_KEYS = ["techniqueId", "timing", "size", "note", "leadTime"];
const STEP_KEYS = ["id", "text", "techniqueId"];
// A value source names the person who measured or set a value; the team sees 'chef', as published menus do.
function teamSource(value: unknown): unknown {
  try { return publicSource(value); } catch { throw fail("upstream_error"); }
}
function row(value: unknown): Fields {
  const kept = pick(value, ...ROW_KEYS);
  if (kept.amount !== undefined) kept.amount = pick(kept.amount, ...AMOUNT_KEYS);
  if (kept.kitchenPrep !== undefined) kept.kitchenPrep = pick(kept.kitchenPrep, ...KITCHEN_KEYS);
  if (kept.qtySource !== undefined) kept.qtySource = teamSource(kept.qtySource);
  return kept;
}
function recipe(value: unknown) {
  const kept = pick(value, "recipeFormatVersion", "title", "description", "tags", "baseServings", "ingredients", "steps");
  if (kept.ingredients !== undefined) {
    if (!Array.isArray(kept.ingredients)) throw fail("upstream_error");
    kept.ingredients = kept.ingredients.map(row);
  }
  if (kept.steps !== undefined) {
    if (!Array.isArray(kept.steps)) throw fail("upstream_error");
    kept.steps = kept.steps.map(step => pick(step, ...STEP_KEYS));
  }
  return kept;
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
      return { items: items(row => withTranslations(pick(row, "id", "version", "title", "description", "tags", "updatedAt"), row)), nextCursor: data.nextCursor };
    case "GET /knowledge/recipes/:id/revisions":
      return { items: items(row => pick(row, "version", "createdAt")) };
    case "GET /knowledge/recipes/:id/revisions/:version/adoption":
      return { ...pick(data, "recipeId", "recipeVersion"), current: pick(data.current, "version", "archived"),
        origin: pick(data.origin, "kind", "originalRecipeVersion"), kitchenApproval: null };
    case "POST /knowledge/recipes":
    case "PUT /knowledge/recipes/:id":
    case "GET /knowledge/recipes/:id":
    case "GET /knowledge/recipes/:id/revisions/:version":
      return withTranslations({ ...pick(data, "id", "version", "createdAt", "updatedAt", "archivedAt"), recipe: recipe(data.recipe),
        douyinUrl: recipeDouyinUrl(fields(data.recipe).sources, data.sourceRecords) }, data);
    case "GET /knowledge/favorites/items":
      return { items: items(row => ({
        douyinUrl: favoriteDouyinUrl(fields(row)),
        // digest names the exact version a person selects; a save checks it is still the latest (ADR-0013 §6).
        candidateSummary: withTranslations(pick(fields(row).candidateSummary, "candidateId", "digest", "title", "status", "ingredientCount", "stepCount"), fields(row).candidateSummary),
      })), nextCursor: data.nextCursor };
    case "GET /knowledge/favorites/candidates/:id":
    case "POST /knowledge/favorites/candidates/:id/review":
      // recipeVersion is the saved original, effectiveRecipeVersion the classified revision written in the same
      // transaction; plans pin the effective one. Nothing else from the private candidate passes through.
      return withTranslations({ ...pick(data, "id", "digest", "status", "recipeId", "recipeVersion", "effectiveRecipeVersion"), recipe: recipe(data.recipe) }, data);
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
  if (Array.isArray(body.ingredients) && body.ingredients.some(item =>
    item && typeof item === "object" && Object.hasOwn(item, "prepCut"))) throw fail("forbidden");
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
  // The team editor never saw rawText or the real name in a value source. Each kept row gets its saved words back
  // (a new row has none); a value source the team left as shown gets its saved original back.
  // A Mac purchase account edits recipes but never their standard-ingredient bindings (ADR-0013 §6, bc59641): each
  // row keeps the binding of the revision it edited, so a client that drops the field cannot drop a binding either.
  // Buyers can reorder rows. A chef's cut must stay on the same row, name and standard ingredient.
  const savedRows = new Map<unknown, Fields>(), protectedRows = new Set<unknown>();
  for (const item of Array.isArray(saved.ingredients) ? saved.ingredients : []) {
    const row = fields(item);
    if (savedRows.has(row.id)) throw fail("upstream_error");
    savedRows.set(row.id, row);
    if (row.prepCut !== undefined) {
      if (!isRecipeCut(row.prepCut)) throw fail("upstream_error");
      protectedRows.add(row.id);
    }
  }
  // Compared by value: the same fields in another key order are still the source the team member was shown.
  const sameSource = (shown: unknown, original: unknown) => {
    try { return original !== undefined && stableSerialize(shown) === stableSerialize(publicSource(original)); } catch { return false; }
  };
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients.map(item => {
    const { rawText: _ignored, ingredientId: _binding, ...rest } = fields(item);
    const before = savedRows.get(rest.id);
    const words = before?.rawText;
    const kept: Fields = typeof words === "string" ? { ...rest, rawText: words } : rest;
    if (before && rest.qtySource !== undefined && sameSource(rest.qtySource, before.qtySource)) kept.qtySource = before.qtySource;
    if (before?.ingredientId !== undefined) kept.ingredientId = before.ingredientId;
    if (before?.prepCut !== undefined) {
      if (!protectedRows.delete(rest.id) || stableSerialize(rest.name) !== stableSerialize(before.name) ||
          (_binding !== undefined && _binding !== before.ingredientId)) throw fail("forbidden");
      kept.prepCut = before.prepCut;
    }
    return kept;
  }) : body.ingredients;
  if (protectedRows.size) throw fail("forbidden");
  const restored = { ...body, ...(ingredients === undefined ? {} : { ingredients }), sources:saved.sources, assets };
  if (saved.unknowns === undefined) return JSON.stringify(restored);
  if (!Array.isArray(saved.unknowns)) throw fail("upstream_error");
  // An explicit [] is required when the last attached note leaves this version.
  const unknowns = remainingNotes(saved.unknowns, rowIds(body.ingredients), steps);
  return JSON.stringify({ ...restored, unknowns });
}
