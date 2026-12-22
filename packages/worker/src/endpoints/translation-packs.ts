/**
 * Same-version translation packs (ADR-0013 §3, §6).
 *
 *   GET  /translation-packs?revision=<sha>&dish=<dishRef>…  Packs for frozen dishes, built live from the exact KB
 *        revision each dish was frozen from and checked entry by entry against that commit's frozen dish and
 *        ingredient files. Team pages use them for any plan or saved list; nothing is written.
 *   GET  /translation-packs/status   Which frozen KB dishes have a pack that differs from the saved one (read only).
 *   GET  /translation-packs/subjects  Which KB subjects frozen dishes and saved lists refer to: recipe revisions and
 *        standard ingredient revisions, including ones the current catalog no longer lists, for the local job's
 *        first translation of history. Reports snapshots it cannot read. Read only.
 *   POST /translation-packs {}  Writes data/translations/<dishRef>.json for every frozen KB dish whose pack changed,
 *        in one commit, so a later publication carries them. Frozen dish files are never touched.
 */
import { isTranslationPack, type AnyDish, type AnyIngredient, type AnyMenuPlan, type ShoppingBasis, type ShoppingList, type TeamMealInputs } from '@canteenos/core';
import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import { UpstreamError } from '../github.js';
import { fail, HttpError } from '../http.js';
import { resolveRevision } from '../revision.js';
import { stableSerialize } from '../serialize.js';
import { createShoppingInputReader } from '../shopping-inputs.js';
import { parseSource } from '../source.js';
import { boundStandard, buildTranslationPack, dishRecipe, type KnowledgeRevision, type StandardRevision } from '../translation-packs.js';
import { commitFileSet } from '../write.js';
import { readKnowledge } from '../knowledge-read.js';

const MAX_DISHES = 60;
const DISH_FILE = /^data\/dishes\/(kb-[0-9a-f]{32}-v[1-9][0-9]{0,8})\.json$/;
const PACK_FILE = /^data\/translations\/(kb-[0-9a-f]{32}-v[1-9][0-9]{0,8})\.json$/;
const LIST_FILE = /^data\/shopping-lists\/([a-z][a-z0-9-]*)\.json$/;

/** Only display reads opt into the sidecar. Immutable files are built from separate untranslated reads. */
async function optional<T>(read: Promise<unknown>): Promise<T | null> {
  try { return await read as T; }
  catch (error) { if (error instanceof HttpError && error.status === 404) return null; throw error; }
}
const knowledgeRevision = (ctx: Ctx, dishRef: string, signal?: AbortSignal) => {
  const target = dishRecipe(dishRef)!;
  return optional<KnowledgeRevision>(readKnowledge(ctx, `/recipes/${target.recipeId}/revisions/${target.version}?translations=1`, signal));
};

/** Standard ingredient revisions named by bound rows, read once per request. */
function standardReader(ctx: Ctx, signal?: AbortSignal) {
  const cache = new Map<string, Promise<StandardRevision | null>>();
  return async (ingredients: Record<string, AnyIngredient>, dish: AnyDish): Promise<Record<string, StandardRevision | null>> => {
    const out: Record<string, StandardRevision | null> = {};
    for (const component of dish.components ?? []) {
      const bound = boundStandard(Object.hasOwn(ingredients, component.ingredientRef) ? ingredients[component.ingredientRef] : undefined);
      if (!bound) continue;
      if (!cache.has(bound.key)) cache.set(bound.key, optional<StandardRevision>(readKnowledge(ctx, `/ingredients/${bound.id}/revisions/${bound.version}?translations=1`, signal)));
      out[bound.key] = await cache.get(bound.key)!;
    }
    return out;
  };
}

/** The frozen ingredient records one dish refers to, from the same commit as the dish. */
async function frozenIngredients(dish: AnyDish, read: (path: string) => Promise<string | null>): Promise<Record<string, AnyIngredient>> {
  const ingredients: Record<string, AnyIngredient> = {};
  for (const component of dish.components ?? []) {
    if (Object.hasOwn(ingredients, component.ingredientRef)) continue;
    const path = `data/ingredients/${component.ingredientRef}.json`, text = await read(path);
    if (text !== null) ingredients[component.ingredientRef] = parseSource(text, 'ingredient', path) as AnyIngredient;
  }
  return ingredients;
}

function packReader(ctx: Ctx, read: (path: string) => Promise<string | null>, signal?: AbortSignal) {
  const standards = standardReader(ctx, signal);
  return async (ref: string, dish: AnyDish) => {
    const revision = await knowledgeRevision(ctx, ref, signal);
    if (!revision) return null;
    const ingredients = await frozenIngredients(dish, read);
    return buildTranslationPack(ref, dish, revision, ingredients, await standards(ingredients, dish));
  };
}

/** Same projection as the chef preview, but checked against the files about to be committed. A single
 * short deadline covers the optional reads for the recipe and all its bound standard ingredients. */
export async function initialTranslationPack(ctx: Ctx, ref: string, files: { path: string; text: string }[]) {
  const texts = new Map(files.map(file => [file.path, file.text]));
  const path = `data/dishes/${ref}.json`;
  const dish = parseSource(texts.get(path)!, 'dish', path) as AnyDish;
  const controller = new AbortController();
  const read = packReader(ctx, async name => texts.get(name) ?? null, controller.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(null); }, 1500);
  });
  try {
    const pack = await Promise.race([read(ref, dish), deadline]);
    return pack?.entries.length && isTranslationPack(pack) ? new TextEncoder().encode(stableSerialize(pack)) : null;
  } finally { clearTimeout(timer); }
}

export async function handleTranslationPacksRead(ctx: Ctx): Promise<unknown> {
  const query = ctx.url.searchParams;
  let unknown = false;
  query.forEach((_value, key) => { if (key !== 'revision' && key !== 'dish') unknown = true; });
  if (unknown) throw fail('bad_id');
  const refs = query.getAll('dish');
  if (!refs.length || refs.length > MAX_DISHES || new Set(refs).size !== refs.length || refs.some(ref => !dishRecipe(ref))) throw fail('bad_id');
  const gh = githubClient(ctx);
  const head = await resolveRevision(gh, await gh.getHeadSha(), query.get('revision'));
  const read = async (path: string) => (await gh.getFile(path, head))?.text ?? null;
  const packFor = packReader(ctx, read);
  const packs: Record<string, unknown> = {}, unavailable: string[] = [];
  for (const ref of refs) {
    const text = await read(`data/dishes/${ref}.json`);
    const dish = text === null ? null : parseSource(text, 'dish', `data/dishes/${ref}.json`) as AnyDish;
    const pack = dish ? await packFor(ref, dish) : null;
    if (!pack) unavailable.push(ref);
    else if (pack.entries.length) packs[ref] = pack;
  }
  return { ok: true, commit: head, packs, unavailable };
}

type PackChange = { path: string; bytes: Uint8Array | null; expectedSha: string | null };
type PackPlan = { head: string; files: PackChange[]; dishes: { dishRef: string; entries: number; changed: boolean; unavailable?: true }[] };

async function packChanges(ctx: Ctx): Promise<PackPlan> {
  const gh = githubClient(ctx);
  const head = await gh.getHeadSha();
  const tree = (await gh.getTree(head, true)).filter(entry => entry.type === 'blob');
  const byPath = new Map(tree.map(entry => [entry.path, entry]));
  const read = async (path: string) => { const file = byPath.get(path); return file ? gh.getBlobText(file.sha) : null; };
  const packFor = packReader(ctx, read);
  const files: PackChange[] = [];
  const dishes: PackPlan['dishes'] = [];
  const wanted = new Set<string>();
  for (const entry of tree) {
    const ref = DISH_FILE.exec(entry.path)?.[1];
    if (!ref) continue;
    const dish = parseSource(await gh.getBlobText(entry.sha), 'dish', entry.path) as AnyDish;
    if (dish.provenance?.source !== 'knowledge') continue;
    const pack = await packFor(ref, dish);
    const path = `data/translations/${ref}.json`, old = byPath.get(path);
    wanted.add(path);
    if (!pack) { dishes.push({ dishRef: ref, entries: 0, changed: false, unavailable: true }); continue; }
    if (!isTranslationPack(pack)) throw fail('invalid_source', { path });
    const text = pack.entries.length ? stableSerialize(pack) : null;
    const changed = (old ? await gh.getBlobText(old.sha) : null) !== text;
    if (changed) files.push({ path, bytes: text === null ? null : new TextEncoder().encode(text), expectedSha: old?.sha ?? null });
    dishes.push({ dishRef: ref, entries: pack.entries.length, changed });
  }
  // A pack whose frozen dish is gone (e.g. after a rollback) is removed with it.
  for (const entry of tree) if (PACK_FILE.test(entry.path) && !wanted.has(entry.path)) files.push({ path: entry.path, bytes: null, expectedSha: entry.sha });
  return { head, files, dishes };
}

export async function handleTranslationPacksStatus(ctx: Ctx): Promise<unknown> {
  if (ctx.url.search) throw fail('bad_id');
  const { head, files, dishes } = await packChanges(ctx);
  return { ok: true, commit: head, written: false, changed: files.length, dishes };
}

export async function handleTranslationPacksWrite(ctx: Ctx): Promise<unknown> {
  const body = ctx.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw fail('bad_json');
  const { head, files, dishes } = await packChanges(ctx);
  if (!files.length) return { ok: true, commit: head, written: false, changed: 0, dishes };
  const { commit } = await commitFileSet(githubClient(ctx), files, { subject: `data(translations): 更新 ${files.length} 道固定菜谱的同版译文`, role: ctx.role, endpoint: 'POST /translation-packs' });
  return { ok: true, commit, written: true, changed: files.length, dishes };
}

type Missing = { list?: string; revision: string; path: string };

/**
 * ADR-0013 §6 first translation of history: every recipe revision a frozen dish was made from and every standard
 * ingredient revision a frozen ingredient record is bound to, at HEAD and at each saved list's basis (and earlier
 * bases its items remember), through the meals it selected and each item's snapshot references. Old snapshots are
 * read as they were; nothing is written back.
 */
export async function handleTranslationPackSubjects(ctx: Ctx): Promise<unknown> {
  if (ctx.url.search) throw fail('bad_id');
  const gh = githubClient(ctx);
  const head = await gh.getHeadSha();
  const read = createShoppingInputReader(gh);
  const recipes = new Set<string>(), ingredients = new Set<string>(), missing: Missing[] = [];
  const seen = new Set<string>();
  const visitDish = (revision: string, dishRef: string, inputs: TeamMealInputs, list?: string) => {
    if (seen.has(`${revision}\u0000${dishRef}`)) return;
    seen.add(`${revision}\u0000${dishRef}`);
    const dish = Object.hasOwn(inputs.dishes, dishRef) ? inputs.dishes[dishRef] : undefined;
    if (!dish) { missing.push({ ...(list ? { list } : {}), revision, path: `data/dishes/${dishRef}.json` }); return; }
    const target = dishRecipe(dishRef);
    if (target && dish.provenance?.source === 'knowledge') recipes.add(`${target.recipeId}@${target.version}`);
    for (const component of dish.components ?? []) visitIngredient(revision, component.ingredientRef, inputs, list);
  };
  const visitIngredient = (revision: string, ref: string, inputs: TeamMealInputs, list?: string) => {
    const ingredient = Object.hasOwn(inputs.ingredients, ref) ? inputs.ingredients[ref] : undefined;
    if (!ingredient) { missing.push({ ...(list ? { list } : {}), revision, path: `data/ingredients/${ref}.json` }); return; }
    const bound = boundStandard(ingredient);
    if (bound) ingredients.add(bound.key);
  };
  const current = await read({ sourceRevision: head, selection: [] });
  for (const ref of Object.keys(current.dishes).sort()) if (dishRecipe(ref)) visitDish(head, ref, current);
  const tree = await gh.getTree(head, true);
  for (const entry of tree.filter(item => item.type === 'blob' && LIST_FILE.test(item.path)).sort((a, b) => a.path < b.path ? -1 : 1)) {
    const list = parseSource(await gh.getBlobText(entry.sha), 'shopping-list', entry.path) as ShoppingList;
    const bases: ShoppingBasis[] = [list.basis, ...list.items.flatMap(item => item.previous ? [item.previous.basis] : [])];
    for (const [index, basis] of bases.entries()) {
      let inputs: TeamMealInputs;
      try { inputs = await read(basis); }
      catch (error) {
        // A basis whose commit, plan or files cannot be read is reported, never replaced by the current files.
        if ((error instanceof HttpError || error instanceof UpstreamError) && [404, 409, 422].includes(error.status)) { missing.push({ list: entry.path, revision: basis.sourceRevision, path: 'basis' }); continue; }
        throw error;
      }
      for (const slot of basis.selection) {
        const plan: AnyMenuPlan | undefined = Object.hasOwn(inputs.menuPlans, slot.menuPlanRef) ? inputs.menuPlans[slot.menuPlanRef] : undefined;
        for (const meal of plan?.meals ?? []) if (meal.date === slot.date && meal.mealType === slot.mealType) visitDish(basis.sourceRevision, meal.dishRef, inputs, entry.path);
      }
      // Each grouped row keeps its own frozen records (List2 snapshotRefs; an old list names the record itself).
      if (index === 0) for (const item of list.items) for (const ref of item.snapshotRefs ?? [item.ingredientRef]) visitIngredient(basis.sourceRevision, ref, inputs, entry.path);
    }
  }
  return { ok: true, commit: head, recipes: [...recipes].sort(), ingredients: [...ingredients].sort(), missing };
}
