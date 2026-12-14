import { applyShoppingDecision, createShoppingList, reconcileShoppingList } from '@canteenos/core';
import type { ShoppingList } from '@canteenos/core';
import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import { fail, ReviewRequiredError, validationFailure } from '../http.js';
import { entityPath } from '../paths.js';
import { writePrecondition } from '../preconditions.js';
import { stableSerialize } from '../serialize.js';
import { resolveListRevisions } from '../shopping-basis.js';
import { createShoppingInputReader } from '../shopping-inputs.js';
import { assertCandidates, normalizeList, sameValue, validateStoredList } from '../shopping-validation.js';
import { parseSource } from '../source.js';
import { validateEntity } from '../validate.js';
import { commitSingleFile } from '../write.js';
import { asObject, assertId } from './entities.js';
import type { WriteResponse } from './entities.js';
import { REFERENCE_ONLY_MESSAGE, referenceStaleError } from './shopping-reference.js';

/** A reference belongs to one full basis (ADR-0013 §4) and is confirmed only through the reference route. */
const withoutReferences = (list: ShoppingList): unknown => ({ ...list, items: list.items.map(({ reference, ...rest }) => rest) });
const RECEIPTS_ONLY_MESSAGE = '参考量确认的回执只由确认写入，不能随整份清单带入或改写';
type Receipts = NonNullable<ShoppingList['referenceReceipts']>;
/**
 * The bytes of a list as this route may save it: the document as the check left it, with the receipts that are
 * already the list's. They are taken after the check, because the check is what puts a saved reference back on a
 * row whose document left the field out.
 */
const withReceipts = (list: ShoppingList, receipts: Receipts): Uint8Array =>
  new TextEncoder().encode(stableSerialize(receipts.length ? { ...list, referenceReceipts: receipts } : list));

/** A single locked blob owns the source basis, every manual decision and every this-list reference. */
export async function handleShoppingList(ctx: Ctx): Promise<WriteResponse> {
  const id = assertId(ctx.params.id ?? '');
  const body = asObject(ctx.body);
  const validation = validateEntity('shopping-list', body);
  if (!validation.valid) throw validationFailure(validation.errors);
  // The receipts of confirmed reference requests belong to the saved list. This route never takes them from the
  // document: one that leaves them out keeps what is saved, and one that carries others is refused.
  const { referenceReceipts: claimed, ...received } = body as unknown as ShoppingList;
  const next = normalizeList(received);
  const gh = githubClient(ctx);
  const readInputs = createShoppingInputReader(gh);
  const path = entityPath('shopping-list', id);
  const outcome = await commitSingleFile(gh, {
    path, bytes: new TextEncoder().encode(stableSerialize(next)),
    subject: exists => `data(shopping-list): ${exists ? '更新' : '新增'} ${id}`,
    role: ctx.role, endpoint: ctx.endpointConcrete, ifMatch: null,
    precondition: writePrecondition(ctx.request.headers),
    verify: async (head, current) => {
      const checkedRevisions = new Set<string>();
      if (next.id !== id) throw fail('invalid_selection', { path: '/id' });
      await resolveListRevisions(gh, head, next, checkedRevisions);
      const inputs = await readInputs(next.basis);
      const fresh = createShoppingList(id, next.basis, inputs, next.shoppingListVersion);
      if (!current) {
        assertCandidates(received, fresh, 'invalid_selection');
        for (const [index, item] of received.items.entries()) {
          if (item.decision !== 'check') throw fail('invalid_selection', { path: `/items/${index}/decision` });
          if (item.previous) throw fail('invalid_selection', { path: `/items/${index}/previous` });
          // Nobody has confirmed a reference for a list that does not exist yet.
          if (item.reference) throw fail('invalid_selection', { path: `/items/${index}/reference`, message: REFERENCE_ONLY_MESSAGE });
        }
        // Nor has anything confirmed a reference for a list that does not exist yet.
        if (claimed) throw fail('invalid_selection', { path: '/referenceReceipts', message: RECEIPTS_ONLY_MESSAGE });
        return;
      }
      const stored = parseSource(current.text, 'shopping-list', path) as ShoppingList;
      const previousInputs = await validateStoredList(gh, head, stored, id, readInputs, checkedRevisions);
      const previous = normalizeList(stored);
      const kept = previous.referenceReceipts ?? [];
      if (claimed && !sameValue(claimed, kept)) throw fail('invalid_selection', { path: '/referenceReceipts', message: RECEIPTS_ONLY_MESSAGE });
      if(previous.shoppingListVersion!==next.shoppingListVersion)throw fail('format_downgrade',{message:'旧清单继续使用原格式；新标准身份请另建清单'});
      if (!sameValue(previous.basis, next.basis)) {
        const reconciled = reconcileShoppingList(previous, previousInputs, next.basis, inputs);
        // The reconciled list carries the saved receipts; the document is compared without them.
        const { referenceReceipts: _carried, ...plain } = normalizeList(reconciled.list);
        if (!sameValue(next, plain)) {
          // References never survive a basis change. When they are the only difference, name their rows instead of
          // asking for a review that has nothing left to review.
          const stale = next.items.filter(item => item.reference && !plain.items.find(value => value.ingredientRef === item.ingredientRef)?.reference);
          if (stale.length && sameValue(withoutReferences(next), withoutReferences(plain))) throw referenceStaleError(next, stale);
          throw new ReviewRequiredError(reconciled.reviewRequired);
        }
        return withReceipts(next, kept);
      }
      assertCandidates(received, fresh, 'invalid_selection');
      // This route keeps whatever reference is saved. A document that leaves the field out keeps it too; a different
      // value is refused on its own row, so clearing or changing one always goes through a confirmed preview.
      for (const [index, item] of received.items.entries()) {
        const normalized = next.items.find(value => value.ingredientRef === item.ingredientRef)!;
        const old = previous.items.find(value => value.ingredientRef === item.ingredientRef)!;
        if (sameValue(old, normalized)) continue;
        if (item.decision !== 'check' && !(item.snapshotRefs??[item.ingredientRef]).every(ref=>Object.hasOwn(inputs.ingredients,ref))) {
          throw fail('unresolved_reference', { path: `/items/${index}/ingredientRef` });
        }
        const applied = applyShoppingDecision(previous, item.ingredientRef, item.decision, item.bought)
          .items.find(value => value.ingredientRef === item.ingredientRef)!;
        if (sameValue(applied, normalized)) continue;
        if (item.reference !== undefined && !sameValue(item.reference, applied.reference)) {
          throw fail('invalid_selection', { path: `/items/${index}/reference`, message: REFERENCE_ONLY_MESSAGE });
        }
        const { reference, ...rest } = applied;
        if (reference && item.reference === undefined && sameValue(rest, normalized)) {
          normalized.reference = structuredClone(reference); continue;
        }
        throw fail('invalid_selection', { path: `/items/${index}/previous` });
      }
      return withReceipts(next, kept);
    },
  });
  return { ok: true, commit: outcome.commit, blobSha: outcome.blobSha, unchanged: outcome.unchanged, warnings: ctx.warnings };
}
