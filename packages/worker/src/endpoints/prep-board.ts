/** 一份计划的私有分工。版本绑定由本机生成，保存不触发发布。 */
import type { AnyDish, AnyIngredient, AnyMenuPlan, PrepBinding, PrepBoard, PrepInputs, PrepTask } from '@canteenos/core';
import { isPrepTask, prepAddress, prepTaskStatus, validatePrepTasks } from '@canteenos/core';
import { githubClient, type Ctx } from '../context.js';
import type { FileContent, Repository, TreeEntry } from '../github.js';
import { fail, validationFailure } from '../http.js';
import { entityPath } from '../paths.js';
import { writePrecondition } from '../preconditions.js';
import { FULL_REVISION, resolveRevision } from '../revision.js';
import { stableSerialize } from '../serialize.js';
import { parseSource } from '../source.js';
import { validateEntity } from '../validate.js';
import { commitSingleFile } from '../write.js';
import { asObject, assertId } from './entities.js';

const boardPath = (planId: string) => 'data/prep-boards/' + planId + '.json';
const badTasks = () => fail('invalid_selection', { path: '/tasks', message: '请核对餐次、原料行和切配分工' });
type Tree = Map<string, TreeEntry>;

async function snapshot(gh: Repository, revision: string): Promise<Tree> {
  return new Map((await gh.getTree(revision, true)).map(entry => [entry.path, entry]));
}

function blob(tree: Tree, path: string): string | undefined {
  const entry = tree.get(path);
  if (entry && (entry.type !== 'blob' || entry.mode !== '100644')) throw fail('invalid_source', { path });
  return entry?.sha;
}

function parseBoard(text: string, planId: string): PrepBoard {
  const path = boardPath(planId);
  const board = parseSource(text, 'prep-board', path) as PrepBoard;
  const tasks = board.rows.map(row => row.task);
  if (board.planId !== planId || !tasks.every(isPrepTask) || new Set(tasks.map(prepAddress)).size !== tasks.length) {
    throw fail('invalid_source', { path });
  }
  return board;
}

/** 只读取这份分工实际涉及的菜与材料，同一引用在本次核对中只读一次。 */
async function loadBoard(gh: Repository, tree: Tree, planId: string, current?: FileContent | null) {
  const path = boardPath(planId);
  const planPath = entityPath('plan', planId);
  const planBlobSha = blob(tree, planPath);
  if (!planBlobSha) throw fail('not_found', { path: planPath });
  const plan = parseSource(await gh.getBlobText(planBlobSha), 'plan', planPath) as AnyMenuPlan;
  const input: PrepInputs = { menuPlans: { [planId]: plan }, dishes: Object.create(null), ingredients: Object.create(null) };

  async function bind(tasks: PrepTask[], stored: boolean): Promise<PrepBinding[]> {
    const invalid = () => stored ? fail('invalid_source', { path }) : badTasks();
    const rows: PrepBinding[] = [];
    for (const task of tasks) {
      const { dishRef, ingredientRef, mealIndex, componentIndex } = task;
      if (plan.meals[mealIndex]?.dishRef !== dishRef) throw invalid();
      const dishPath = entityPath('dish', dishRef);
      const dishBlobSha = blob(tree, dishPath);
      if (!dishBlobSha) throw invalid();
      const dish = input.dishes[dishRef] ??= parseSource(await gh.getBlobText(dishBlobSha), 'dish', dishPath) as AnyDish;
      if (dish.components?.[componentIndex]?.ingredientRef !== ingredientRef) throw invalid();
      const itemPath = entityPath('ingredient', ingredientRef);
      const ingredientBlobSha = blob(tree, itemPath);
      if (!ingredientBlobSha) throw invalid();
      input.ingredients[ingredientRef] ??= parseSource(await gh.getBlobText(ingredientBlobSha), 'ingredient', itemPath) as AnyIngredient;
      rows.push({ task, dishBlobSha, ingredientBlobSha });
    }
    if (!stored && !validatePrepTasks(tasks, input, planId)) throw invalid();
    return rows;
  }

  const blobSha = blob(tree, path) ?? null;
  if (current !== undefined && (current?.sha ?? null) !== blobSha) throw fail('conflict');
  const board = blobSha ? parseBoard(current?.text ?? await gh.getBlobText(blobSha), planId) : null;
  let stale = board !== null && (board.planBlobSha !== planBlobSha || board.rows.some(row =>
    row.dishBlobSha !== blob(tree, entityPath('dish', row.task.dishRef)) ||
    row.ingredientBlobSha !== blob(tree, entityPath('ingredient', row.task.ingredientRef))));
  const previous = board?.rows.map(row => row.task) ?? [];
  // 旧任务只用于判断是否发生并发变化。不同版本的行绝不能显示在新菜单上。
  if (!stale) {
    // Malformed or misaddressed rows still fail. Eligibility can change when a later
    // cooking operation becomes recognizable. Retire that board until explicit replacement.
    await bind(previous, true);
    const status = prepTaskStatus(previous, input, planId);
    if (status === 'invalid') throw fail('invalid_source', { path });
    stale = status === 'suspended';
  }
  return { planBlobSha, blobSha, stale, previous, bind };
}

export async function handlePrepBoardRead(ctx: Ctx) {
  const planId = assertId(ctx.params.planId ?? '');
  const query = ctx.url.searchParams;
  query.forEach((_, key) => { if (key !== 'revision') throw fail('invalid_selection'); });
  if (query.getAll('revision').length > 1) throw fail('invalid_revision');
  const gh = githubClient(ctx);
  const revision = await resolveRevision(gh, await gh.getHeadSha(), query.get('revision'));
  const { planBlobSha, blobSha, stale, previous } = await loadBoard(gh, await snapshot(gh, revision), planId);
  return { ok: true, revision, planBlobSha, blobSha, stale, tasks: stale ? [] : previous };
}

export async function handlePrepBoardWrite(ctx: Ctx) {
  const planId = assertId(ctx.params.planId ?? '');
  const precondition = writePrecondition(ctx.request.headers);
  const body = asObject(ctx.body);
  const { planRevision, planBlobSha, tasks, replaceStale, sourceRevision = planRevision } = body;
  if (ctx.url.search || Object.keys(body).some(k => !['planRevision', 'sourceRevision', 'planBlobSha', 'tasks', 'replaceStale'].includes(k)) ||
      (replaceStale !== undefined && replaceStale !== true)) throw fail('invalid_selection');
  if (typeof planRevision !== 'string' || !FULL_REVISION.test(planRevision)) throw fail('invalid_revision', { path: '/planRevision' });
  if (typeof sourceRevision !== 'string' || !FULL_REVISION.test(sourceRevision)) throw fail('invalid_revision', { path: '/sourceRevision' });
  if (typeof planBlobSha !== 'string' || !FULL_REVISION.test(planBlobSha)) throw fail('invalid_revision', { path: '/planBlobSha' });
  if (!Array.isArray(tasks) || tasks.length > 500 || !tasks.every(isPrepTask)) throw badTasks();

  const gh = githubClient(ctx);
  const path = boardPath(planId);
  const planPath = entityPath('plan', planId);
  const result = await commitSingleFile(gh, {
    path, bytes: new Uint8Array(), role: ctx.role, endpoint: ctx.endpointConcrete, ifMatch: null, precondition,
    subject: exists => 'data(prep-board): ' + (exists ? '更新 ' : '新增 ') + planId,
    async verify(head, current) {
      // 分支前进后可保留无关改动。每次重试都须比较页面所见版本，不能拿新条件头补救旧页面。
      const revision = await resolveRevision(gh, head, planRevision);
      const tree = await snapshot(gh, head);
      const seen = revision === head ? tree : await snapshot(gh, revision);
      // A previous write on this page updates only the board. The chef still sees the original recipe rows.
      const displayed = sourceRevision === revision ? seen : await snapshot(gh, await resolveRevision(gh, revision, sourceRevision));
      if (blob(displayed, planPath) !== planBlobSha) throw fail('conflict');
      if (blob(seen, path) !== current?.sha || blob(seen, planPath) !== planBlobSha || blob(tree, planPath) !== planBlobSha) {
        throw fail('conflict');
      }
      const state = await loadBoard(gh, tree, planId, current);
      if (state.stale !== (replaceStale === true)) throw fail('conflict', { message: '请重新打开菜单并确认当前切配分工' });
      for (const task of [...state.previous, ...tasks]) {
        const dish = entityPath('dish', task.dishRef);
        const item = entityPath('ingredient', task.ingredientRef);
        if (blob(seen, dish) !== blob(tree, dish) || blob(seen, item) !== blob(tree, item) ||
          blob(displayed, dish) !== blob(tree, dish) || blob(displayed, item) !== blob(tree, item)) throw fail('conflict');
      }
      const board: PrepBoard = { prepVersion: '1', planId, planBlobSha, rows: await state.bind(tasks, false) };
      const validation = validateEntity('prep-board', board, true);
      if (!validation.valid) throw validationFailure(validation.errors);
      return new TextEncoder().encode(stableSerialize(board));
    },
  });
  const { commit, blobSha, unchanged } = result;
  return { ok: true, revision: commit, commit, unchanged, planBlobSha, blobSha, stale: false, tasks };
}
