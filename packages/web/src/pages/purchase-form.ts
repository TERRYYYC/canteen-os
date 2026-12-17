/** Page controller: C2 owns derivations and fixed handles; C1 is the only document store. */
import { normalizeSelection, type ClearedShoppingReference, type ReferenceTemplate, type ShoppingBasis, type ShoppingDecision, type ShoppingItem, type ShoppingList } from '@canteenos/core';
import type { ShoppingReferenceConfirm, ShoppingReferencePreviewResult, TeamMealsApi } from '../api/team-meals';
export type { ShoppingReferenceConfirm, ShoppingReferencePreviewResult, ReferenceTemplate as ShoppingReferenceTemplate };
import { ApiError, type Source } from '../api/types';
import { createEditSession } from '../view-models/edit-session';
import { createTeamMealsViewModel, type SavedTeamMealsView, type SavedViewRequest, type ShoppingListView, type ShoppingReviewView } from '../view-models/team-meals';

/** Presentation metadata only. Current list body lives exclusively in the C1 session. */
export interface PurchaseReview {
  previous: SavedTeamMealsView;
  added: string[];
  removed: ShoppingItem[];
  reviewRequired: string[];
  retained: string[];
  /** References a basis change dropped from rows still in the list; the page names them instead of forgetting quietly. */
  referencesCleared: ClearedShoppingReference[];
}
export type PurchaseConflict = ShoppingListView;
const sameBasis = (a: ShoppingBasis, b: ShoppingBasis): boolean => a.sourceRevision === b.sourceRevision &&
  JSON.stringify(normalizeSelection(a.selection)) === JSON.stringify(normalizeSelection(b.selection));
const handleBasis = (view: SavedTeamMealsView): ShoppingBasis => ({ sourceRevision: view.sourceRevision, selection: view.projection.selection });
/**
 * The list as this page holds it: without the receipts of confirmed references. They belong to the saved list
 * and the service keeps them itself. A document that carries them back is refused once they are no longer
 * exactly the saved ones, and after many confirms it is too large to send at all.
 */
const held = (source: Source<ShoppingList>): Source<ShoppingList> => {
  if (!Object.hasOwn(source.content, 'referenceReceipts')) return source;
  const { referenceReceipts: _kept, ...content } = source.content;
  return { ...source, content };
};
const reviewMetadata = (review: ShoppingReviewView): PurchaseReview => ({ previous: review.previous,
  ...structuredClone({ added: review.result.added, removed: review.result.removed, reviewRequired: review.result.reviewRequired, retained: review.result.retained,
    referencesCleared: review.result.referencesCleared ?? [] }),
});

export function createPurchaseForm(api: TeamMealsApi, options: { at: string }) {
  const at = options.at;
  const auth = api.sessionKey();
  const vm = createTeamMealsViewModel(api);
  const metadata = new Map<string, { basis: SavedTeamMealsView; review: PurchaseReview | null }>();
  const comparisons = new WeakMap<PurchaseConflict, { id: string; source: Source<ShoppingList>; basis: SavedTeamMealsView }>();
  let sequence = 0;
  let sealed = false;
  const session = createEditSession<ShoppingList>({
    mode: () => api.mode, authSession: () => api.sessionKey(),
    peekAuthSession: () => api.peekSessionKey?.(),
    save: (identity, body, condition) => api.saveShoppingList(identity.id, body, condition),
    // A verification compares what is saved with what was sent and with what was held before. The page sends the list
    // without the receipts the service keeps, so the session reads it back the same way, at the service's own commit and blob.
    read: async (identity, opts) => {
      const source = await api.getShoppingList(identity.id, opts);
      return source ? held(source) : source;
    },
  });
  function guard(): void {
    if (sealed || api.sessionKey() !== auth) {
      sealed = true; metadata.clear(); vm.dispose();
      session.getState();
      throw new ApiError(0, 'session_changed', '');
    }
  }
  function current() {
    guard();
    const state = session.getState();
    const record = state.phase !== 'closed' && state.identity ? metadata.get(state.identity.id) : undefined;
    return { state, record };
  }
  function canDecide(): boolean {
    const { state, record } = current();
    return !!record && !!state.draft && !!state.source && !state.operationId && state.phase !== 'conflict' &&
      sameBasis(state.source.content.basis, state.draft.basis) && sameBasis(state.draft.basis, handleBasis(record.basis));
  }
  function canRebase(): boolean {
    const { state, record } = current();
    return !!record && !!state.source && !!state.draft && !state.dirty && !state.operationId && state.phase !== 'conflict';
  }
  function bindingMatches(): boolean {
    const { state, record } = current();
    return !!record && !!state.draft && sameBasis(state.draft.basis, handleBasis(record.basis));
  }
  function loadTicket(isCurrent: () => boolean) {
    const ticket = ++sequence;
    return () => {
      guard();
      return ticket === sequence && isCurrent();
    };
  }
  function editTicket(isCurrent: () => boolean = () => true) {
    const start = session.getState(), live = loadTicket(isCurrent);
    return () => {
      if (!live()) return false;
      const state = session.getState();
      return state.contextId === start.contextId && state.identity?.id === start.identity?.id &&
        state.generation === start.generation && state.operationId === start.operationId &&
        state.source?.blobSha === start.source?.blobSha;
    };
  }
  /**
   * The list document this controller holds, apart from the page bound to it: the same list, unedited and idle, under the
   * blob it was saved as when the ticket was cut. A page left for the list's own detail and back is another view of this
   * same document. A list edited or saved again since is not, nor is a list no page holds at the moment.
   */
  function documentTicket() {
    const start = session.getState(), id = start.identity?.id, generation = start.generation, blob = start.source?.blobSha;
    return () => {
      if (id === undefined || !canRebase()) return false;
      const state = session.getState();
      return state.identity?.id === id && state.generation === generation && state.source?.blobSha === blob;
    };
  }
  /**
   * Re-read the saved list and adopt it, only while this document is clean and idle and `unchanged()` still holds after
   * the read: the page's own view, or only the document. False when it is not, when the page moved on, or when a newer
   * local edit arrived meanwhile.
   */
  async function adoptSaved(unchanged: () => boolean): Promise<boolean> {
    if (!canRebase()) return false;
    const { record } = current(), id = session.getState().identity!.id;
    const loaded = await vm.loadList(id, { at, force: true });
    if (!unchanged() || !loaded || !canRebase()) return false;
    // The saved list comes with what it shows now, so it is always adopted. The saved list may have been
    // re-based by someone else; its saved basis comes with it, and the review belongs to the basis it reviewed.
    const same = sameBasis(handleBasis(loaded.basis), handleBasis(record!.basis));
    const priorBasis = record!.basis, priorReview = record!.review;
    record!.basis = loaded.basis;
    if (!same) record!.review = null;
    const source = held(loaded.source);
    if (!session.replace(source.content, source)) {
      record!.basis = priorBasis; record!.review = priorReview; return false;
    }
    return true;
  }
  /**
   * Re-read the saved list and adopt it, only while this document is clean and idle. False when it is not,
   * when the page moved on, or when a newer local edit arrived meanwhile.
   */
  async function refreshSaved(isCurrent: () => boolean = () => true): Promise<boolean> {
    if (!canRebase()) return false;
    const live = editTicket(isCurrent);
    return adoptSaved(live);
  }
  return {
    api, session,
    get basis(): SavedTeamMealsView | null { return current().record?.basis ?? null; },
    get review(): PurchaseReview | null {
      const value = current().record?.review;
      return value ? { previous: value.previous, ...structuredClone({ added: value.added, removed: value.removed, reviewRequired: value.reviewRequired, retained: value.retained,
        referencesCleared: value.referencesCleared }) } : null;
    },
    get canDecide(): boolean { return canDecide(); },
    get canRebase(): boolean { return canRebase(); },
    /** A reference is confirmed against the saved blob: the same clean, idle, saved document a rebase needs. */
    get canReference(): boolean { return canRebase(); },
    async load(id: string, isCurrent: () => boolean = () => true): Promise<SavedTeamMealsView | null> {
      guard();
      const live = loadTicket(isCurrent), known = metadata.get(id);
      if (known) {
        if (!live()) return null;
        const state = session.getState();
        if (state.identity?.id === id && state.phase !== 'closed') session.refreshView();
        else session.open({ kind: 'shopping-list', id }, vm.createList(id, known.basis), null);
        return known.basis;
      }
      const loaded = await vm.loadList(id, { at });
      if (!live() || !loaded) return null;
      const source = held(loaded.source);
      metadata.set(id, { basis: loaded.basis, review: null });
      session.open({ kind: 'shopping-list', id }, source.content, source);
      return loaded.basis;
    },
    /** Derive all-check from a genuine C2 saved handle. Saving is a separate explicit action. */
    async create(id: string, request: SavedViewRequest, isCurrent: () => boolean = () => true): Promise<SavedTeamMealsView | null> {
      guard();
      if (metadata.has(id)) throw new ApiError(409, 'conflict', '');
      const live = loadTicket(isCurrent);
      const basis = await vm.loadSaved(request);
      if (!live()) return null;
      const list = vm.createList(id, basis);
      metadata.set(id, { basis, review: null });
      session.open({ kind: 'shopping-list', id }, list, null);
      return basis;
    },
    /** A clean acknowledged old body is mandatory; never quietly save it as part of rebase. */
    async rebase(request: SavedViewRequest, isCurrent: () => boolean = () => true): Promise<PurchaseReview | null> {
      if (!canRebase()) return null;
      const { state, record } = current(), live = editTicket(isCurrent);
      const capturedRequest = {...structuredClone(request),shoppingListVersion:state.source!.content.shoppingListVersion};
      const next = await vm.loadSaved(capturedRequest);
      if (!live()) return null;
      const reviewed = await vm.reviewList(state.source!.content, next, { at: capturedRequest.at, force: true });
      if (!live()) return null;
      // Bind the genuine next handle before C1 emits so observers see a consistent basis/body pair.
      const oldBasis = record!.basis, oldReview = record!.review;
      record!.basis = next; record!.review = reviewMetadata(reviewed);
      if (!session.edit(reviewed.result.list, state.contextId)) {
        record!.basis = oldBasis; record!.review = oldReview; return null;
      }
      return { previous: reviewed.previous, ...structuredClone({ added: reviewed.result.added, removed: reviewed.result.removed, reviewRequired: reviewed.result.reviewRequired, retained: reviewed.result.retained,
        referencesCleared: reviewed.result.referencesCleared ?? [] }) };
    },
    /** The sheet as the service cuts it from what is saved now. null: no saved list is open, or the page moved on. */
    async referenceTemplate(isCurrent: () => boolean = () => true): Promise<ReferenceTemplate | null> {
      guard();
      const live = loadTicket(isCurrent), id = current().state.identity?.id;
      if (!id) return null;
      const template = await api.getShoppingReferenceTemplate(id);
      return live() ? template : null;
    },
    /**
     * The service judges the words and the typed rows; nothing is written. `picks` names, for a name that several
     * rows share, the row the cook meant; the service judges that row under the scope the words stated.
     */
    async previewReference(template: ReferenceTemplate, transcript: string | undefined, isCurrent: () => boolean = () => true, picks: Record<string, number> = {}): Promise<ShoppingReferencePreviewResult | null> {
      guard();
      const live = loadTicket(isCurrent), id = current().state.identity?.id;
      if (!id) return null;
      const result = await api.previewShoppingReference(id, { template, ...(transcript ? { transcript } : {}), ...(Object.keys(picks).length ? { picks } : {}) });
      // A preview of another list is not this document's, whatever the service meant to answer.
      return live() && result.preview.listId === id ? result : null;
    },
    /**
     * Save one confirmed preview under the list's lock. null: nothing was sent, because the document is not clean and
     * idle, or because the list this controller holds is not the one the request was cut from.
     * What the service answered is returned whatever page is shown now. A request that was sent is the list's: the page
     * that sent it may have been left for the list's own detail and back, and its answer is not that page's to keep.
     * `reread` says whether the saved list was read back into the document the request was cut from: the same list,
     * unedited and idle, under the same saved blob, and held by a page at that moment. When it is false the answer
     * stands, and only the reading back is left, for a page that holds the list.
     * A retry of the same request is the caller's: it keeps its own key, and the service answers a retry without writing again.
     * `again` is such a retry. The page may have read the list again since the request was cut and hold another blob:
     * that is not compared, for the service knows the request by its ID and judges it before any lock. A first confirm
     * is checked against the blob the page holds, as before.
     */
    async confirmReference(confirm: ShoppingReferenceConfirm, again = false): Promise<{ replayed: boolean; reread: boolean } | null> {
      if (!canRebase()) return null;
      const { state } = current(), id = state.identity!.id;
      if (confirm.listId !== id || (!again && confirm.expectedBlobSha !== state.source!.blobSha)) return null;
      // Cut before the request goes. What is read back afterwards is the document it was cut from, whichever page is bound
      // to it now. Adopting the saved list is itself a change of this document, so it is judged before that, not after.
      const unchanged = documentTicket();
      const result = await api.confirmShoppingReference(id, confirm, { ifMatch: confirm.expectedBlobSha });
      const reread = unchanged() && await adoptSaved(unchanged).catch(() => false);
      return { replayed: result.replayed, reread };
    },
    refreshSaved,
    /**
     * The saved list is read again into the document this controller holds, whichever page is bound to it now, only while
     * that document is `id`: the list the caller's request was cut from. Another list held meanwhile is not read, and
     * is not touched: false says so.
     */
    async refreshSavedDocument(id: string): Promise<boolean> { return session.getState().identity?.id === id ? adoptSaved(documentTicket()) : false; },
    /** False means wait for creation/rebase acknowledgement or the unresolved save/conflict. */
    decide(ingredientRef: string, decision: ShoppingDecision, bought?: boolean, contextId = session.getState().contextId): boolean {
      if (!canDecide()) return false;
      const { state, record } = current();
      if (state.contextId !== contextId) return false;
      const next = vm.decide(state.draft!, record!.basis, ingredientRef, decision, bought);
      return session.edit(next, contextId);
    },
    async save(contextId = session.getState().contextId) {
      if (!bindingMatches()) return null;
      return session.save(contextId);
    },
    async compareRemote(isCurrent: () => boolean = () => true): Promise<PurchaseConflict | null> {
      const { state } = current();
      if (!state.identity || state.operationId || state.phase !== 'conflict') return null;
      const live = editTicket(isCurrent);
      const remote = await vm.loadList(state.identity.id, { at, force: true });
      if (!live() || !remote) return null;
      // The returned object is presentation only; adoption uses this captured source and real handle.
      const source = held(remote.source);
      const result = { source: structuredClone(source), basis: remote.basis };
      comparisons.set(result, { id: state.identity.id, source: structuredClone(source), basis: remote.basis });
      return result;
    },
    /** Different-basis keep-local means keep local scope, re-review remote decisions through core. */
    async adoptRemote(remote: PurchaseConflict, choice: 'remote' | 'keep-local', isCurrent: () => boolean = () => true): Promise<boolean> {
      const { state, record } = current(), captured = comparisons.get(remote);
      if (!captured || !record || !state.identity || captured.id !== state.identity.id || state.operationId || state.phase !== 'conflict') return false;
      const live = editTicket(isCurrent);
      let nextBody: ShoppingList, nextBasis: SavedTeamMealsView, nextReview: PurchaseReview | null;
      if (choice === 'remote') {
        nextBody = captured.source.content; nextBasis = captured.basis; nextReview = null;
      } else if (sameBasis(state.draft!.basis, captured.source.content.basis)) {
        nextBody = state.draft!; nextBasis = captured.basis; nextReview = record.review;
      } else {
        const reviewed = await vm.reviewList(captured.source.content, record.basis, { at, force: true });
        if (!live()) return false;
        nextBody = reviewed.result.list; nextBasis = record.basis; nextReview = reviewMetadata(reviewed);
      }
      if (!live()) return false;
      const previousBasis = record.basis, previousReview = record.review;
      record.basis = nextBasis; record.review = nextReview;
      if (!session.replace(nextBody, captured.source, state.contextId)) {
        record.basis = previousBasis; record.review = previousReview; return false;
      }
      comparisons.delete(remote);
      return true;
    },
    /** C1 performs current + exact-commit force reads; this method never writes. */
    async reconcileUnknown(contextId = session.getState().contextId) { guard(); return session.reconcileUnknown(contextId); },
    async getAsset(owner: string, pointer: string) {
      const { record } = current();
      if (!record || !bindingMatches()) throw new ApiError(0, 'basis_mismatch', '');
      return vm.getAsset(record.basis, { owner, pointer });
    },
    refresh(): number { guard(); ++sequence; return session.refreshView(); },
    detach(): void { guard(); ++sequence; session.invalidate(); },
    /** Unresolved writes keep this controller/VM alive for recovery when the user returns. */
    dispose(): boolean {
      if (!session.dispose()) return false;
      ++sequence; sealed = true; metadata.clear(); vm.dispose(); return true;
    },
  };
}
