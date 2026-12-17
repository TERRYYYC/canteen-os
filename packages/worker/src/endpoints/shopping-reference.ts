/**
 * 本单参考量（ADR-0013 §4）的三个入口。参考量只属于这份清单、它的完整基准、一行和这一行的成员快照，
 * 和购买判断存在同一个文件、同一把锁下；原方、备料、预计采购和勾选都不经过这里。
 *
 *   GET  /shopping-list/:id/reference-template   导出可填写的模板（只读）
 *   POST /shopping-list/:id/reference/preview    转写文本或填好的模板 → 预览和摘要（只读，零写入）
 *   POST /shopping-list/:id/reference            确认：If-Match 锁、请求编号、预览摘要，只发有改动的行
 *
 * 解析和判定都在 core：采购页、口述 Skill 和这里跑同一组校验。转写文本只用于这一次预览，
 * 不进日志、不进提交、不进清单。模板里的行永远由已存清单重建，调用方只提供手填的三格。
 */
import {
  REFERENCE_DRAFT_FORMAT, REFERENCE_REQUEST_ID, applyReferenceChanges, classifyReferenceRequest,
  exportReferenceTemplate, locateReferenceChanges, normalizeSelection, previewReferenceChanges, projectTeamMeals, referenceConfirmBinding,
  referencePreviewBinding, referenceRequestBinding, referenceUses, TeamMealsError,
} from '@canteenos/core';
import type {
  Quantity, ReferenceChangeInput, ReferenceConfirmBinding, ReferenceRequestKind, ReferenceTemplate, ShoppingBasis, ShoppingList, TeamMealInputs,
} from '@canteenos/core';
import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import type { FileContent, Repository } from '../github.js';
import { DEFAULT_ALLOWED_ORIGIN, fail, HttpError, jsonResponse, refusal } from '../http.js';
import type { Words } from '../http.js';
import { assertId, asObject } from './entities.js';
import { sha256Hex } from '../auth.js';
import { FULL_REVISION } from '../revision.js';
import { entityPath } from '../paths.js';
import { writePrecondition } from '../preconditions.js';
import { stableSerialize } from '../serialize.js';
import { createShoppingInputReader } from '../shopping-inputs.js';
import type { ShoppingInputReader } from '../shopping-inputs.js';
import { normalizeList, sameValue, validateStoredList } from '../shopping-validation.js';
import { parseSource } from '../source.js';
import { validateEntity } from '../validate.js';
import { commitSingleFile } from '../write.js';

/** The spoken words of one preview. Longer input is pointed out, never cut. */
export const TRANSCRIPT_MAX_CHARS = 4000;
const ID = /^[a-z][a-z0-9-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONFIRM_KEYS = new Set(['listId', 'shoppingListVersion', 'expectedBlobSha', 'basis', 'requestId', 'previewDigest', 'changes']);
const CHANGE_KEYS = new Set(['ingredientRef', 'snapshotRefs', 'operation', 'quantity']);

const WORDS = {
  malformed: { zh: '这一项的格式不对', en: 'This field is malformed', uk: 'Це поле має неправильний формат' },
  otherList: { zh: '模板和确认必须是同一份清单', en: 'The template and the confirm must name the same list', uk: 'Шаблон і підтвердження мають називати той самий список' },
  stale_template: { zh: '清单已经更新，请重新导出模板再预览', en: 'The list changed. Export the template again and preview once more', uk: 'Список змінився. Експортуйте шаблон ще раз і повторіть перегляд' },
  row_changed: { zh: '这一行被拆分或合并过，请重新导出模板', en: 'This row was split or merged. Export the template again', uk: 'Цей рядок розділили чи об’єднали. Експортуйте шаблон ще раз' },
  request_mismatch: { zh: '这个请求编号保存过别的内容，请重新预览后再确认', en: 'This request ID already saved different content. Preview again before confirming', uk: 'Цей ідентифікатор запиту вже зберіг інший вміст. Перед підтвердженням повторіть перегляд' },
  reference_stale: { zh: '换了资料版本，本次参考量不沿用；请重新口述或填写', en: 'The source revision changed, so this reference is not carried over. Dictate or type it again', uk: 'Версія джерела змінилася, тому це довідкове значення не переноситься. Продиктуйте або введіть його ще раз' },
  same_lock: { zh: '保存条件要和模板里的清单版本一致', en: 'The If-Match lock must be the template’s expectedBlobSha', uk: 'Блокування If-Match має збігатися з expectedBlobSha шаблону' },
  same_key: { zh: '请求头里的 Idempotency-Key 要和请求编号相同', en: 'The Idempotency-Key header must equal requestId', uk: 'Заголовок Idempotency-Key має збігатися з requestId' },
  digest: { zh: '确认的行和预览不一致，请重新预览', en: 'These rows differ from the preview. Preview again', uk: 'Ці рядки відрізняються від перегляду. Повторіть перегляд' },
  nothing_to_save: { zh: '这一行没有要保存的变化', en: 'This row has nothing to save', uk: 'У цьому рядку немає що зберігати' },
  too_long: { zh: '口述文本太长了，请分几次说', en: 'The transcript is too long. Dictate it in shorter parts', uk: 'Текст занадто довгий. Продиктуйте його коротшими частинами' },
  missing_list: { zh: '没找到这份清单', en: 'This list was not found', uk: 'Цей список не знайдено' },
  keep_with_amount: { zh: '保持 keep 的行不要带数量：要设定就改成 set 并填数量，要清除就改成 clear 且不带数量', en: 'A row on keep carries no amount: to set one, change it to set and give the amount; to clear it, change it to clear with no amount', uk: 'Рядок зі станом keep не має кількості: щоб установити значення, змініть дію на set і дайте кількість; щоб прибрати його, змініть на clear без кількості' },
  row_twice: { zh: '录入表里有一行出现了两次，留一个', en: 'A row of the list appears twice in the sheet; keep one', uk: 'Рядок списку зустрічається в таблиці двічі; залиште один' },
} satisfies Record<string, Words>;
/** Shown by the whole-list endpoint too, on the row that tried to bring a reference in. */
export const REFERENCE_ONLY_MESSAGE = '本次参考量要在清单保存后口述或填写确认，不能随整份清单带入';
/** A basis change that still carries references from the old basis: each is named on its own row. */
export function referenceStaleError(next: ShoppingList, stale: ShoppingList['items']): HttpError {
  return refusal('reference_stale', stale.map(item => ({ path: `/items/${next.items.indexOf(item)}/reference`, words: WORDS.reference_stale })));
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const malformed = (path: string, detail: string) => refusal('invalid_selection', [{ path, words: WORDS.malformed, detail }]);
const conflictWords = (code: 'stale_template' | 'row_changed' | 'request_mismatch', path = '') =>
  refusal(code, [{ path, words: WORDS[code] }]);
const notFound = () => fail('not_found', { message: WORDS.missing_list.zh });
const normalizedBasis = (basis: ShoppingBasis): ShoppingBasis => ({ ...basis, selection: normalizeSelection(basis.selection) });
const sorted = (refs: string[] | undefined): string[] => [...(refs ?? [])].sort();
const isQuantityShape = (value: unknown): value is Quantity => object(value) && typeof value.value === 'number' && Number.isFinite(value.value)
  && typeof value.unit === 'string';

interface Loaded { head: string; blobSha: string; raw: ShoppingList; list: ShoppingList; inputs: TeamMealInputs }

/** Read the saved list at one head: schema, reachable basis, and candidates that still match that basis. */
function readerFor(gh: Repository, id: string, path: string) {
  const inputs: ShoppingInputReader = createShoppingInputReader(gh);
  const checked = new Set<string>();
  const load = async (head: string, current: FileContent | null): Promise<Loaded | null> => {
    if (!current) return null;
    const raw = parseSource(current.text, 'shopping-list', path) as ShoppingList;
    const teamInputs = await validateStoredList(gh, head, raw, id, inputs, checked);
    return { head, blobSha: current.sha, raw, list: normalizeList(raw), inputs: teamInputs };
  };
  return { load, read: async () => { const head = await gh.getHeadSha(); return load(head, await gh.getFile(path, head)); } };
}
const projectionOf = (loaded: Loaded) => projectTeamMeals(loaded.inputs, loaded.list.basis,
  { identity: loaded.list.shoppingListVersion === '2' ? 'canonical' : 'snapshot' });

function readVersion(value: unknown, path: string): ShoppingList['shoppingListVersion'] {
  if (value !== '1' && value !== '2') throw malformed(path, 'shoppingListVersion');
  return value;
}
function readBasis(value: unknown, path: string): ShoppingBasis {
  if (!object(value) || typeof value.sourceRevision !== 'string' || !FULL_REVISION.test(value.sourceRevision)) throw malformed(path, 'sourceRevision');
  if (!Array.isArray(value.selection) || !value.selection.every(slot => object(slot)
    && typeof slot.menuPlanRef === 'string' && typeof slot.date === 'string' && typeof slot.mealType === 'string')) throw malformed(path, 'selection');
  return value as unknown as ShoppingBasis;
}
function readRefs(value: unknown, path: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(ref => typeof ref === 'string' && ID.test(ref))) throw malformed(path, 'snapshotRefs');
  return value as string[];
}
/** The caller's sheet, shape-checked. Names, dishes and row numbers are not read: they come from the saved list. */
function readTemplate(value: unknown): ReferenceTemplate {
  if (!object(value) || value.format !== REFERENCE_DRAFT_FORMAT) throw malformed('/template', 'format');
  if (typeof value.listId !== 'string' || !ID.test(value.listId)) throw malformed('/template/listId', 'listId');
  const shoppingListVersion = readVersion(value.shoppingListVersion, '/template/shoppingListVersion');
  if (typeof value.expectedBlobSha !== 'string' || !FULL_REVISION.test(value.expectedBlobSha)) throw malformed('/template/expectedBlobSha', 'expectedBlobSha');
  const basis = readBasis(value.basis, '/template/basis');
  if (!Array.isArray(value.items)) throw malformed('/template/items', 'items');
  const filled = new Set<string>();
  const items = value.items.map((entry, index): ReferenceTemplate['items'][number] => {
    const at = (field: string) => `/template/items/${index}/${field}`;
    if (!object(entry) || typeof entry.ingredientRef !== 'string' || !ID.test(entry.ingredientRef)) throw malformed(at('ingredientRef'), 'ingredientRef');
    const snapshotRefs = readRefs(entry.snapshotRefs, at('snapshotRefs'));
    if (entry.operation !== 'keep' && entry.operation !== 'set' && entry.operation !== 'clear') throw malformed(at('operation'), 'operation');
    if (entry.quantity != null && !isQuantityShape(entry.quantity)) throw malformed(at('quantity'), 'quantity');
    // The three fill columns are the caller's and are not judged for it here, with two exceptions. A row left on keep
    // that carries an amount says two things: dropped, the amount would reach no row; kept, it would be a change nobody
    // made. The sheet stops whole, as it does for the Skill. A clearing with an amount beside it is still the judge's
    // to refuse, row by row.
    if (entry.operation === 'keep' && entry.quantity != null) throw refusal('invalid_selection', [{ path: at('quantity'), words: WORDS.keep_with_amount }]);
    // One row of the list is one line of the sheet. Filled twice, the later filling would quietly take the row.
    const identity = `${entry.ingredientRef}|${sorted(snapshotRefs).join('|')}`;
    if (filled.has(identity)) throw refusal('invalid_selection', [{ path: at('ingredientRef'), words: WORDS.row_twice }]);
    filled.add(identity);
    return { row: index + 1, dish: '', label: '', original: '', ingredientRef: entry.ingredientRef, ...(snapshotRefs ? { snapshotRefs } : {}),
      operation: entry.operation, quantity: entry.quantity == null ? null : { value: entry.quantity.value, unit: entry.quantity.unit } };
  });
  return { format: REFERENCE_DRAFT_FORMAT, listId: value.listId, shoppingListVersion, expectedBlobSha: value.expectedBlobSha, basis, requestId: null, items };
}
/** The cook's choice for a name that several rows share: the name as it was heard, and a row of this sheet. */
function readPicks(value: unknown, rows: number): Record<string, number> {
  if (value === undefined || value === null) return {};
  if (!object(value)) throw malformed('/picks', 'picks');
  return Object.fromEntries(Object.entries(value).map(([name, row]) => {
    if (!name || name.length > 80 || typeof row !== 'number' || !Number.isInteger(row) || row < 1 || row > rows) throw malformed('/picks', 'picks');
    return [name, row];
  }));
}
/** The rows a confirm submits: only changed rows, nothing else on them. */
function readChanges(value: unknown): ReferenceChangeInput[] {
  if (!Array.isArray(value) || !value.length) throw malformed('/changes', 'changes');
  return value.map((entry, index) => {
    const at = (field: string) => `/changes/${index}/${field}`;
    if (!object(entry)) throw malformed(`/changes/${index}`, String(index));
    const extra = Object.keys(entry).find(key => !CHANGE_KEYS.has(key));
    if (extra) throw malformed(at(extra), extra);
    if (typeof entry.ingredientRef !== 'string' || !ID.test(entry.ingredientRef)) throw malformed(at('ingredientRef'), 'ingredientRef');
    const snapshotRefs = readRefs(entry.snapshotRefs, at('snapshotRefs'));
    if (entry.operation !== 'set' && entry.operation !== 'clear') throw malformed(at('operation'), 'operation');
    if (entry.quantity !== undefined && !isQuantityShape(entry.quantity)) throw malformed(at('quantity'), 'quantity');
    return { ingredientRef: entry.ingredientRef, ...(snapshotRefs ? { snapshotRefs } : {}), operation: entry.operation,
      ...(entry.quantity !== undefined ? { quantity: { value: entry.quantity.value, unit: entry.quantity.unit } } : {}) };
  });
}
/** A core refusal is about the request's rows; it names the row and never reaches the repository. */
function translate(error: unknown): never {
  if (error instanceof TeamMealsError) {
    if (error.code === 'row-missing' || error.code === 'row-changed') throw conflictWords('row_changed');
    throw fail('invalid_selection', { path: '/changes', message: error.message });
  }
  throw error;
}

/** The sheet as the saved list shows it now: blank fill columns, every row with its identity. */
export async function handleShoppingReferenceTemplate(ctx: Ctx): Promise<unknown> {
  const id = assertId(ctx.params.id ?? '');
  const loaded = await readerFor(githubClient(ctx), id, entityPath('shopping-list', id)).read();
  if (!loaded) throw notFound();
  return { ok: true, commit: loaded.head, template: exportReferenceTemplate(loaded.list, projectionOf(loaded), loaded.blobSha) };
}

/** What a transcript and a filled sheet would change. Reads the list once more and writes nothing. */
export async function handleShoppingReferencePreview(ctx: Ctx): Promise<unknown> {
  const id = assertId(ctx.params.id ?? '');
  const body = asObject(ctx.body);
  const transcript = body.transcript;
  if (transcript !== undefined && transcript !== null && typeof transcript !== 'string') throw malformed('/transcript', 'transcript');
  if (typeof transcript === 'string' && transcript.length > TRANSCRIPT_MAX_CHARS) throw refusal('too_large', [{ path: '/transcript', words: WORDS.too_long }]);
  const template = readTemplate(body.template);
  // A pick only settles a name that several rows share; whether it is one of the rows offered for that name is the parser's to say.
  const picks = readPicks(body.picks, template.items.length);
  const loaded = await readerFor(githubClient(ctx), id, entityPath('shopping-list', id)).read();
  if (!loaded) throw notFound();
  // The sheet must describe the list exactly as it is saved: same list, same version, same blob, same full basis.
  if (template.listId !== id) throw refusal('invalid_selection', [{ path: '/template/listId', words: WORDS.otherList }]);
  if (template.shoppingListVersion !== loaded.list.shoppingListVersion || template.expectedBlobSha !== loaded.blobSha
    || !sameValue(normalizedBasis(template.basis), loaded.list.basis)) throw conflictWords('stale_template');
  const projection = projectionOf(loaded);
  const sheet = exportReferenceTemplate(loaded.list, projection, loaded.blobSha);
  // Only the three fill columns are the caller's. A typed row that is no longer in the list was split or merged.
  for (const item of template.items) {
    if (item.operation === 'keep') continue;
    const target = sheet.items.find(candidate => candidate.ingredientRef === item.ingredientRef
      && sameValue(sorted(candidate.snapshotRefs), sorted(item.snapshotRefs)));
    if (!target) throw conflictWords('row_changed', `/template/items/${item.row - 1}/ingredientRef`);
    target.operation = item.operation;
    target.quantity = item.quantity;
  }
  const preview = previewReferenceChanges(sheet, transcript ?? undefined, { uses: referenceUses(projection), stored: loaded.list }, picks);
  return { ok: true, commit: loaded.head, preview, previewDigest: await sha256Hex(referencePreviewBinding(preview)) };
}

/**
 * Confirm one preview. Order of checks, each before anything is written: shape, lock and key, the saved list,
 * the request key (a retry answers from the receipt saved with the list and is never blocked by what has since
 * become of its rows, its basis or its own stale lock; a key reused for something else is refused here too),
 * the basis, the rows, the preview digest, then the rows' values. The same checks run again inside the commit
 * against the same head.
 */
export async function handleShoppingReferenceConfirm(ctx: Ctx): Promise<unknown> {
  const id = assertId(ctx.params.id ?? '');
  const body = asObject(ctx.body);
  const extra = Object.keys(body).find(key => !CONFIRM_KEYS.has(key));
  if (extra) throw malformed(`/${extra}`, extra);
  if (body.listId !== id) throw refusal('invalid_selection', [{ path: '/listId', words: WORDS.otherList }]);
  const shoppingListVersion = readVersion(body.shoppingListVersion, '/shoppingListVersion');
  const expectedBlobSha = body.expectedBlobSha;
  if (typeof expectedBlobSha !== 'string' || !FULL_REVISION.test(expectedBlobSha)) throw malformed('/expectedBlobSha', 'expectedBlobSha');
  const requestId = body.requestId;
  if (typeof requestId !== 'string' || !REFERENCE_REQUEST_ID.test(requestId)) throw malformed('/requestId', 'requestId');
  if (typeof body.previewDigest !== 'string' || !SHA256.test(body.previewDigest)) throw malformed('/previewDigest', 'previewDigest');
  const basis = readBasis(body.basis, '/basis');
  const changes = readChanges(body.changes);
  // The digest of the whole request, over everything it carried: this is what its receipt keeps.
  const binding: ReferenceConfirmBinding = { previewDigest: body.previewDigest, expectedBlobSha,
    requestDigest: await sha256Hex(referenceRequestBinding({ listId: id, shoppingListVersion, basis, expectedBlobSha, requestId, previewDigest: body.previewDigest, changes })) };

  // The list's own lock: one saved blob, and the same one the sheet was cut from.
  const precondition = writePrecondition(ctx.request.headers);
  if ('create' in precondition) throw fail('invalid_precondition');
  if (precondition.match !== expectedBlobSha) throw refusal('invalid_selection', [{ path: '/expectedBlobSha', words: WORDS.same_lock }]);
  const key = ctx.request.headers.get('Idempotency-Key');
  if (key !== null && key.trim() !== requestId) throw refusal('invalid_selection', [{ path: '/requestId', words: WORDS.same_key }]);

  const gh = githubClient(ctx), path = entityPath('shopping-list', id);
  const { load, read } = readerFor(gh, id, path);
  const assess = async (loaded: Loaded): Promise<'replay' | Uint8Array> => {
    // The key is read first, before the basis and the lock. A retry answers from the receipt that landed with its own
    // write, so it is still answered after the row was edited again, cleared or moved to another basis, and after its
    // own lock has gone stale. Only what the receipt recorded counts: the digest of the whole request, so anything
    // else under this key, the basis and the list version included, is the key's conflict.
    let kind: ReferenceRequestKind;
    try { kind = classifyReferenceRequest(loaded.raw, changes, requestId, binding); } catch (error) { translate(error); }
    if (kind === 'mismatch') throw conflictWords('request_mismatch');
    if (kind === 'replay') return 'replay';
    if (shoppingListVersion !== loaded.list.shoppingListVersion || !sameValue(normalizedBasis(basis), loaded.list.basis)) throw conflictWords('stale_template');
    // A new request's rows must stand as they are in the list saved now.
    try { locateReferenceChanges(loaded.raw, changes, requestId); } catch (error) { translate(error); }
    if (loaded.blobSha !== expectedBlobSha) throw fail('conflict');
    // The digest is the preview's ready rows rebuilt from what is saved: a confirm edited after the preview fails here.
    if (await sha256Hex(referenceConfirmBinding(loaded.raw, changes, expectedBlobSha)) !== body.previewDigest) {
      throw refusal('invalid_selection', [{ path: '/previewDigest', words: WORDS.digest }]);
    }
    for (const [index, change] of changes.entries()) {
      const saved = loaded.raw.items.find(item => item.ingredientRef === change.ingredientRef)!.reference;
      const same = change.operation === 'clear' ? !saved?.quantity
        : !!saved?.quantity && !!change.quantity && saved.quantity.value === change.quantity.value && saved.quantity.unit === change.quantity.unit;
      if (same) throw refusal('invalid_selection', [{ path: `/changes/${index}`, words: WORDS.nothing_to_save }]);
    }
    const next = applyReferenceChanges(loaded.raw, changes, requestId, binding);
    const validation = validateEntity('shopping-list', next);
    if (!validation.valid) throw fail('invalid_source', { path: path });
    return new TextEncoder().encode(stableSerialize(next));
  };
  const replayed = (loaded: Loaded) => jsonResponse({ ok: true, commit: loaded.head, blobSha: loaded.blobSha, unchanged: true, replayed: true, warnings: ctx.warnings },
    200, ctx.env.ALLOWED_ORIGIN ?? DEFAULT_ALLOWED_ORIGIN, { 'Idempotency-Replayed': 'true' });

  const first = await read();
  if (!first) throw notFound();
  const plan = await assess(first);
  if (plan === 'replay') return replayed(first);
  // The bytes come from the first read; the commit re-reads and repeats every check at its own head.
  try {
    const outcome = await commitSingleFile(gh, {
      path, bytes: plan, subject: () => `data(shopping-list): 更新本次参考量 ${id}`,
      role: ctx.role, endpoint: ctx.endpointConcrete, ifMatch: null, precondition,
      verify: async (head, current) => {
        const loaded = await load(head, current);
        if (!loaded) throw notFound();
        await assess(loaded);
      },
    });
    return { ok: true, commit: outcome.commit, blobSha: outcome.blobSha, unchanged: outcome.unchanged, replayed: outcome.unchanged, warnings: ctx.warnings };
  } catch (error) {
    // The same confirm delivered twice while both are in flight: the second one lost the ref race to itself.
    if (error instanceof HttpError && error.errors[0]?.code === 'conflict') {
      const now = await read();
      if (now && await assess(now) === 'replay') return replayed(now);
    }
    throw error;
  }
}
