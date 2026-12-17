/** Dual-format API for the new flow. Numeric legacy screens retain AdminApi's strict v2 boundary. */
import type {
  AnyDish, AnyMenuPlan, AnyIngredient, Quantity, ReferenceChangeInput, ReferencePreview, ReferenceTemplate,
  ShoppingBasis, ShoppingList, TranslationPack,
} from '@canteenos/core';
import { isTranslationPack } from '@canteenos/core';
import { ApiError } from './types';
import type { ApiMode, Catalog, Source, WriteCondition, WriteResult } from './types';
import { HttpTransport, conditionHeaders } from './transport';
import type { HttpApiOptions } from './transport';
export type { AnyDish, AnyMenuPlan, ShoppingList } from '@canteenos/core';
export type TeamCatalog = Omit<Catalog, 'dishes'|'ingredients'> & { dishes: Record<string, AnyDish>;ingredients:Record<string,AnyIngredient> };
export interface ReadOptions { revision?: string; force?: boolean }
export interface ShoppingDecisionCounts { check: number; buy: number; available: number; bought: number }
export interface ShoppingListSummary { id: string; selection: ShoppingList['basis']['selection']; itemCount: number; decisionCounts: ShoppingDecisionCounts }
/** Read-only discovery, not a validated ShoppingList. Open through getShoppingList. */
export interface ShoppingListIndex { commit: string; items: ShoppingListSummary[]; nextCursor: string | null; skipped: number }
export interface ShoppingListIndexOptions { cursor?: string; force?: boolean }
export interface AssetQuery { revision: string; owner: string; pointer: string; force?: boolean }
export interface RevisionAsset { bytes: Blob; sourceRevision: string }
/** What a preview answers: the list's commit, the judged preview, and the digest a confirm must carry back. */
export interface ShoppingReferencePreviewResult { commit: string; preview: ReferencePreview; previewDigest: string }
/** One confirmed request: the sheet's list, version, blob and full basis, the key of this content, and its ready rows. */
export interface ShoppingReferenceConfirm {
  listId: string;
  shoppingListVersion: ShoppingList['shoppingListVersion'];
  expectedBlobSha: string;
  basis: ShoppingBasis;
  requestId: string;
  previewDigest: string;
  changes: ReferenceChangeInput[];
}
export interface ReferenceWriteResult extends WriteResult { replayed: boolean }
export type { ReferenceChangeInput, ReferencePreview, ReferenceTemplate };
export interface TeamApiOptions extends HttpApiOptions { mode?: 'real' | 'mock' }
export interface TeamMealsApi {
  readonly mode: ApiMode;
  /** Opaque auth lifetime for editor adapters; never a credential. */
  sessionKey(): number;
  hasSessionToken(): boolean;
  /** Pure observation for reload safety. null/absent means identity cannot yet be verified. */
  peekSessionKey?(): number | null;
  getPlan(id: string, opts?: ReadOptions): Promise<Source<AnyMenuPlan> | null>;
  getDish(id: string, opts?: ReadOptions): Promise<Source<AnyDish> | null>;
  getIngredient(id: string, opts?: ReadOptions): Promise<Source<AnyIngredient> | null>;
  getShoppingList(id: string, opts?: ReadOptions): Promise<Source<ShoppingList> | null>;
  listShoppingLists(opts?: ShoppingListIndexOptions): Promise<ShoppingListIndex>;
  getCatalog(opts?: ReadOptions): Promise<TeamCatalog>;
  getAsset(query: AssetQuery): Promise<RevisionAsset>;
  /** Same-version translation packs for frozen KB dishes (ADR-0013 §3); display-only, optional for injected adapters. */
  getTranslationPacks?(revision: string, dishRefs: readonly string[], opts?: { force?: boolean }): Promise<Record<string, TranslationPack>>;
  savePlan(id: string, plan: AnyMenuPlan, condition: WriteCondition): Promise<WriteResult>;
  saveDish(id: string, dish: AnyDish, condition: WriteCondition): Promise<WriteResult>;
  saveDishDraft(id: string, dish: AnyDish, condition: WriteCondition): Promise<WriteResult>;
  saveShoppingList(id: string, list: ShoppingList, condition: WriteCondition): Promise<WriteResult>;
  /** This list's fillable reference sheet, cut by the service from what is saved now. null: no such list. */
  getShoppingReferenceTemplate(id: string): Promise<ReferenceTemplate | null>;
  /** Judged by the service; reads the list and writes nothing. `picks` settles a name that several rows share, by the name and the row chosen. */
  previewShoppingReference(id: string, request: { template: ReferenceTemplate; transcript?: string; picks?: Record<string, number> }): Promise<ShoppingReferencePreviewResult>;
  /** One confirmed preview under the list's own lock. A retry carries the same requestId and content. */
  confirmShoppingReference(id: string, confirm: ShoppingReferenceConfirm, condition: { ifMatch: string }): Promise<ReferenceWriteResult>;
  dispose(): void;
}
export function requireRevision(revision: string): void {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new ApiError(400, 'invalid_revision', '');
}
function checkRevision(commit: unknown, revision?: string): void {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) throw new ApiError(502, 'bad_response', '');
  if (revision !== undefined && commit !== revision) throw new ApiError(502, 'revision_mismatch', '');
}

function indexCursor(value: unknown): {revision: string; offset: number} | null {
  const match = typeof value === 'string' ? /^v1\.([0-9a-f]{40})\.([1-9][0-9]*)$/.exec(value) : null;
  const offset = Number(match?.[2]);
  return match && Number.isSafeInteger(offset) && offset % 20 === 0 ? {revision:match[1]!, offset} : null;
}
function indexObject(value: unknown, keys: string): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.split(' ').includes(key));
}
function indexSelection(value: unknown): boolean {
  if (!Array.isArray(value) || !value.length) return false;
  const seen = new Set<string>();
  return value.every(row => {
    if (!indexObject(row, 'menuPlanRef date mealType') || typeof row.menuPlanRef !== 'string' || !/^[a-z][a-z0-9-]*$/.test(row.menuPlanRef)
      || typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
      || !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0, 10) !== row.date
      || typeof row.mealType !== 'string' || !['breakfast','lunch','dinner'].includes(row.mealType)) return false;
    const key = JSON.stringify([row.menuPlanRef, row.date, row.mealType]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
function readIndex(value: unknown, cursor: ReturnType<typeof indexCursor>): ShoppingListIndex {
  const invalid = () => new ApiError(502, 'bad_response', '');
  if (!indexObject(value, 'ok commit items nextCursor skipped') || value.ok !== true) throw invalid();
  checkRevision(value.commit, cursor?.revision);
  if (!Array.isArray(value.items) || !Number.isSafeInteger(value.skipped) || Number(value.skipped) < 0 || value.items.length + Number(value.skipped) > 20) throw invalid();
  const ids = new Set<string>();
  for (const item of value.items) {
    if (!indexObject(item, 'id selection itemCount decisionCounts') || typeof item.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(item.id)
      || ids.has(item.id) || !Number.isSafeInteger(item.itemCount) || Number(item.itemCount) < 0 || !indexSelection(item.selection)) throw invalid();
    const counts = item.decisionCounts;
    if (!indexObject(counts, 'check buy available bought')) throw invalid();
    const values = ['check','buy','available','bought'].map(key => counts[key]);
    if (!values.every(value => Number.isSafeInteger(value) && Number(value) >= 0)
      || values.reduce<number>((sum, value) => sum + Number(value), 0) !== item.itemCount) throw invalid();
    ids.add(item.id);
  }
  if (value.nextCursor !== null) {
    const next = indexCursor(value.nextCursor);
    if (!next || next.revision !== value.commit || next.offset !== (cursor?.offset ?? 0) + 20 || value.items.length + Number(value.skipped) !== 20) throw invalid();
  }
  const {ok: _ok, ...index} = value;
  return index as unknown as ShoppingListIndex;
}

class TeamHttpApi implements TeamMealsApi {
  readonly mode: ApiMode;
  private readonly transport: HttpTransport;
  private readonly cache = new Map<string, Promise<unknown>>();
  /** Live reads in flight only: translation packs come from the KB now, not from the immutable revision. */
  private readonly live = new Map<string, Promise<unknown>>();
  private writeGeneration = 0;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeMutation: () => void;
  constructor(base: string, opts: TeamApiOptions) {
    this.mode = base.trim() ? opts.mode ?? 'real' : 'unconfigured';
    this.transport = new HttpTransport(base.trim(), opts);
    this.unsubscribe = this.transport.onSessionChange(() => { this.cache.clear(); this.live.clear(); });
    this.unsubscribeMutation = this.transport.onMutation(() => { this.writeGeneration++; this.cache.clear(); this.live.clear(); });
  }
  sessionKey(): number { return this.transport.sessionKey(); }
  hasSessionToken(): boolean { return this.transport.hasSessionToken(); }
  peekSessionKey(): number | null { return this.transport.peekSessionKey(); }
  dispose(): void { this.cache.clear(); this.live.clear(); this.unsubscribe(); this.unsubscribeMutation(); this.transport.dispose(); }
  private query(opts: ReadOptions): string {
    if (opts.revision === undefined) return '';
    requireRevision(opts.revision); return `?revision=${opts.revision}`;
  }
  private async cached<T>(key: string, force: boolean | undefined, load: () => Promise<T>): Promise<T> {
    const session = this.transport.sessionKey();
    // Credential values never appear in keys; the monotonic session generation partitions them.
    const fullKey = JSON.stringify([session, key]);
    let promise = !force ? this.cache.get(fullKey) as Promise<T> | undefined : undefined;
    if (!promise) {
      const generation = this.writeGeneration;
      promise = load();
      this.cache.set(fullKey, promise);
      const pending = promise;
      promise.then(() => {
        if ((generation !== this.writeGeneration || session !== this.transport.sessionKey()) && this.cache.get(fullKey) === pending) this.cache.delete(fullKey);
      }, () => { if (this.cache.get(fullKey) === pending) this.cache.delete(fullKey); });
    }
    const result = await promise;
    if (session !== this.transport.sessionKey()) throw new ApiError(0, 'session_changed', '');
    return structuredClone(result);
  }
  /**
   * A read whose answer can change without a new commit. Callers asking at the same time share one request; the next
   * page that asks gets a new answer, so a CLI translation or withdrawal shows when a page is opened again.
   */
  private async fresh<T>(key: string, load: () => Promise<T>): Promise<T> {
    const session = this.transport.sessionKey();
    const fullKey = JSON.stringify([session, key]);
    let promise = this.live.get(fullKey) as Promise<T> | undefined;
    if (!promise) {
      promise = load();
      this.live.set(fullKey, promise);
      const pending = promise;
      const settle = () => { if (this.live.get(fullKey) === pending) this.live.delete(fullKey); };
      promise.then(settle, settle);
    }
    const result = await promise;
    if (session !== this.transport.sessionKey()) throw new ApiError(0, 'session_changed', '');
    return structuredClone(result);
  }
  private async source<T>(kind: string, id: string, opts: ReadOptions = {}): Promise<Source<T> | null> {
    const path = `/source/${kind}/${encodeURIComponent(id)}${this.query(opts)}`;
    return this.cached(path, opts.force, async () => {
      try {
        const body = await this.transport.request<Source<T>>({method:'GET',path});
        checkRevision(body.commit, opts.revision);
        if (typeof body.blobSha !== 'string' || !body.blobSha || !body.content || typeof body.content !== 'object') throw new ApiError(502, 'bad_response', '');
        return {content:body.content,blobSha:body.blobSha,commit:body.commit};
      } catch (err) {
        if (err instanceof ApiError && err.status === 404 && err.code === 'not_found') return null;
        throw err;
      }
    });
  }
  getPlan(id: string, opts?: ReadOptions): Promise<Source<AnyMenuPlan> | null> { return this.source('plan',id,opts); }
  getDish(id: string, opts?: ReadOptions): Promise<Source<AnyDish> | null> { return this.source('dish',id,opts); }
  getIngredient(id: string, opts?: ReadOptions): Promise<Source<AnyIngredient> | null> { return this.source('ingredient',id,opts); }
  getShoppingList(id: string, opts?: ReadOptions): Promise<Source<ShoppingList> | null> { return this.source('shopping-list',id,opts); }
  async listShoppingLists(opts: ShoppingListIndexOptions = {}): Promise<ShoppingListIndex> {
    const cursor = opts.cursor === undefined ? null : indexCursor(opts.cursor);
    if (opts.cursor !== undefined && !cursor) throw new ApiError(400, 'invalid_selection', '');
    const path = `/shopping-lists${opts.cursor === undefined ? '' : `?cursor=${encodeURIComponent(opts.cursor)}`}`;
    return this.cached(path, opts.force, async () => readIndex(await this.transport.request<unknown>({method:'GET',path}), cursor));
  }
  async getCatalog(opts: ReadOptions = {}): Promise<TeamCatalog> {
    const path = `/catalog${this.query(opts)}`;
    return this.cached(path, opts.force, async () => {
      let cursor: string | null = null;
      const seen = new Set<string>();
      let catalog: TeamCatalog | null = null;
      do {
        const pagePath: string = cursor ? `/catalog?cursor=${encodeURIComponent(cursor)}` : path;
        const body: TeamCatalog & {ok?: unknown;nextCursor?: string | null} = await this.transport.request<TeamCatalog & {ok?: unknown;nextCursor?: string | null}>({method:'GET',path:pagePath});
        checkRevision(body.commit, opts.revision ?? catalog?.commit);
        if (!catalog) catalog={commit:body.commit,dishes:{},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}};
        Object.assign(catalog.dishes,body.dishes);
        Object.assign(catalog.ingredients,body.ingredients);
        catalog.techniques.push(...body.techniques);
        catalog.suppliers.push(...body.suppliers);
        for (const key of ['machine','human','stale'] as const) catalog.translations[key]+=body.translations[key];
        cursor=body.nextCursor ?? null;
        if (cursor) {
          if (!new RegExp(`^v1\\.${catalog.commit}\\.[1-9][0-9]*$`).test(cursor) || seen.has(cursor)) throw new ApiError(502,'bad_response','');
          seen.add(cursor);
        }
      } while (cursor);
      catalog!.suppliers=[...new Set(catalog!.suppliers)].sort();
      return catalog!;
    });
  }
  async getAsset(query: AssetQuery): Promise<RevisionAsset> {
    requireRevision(query.revision);
    const params = new URLSearchParams({revision:query.revision,owner:query.owner,pointer:query.pointer});
    const path = `/asset?${params}`;
    return this.cached(path, query.force, () => this.transport.asset(path,query.revision));
  }
  /** Never kept beyond the request: packs are built live from KB translations, which change for the same revision. */
  async getTranslationPacks(revision: string, dishRefs: readonly string[], _opts: { force?: boolean } = {}): Promise<Record<string, TranslationPack>> {
    requireRevision(revision);
    const refs = [...new Set(dishRefs)].filter(ref => /^kb-[0-9a-f]{32}-v[1-9][0-9]*$/.test(ref)).sort();
    const packs: Record<string, TranslationPack> = {};
    for (let start = 0; start < refs.length; start += 60) {
      const chunk = refs.slice(start, start + 60);
      const path = `/translation-packs?${new URLSearchParams([['revision', revision], ...chunk.map(ref => ['dish', ref])])}`;
      const body = await this.fresh(path, () => this.transport.request<{ commit: unknown; packs?: unknown }>({ method: 'GET', path }));
      checkRevision(body.commit, revision);
      if (body.packs && typeof body.packs === 'object') {
        for (const [ref, pack] of Object.entries(body.packs as Record<string, unknown>)) if (chunk.includes(ref) && isTranslationPack(pack) && pack.dishRef === ref) packs[ref] = pack;
      }
    }
    return packs;
  }
  private async write(path: string, content: unknown, condition: WriteCondition): Promise<WriteResult> {
    const result = await this.transport.request<WriteResult>({method:'POST',path,json:content,headers:conditionHeaders(condition)});
    checkRevision(result.commit);
    if (typeof result.blobSha !== 'string' || !result.blobSha || typeof result.unchanged !== 'boolean') throw new ApiError(502,'bad_response','');
    return {commit:result.commit,blobSha:result.blobSha,unchanged:result.unchanged,warnings:result.warnings ?? []};
  }
  savePlan(id: string, plan: AnyMenuPlan, condition: WriteCondition): Promise<WriteResult> { return this.write(`/plan/${encodeURIComponent(id)}`,plan,condition); }
  saveDish(id: string, dish: AnyDish, condition: WriteCondition): Promise<WriteResult> { return this.write(`/dish/${encodeURIComponent(id)}`,dish,condition); }
  saveDishDraft(id: string, dish: AnyDish, condition: WriteCondition): Promise<WriteResult> { return this.write(`/dish/${encodeURIComponent(id)}/draft`,dish,condition); }
  saveShoppingList(id: string, list: ShoppingList, condition: WriteCondition): Promise<WriteResult> { return this.write(`/shopping-list/${encodeURIComponent(id)}`,list,condition); }
  async getShoppingReferenceTemplate(id: string): Promise<ReferenceTemplate | null> {
    const path=`/shopping-list/${encodeURIComponent(id)}/reference-template`;
    try { return readReferenceTemplate(await this.transport.request<unknown>({method:'GET',path}),id); }
    catch (err) { if (err instanceof ApiError && err.status===404 && err.code==='not_found') return null; throw err; }
  }
  async previewShoppingReference(id: string, request: { template: ReferenceTemplate; transcript?: string; picks?: Record<string, number> }): Promise<ShoppingReferencePreviewResult> {
    const path=`/shopping-list/${encodeURIComponent(id)}/reference/preview`;
    return readReferencePreview(await this.transport.request<unknown>({method:'POST',path,json:request}),id);
  }
  async confirmShoppingReference(id: string, confirm: ShoppingReferenceConfirm, condition: { ifMatch: string }): Promise<ReferenceWriteResult> {
    if (!REFERENCE_REQUEST.test(confirm.requestId) || condition.ifMatch!==confirm.expectedBlobSha) throw new ApiError(400,'invalid_selection','');
    const result=await this.transport.request<ReferenceWriteResult>({method:'POST',path:`/shopping-list/${encodeURIComponent(id)}/reference`,json:confirm,headers:conditionHeaders(condition)});
    checkRevision(result.commit);
    if (typeof result.blobSha!=='string' || !result.blobSha || typeof result.unchanged!=='boolean' || typeof result.replayed!=='boolean') throw new ApiError(502,'bad_response','');
    return {commit:result.commit,blobSha:result.blobSha,unchanged:result.unchanged,replayed:result.replayed,warnings:result.warnings ?? []};
  }
}
const REFERENCE_SHEET='shopping-reference-draft/1',REFERENCE_JUDGEMENT='shopping-reference-preview/1';
const REFERENCE_REQUEST=/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/,REFERENCE_UNITS=['g','kg','ml','l','pcs','pack','tbsp','tsp','pinch'];
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
/** A positive number in a canonical unit, or the "not yet" shape of an unconfirmed amount. */
function referenceQuantity(value:unknown,strict=true):value is Quantity{
  return isRecord(value)&&typeof value.unit==='string'&&REFERENCE_UNITS.includes(value.unit)&&(strict
    ?typeof value.value==='number'&&Number.isFinite(value.value)&&value.value>0
    :value.value===undefined||(typeof value.value==='number'&&Number.isFinite(value.value)));
}
const referenceStrings=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(item=>typeof item==='string');
/** The service's sheet, read strictly: the page types into these rows and must not crash on a bad answer. */
function readReferenceTemplate(value:unknown,id:string):ReferenceTemplate{
  const invalid=()=>new ApiError(502,'bad_response','');
  if(!isRecord(value)||value.ok!==true||!isRecord(value.template))throw invalid();
  checkRevision(value.commit);
  const sheet=value.template;
  if(sheet.format!==REFERENCE_SHEET||sheet.listId!==id||(sheet.shoppingListVersion!=='1'&&sheet.shoppingListVersion!=='2')
    ||typeof sheet.expectedBlobSha!=='string'||!sheet.expectedBlobSha||sheet.requestId!==null||!isRecord(sheet.basis)||!Array.isArray(sheet.items))throw invalid();
  for(const item of sheet.items){
    if(!isRecord(item)||!Number.isSafeInteger(item.row)||typeof item.ingredientRef!=='string'||!referenceStrings(item.snapshotRefs)&&item.snapshotRefs!==undefined
      ||!['keep','set','clear'].includes(String(item.operation))||(item.quantity!==null&&!referenceQuantity(item.quantity,false))
      ||![item.dish,item.label,item.original].every(field=>typeof field==='string'))throw invalid();
    if(item.operation==='set'&&!referenceQuantity(item.quantity))throw invalid();
    if(item.operation!=='set'&&item.quantity!==null)throw invalid();
  }
  return sheet as unknown as ReferenceTemplate;
}
function readReferencePreview(value:unknown,id:string):ShoppingReferencePreviewResult{
  const invalid=()=>new ApiError(502,'bad_response','');
  if(!isRecord(value)||value.ok!==true||!isRecord(value.preview)||!/^[0-9a-f]{64}$/.test(String(value.previewDigest)))throw invalid();
  checkRevision(value.commit);
  const preview=value.preview;
  if(preview.format!==REFERENCE_JUDGEMENT||preview.listId!==id||typeof preview.ready!=='boolean'||!isRecord(preview.basis)
    ||!Array.isArray(preview.changes)||!Array.isArray(preview.notes))throw invalid();
  const changes:unknown[]=preview.changes,notes:unknown[]=preview.notes;
  const everyRow=(test:(change:Record<string,unknown>)=>boolean)=>changes.every((change:unknown)=>isRecord(change)&&test(change));
  // "ready" is the service's whole verdict: at least one change and every one of them ready to save.
  if(preview.ready!==(changes.length>0&&everyRow(change=>change.status==='ready')))throw invalid();
  for(const change of changes){
    if(!isRecord(change)||typeof change.ingredientRef!=='string'||!['set','clear'].includes(String(change.operation))||!['dictation','manual'].includes(String(change.origin))
      ||!['ready','needs-input','rejected'].includes(String(change.status))||!referenceStrings(change.reasons)||typeof change.quote!=='string'
      ||!Number.isSafeInteger(change.row)||typeof change.label!=='string'||typeof change.dish!=='string')throw invalid();
    if(change.quantity!==undefined&&!referenceQuantity(change.quantity))throw invalid();
    if(change.status==='ready'&&change.operation==='set'&&!referenceQuantity(change.quantity))throw invalid();
  }
  for(const note of notes)if(!isRecord(note)||typeof note.code!=='string'||typeof note.quote!=='string')throw invalid();
  return value as unknown as ShoppingReferencePreviewResult;
}
/** Mock mode must be explicitly chosen and supply a mock network; unset Worker never creates a writable list. */
export function createTeamMealsApi(base: string, opts: TeamApiOptions = {}): TeamMealsApi {
  if (opts.mode === 'mock' && !opts.fetch) throw new ApiError(0,'mock_transport_required','');
  return new TeamHttpApi(base,opts);
}
let instance: TeamMealsApi | undefined;
export function getTeamMealsApi(): TeamMealsApi {
  const raw: unknown = import.meta.env.VITE_WORKER_URL;
  return instance ??= createTeamMealsApi(typeof raw === 'string' ? raw : '');
}
