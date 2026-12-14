/**
 * Same-version translation packs (ADR-0013 §3).
 *
 *   GET  /translation-packs?revision=<sha>&dish=<dishRef>…  Packs for frozen dishes, built live from the exact KB
 *        revision each dish was frozen from. Team pages use them for any plan or saved list; nothing is written.
 *   GET  /translation-packs/status   Which frozen KB dishes have a pack that differs from the saved one (read only).
 *   POST /translation-packs {}  Writes data/translations/<dishRef>.json for every frozen KB dish whose pack changed,
 *        in one commit, so a later publication carries them. Frozen dish files are never touched.
 */
import { isTranslationPack, type AnyDish, type AnyIngredient } from '@canteenos/core';
import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import { fail, HttpError } from '../http.js';
import { resolveRevision } from '../revision.js';
import { stableSerialize } from '../serialize.js';
import { parseSource } from '../source.js';
import { buildTranslationPack, dishRecipe, type KnowledgeRevision } from '../translation-packs.js';
import { commitFileSet } from '../write.js';
import { readKnowledge } from './knowledge-materializations.js';

const MAX_DISHES = 60;
const DISH_FILE = /^data\/dishes\/(kb-[0-9a-f]{32}-v[1-9][0-9]{0,8})\.json$/;
const PACK_FILE = /^data\/translations\/(kb-[0-9a-f]{32}-v[1-9][0-9]{0,8})\.json$/;

async function knowledgeRevision(ctx: Ctx, dishRef: string): Promise<KnowledgeRevision | null> {
  const target = dishRecipe(dishRef)!;
  try { return await readKnowledge(ctx, `/recipes/${target.recipeId}/revisions/${target.version}`) as KnowledgeRevision; }
  catch (error) { if (error instanceof HttpError && error.status === 404) return null; throw error; }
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
  const packs: Record<string, unknown> = {}, unavailable: string[] = [];
  for (const ref of refs) {
    const file = await gh.getFile(`data/dishes/${ref}.json`, head);
    const revision = file ? await knowledgeRevision(ctx, ref) : null;
    const pack = file && revision ? buildTranslationPack(ref, parseSource(file.text, 'dish', `data/dishes/${ref}.json`) as AnyDish, revision) : null;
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
  const files: { path: string; bytes: Uint8Array | null; expectedSha: string | null }[] = [];
  const dishes: { dishRef: string; entries: number; changed: boolean; unavailable?: true }[] = [];
  const wanted = new Set<string>();
  for (const entry of tree) {
    const ref = DISH_FILE.exec(entry.path)?.[1];
    if (!ref) continue;
    const dish = parseSource(await gh.getBlobText(entry.sha), 'dish', entry.path) as AnyDish;
    if (dish.provenance?.source !== 'knowledge') continue;
    const ingredients: Record<string, AnyIngredient> = {};
    for (const component of dish.components ?? []) {
      const path = `data/ingredients/${component.ingredientRef}.json`, file = byPath.get(path);
      if (file && !Object.hasOwn(ingredients, component.ingredientRef)) ingredients[component.ingredientRef] = parseSource(await gh.getBlobText(file.sha), 'ingredient', path) as AnyIngredient;
    }
    const revision = await knowledgeRevision(ctx, ref);
    const pack = revision ? buildTranslationPack(ref, dish, revision, ingredients) : null;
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
