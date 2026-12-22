/** Page-owned form adapter. C1 remains the sole owner of document/save state. */
import { upgradeMenuPlan, weekStartOfPlanId, type AnyMenuPlan, type MealType, type MenuPlanV3 } from '@canteenos/core';
import type { TeamMealsApi, TeamCatalog } from '../../api/team-meals';
import type { Source } from '../../api/types';
import { createEditSession } from '../../view-models/edit-session';
import { parseServingsInput } from './servings-input';
import { connectPlanImport } from './plan-import';
import { localDateIso } from '../../local-date';

export function toSavePlan(s: { plan: AnyMenuPlan }): MenuPlanV3 { return upgradeMenuPlan(s.plan); }

const MEAL_ORDER: Record<MealType, number> = { breakfast: 0, lunch: 1, dinner: 2 };
const DEFAULT_PLANNED_SERVINGS = 1;

/** Use kitchen order for both display and repeat hints. Never reorder the saved rows. */
type Slot = Pick<AnyMenuPlan['meals'][number], 'date' | 'mealType'>;
export function compareMealTime(a: Slot, b: Slot): number {
  return a.date.localeCompare(b.date) || MEAL_ORDER[a.mealType] - MEAL_ORDER[b.mealType];
}

interface PlanTurn {
  readonly nth: number;
  readonly previous?: Slot;
}

export interface PlanHints {
  /** Rows that have a dish. */
  readonly dishes: number;
  /** Different dishRef values. */
  readonly different: number;
  /** dishRef values that appear more than once. */
  readonly repeated: number;
  /** A repeat on the same day is identified by the previous meal, not just the date. */
  readonly turns: ReadonlyMap<number, PlanTurn>;
}

/** Recomputed from the plan being edited, saved or not. It never reads another plan. */
export function planHints(plan: AnyMenuPlan): PlanHints {
  const byDish = new Map<string, number[]>();
  plan.meals.forEach((meal, index) => { if (meal.dishRef) byDish.set(meal.dishRef, [...(byDish.get(meal.dishRef) ?? []), index]); });
  const turns = new Map<number, PlanTurn>();
  let repeated = 0, dishes = 0;
  for (const indices of byDish.values()) {
    dishes += indices.length;
    if (indices.length < 2) continue;
    repeated++;
    const ordered = [...indices].sort((a, b) => compareMealTime(plan.meals[a]!, plan.meals[b]!) || a - b);
    ordered.forEach((index, at) => {
      const previous = at > 0 ? plan.meals[ordered[at - 1]!] : undefined;
      turns.set(index, { nth: at + 1, previous });
    });
  }
  return { dishes, different: byDish.size, repeated, turns };
}

export function createPlanForm(api: TeamMealsApi, options: { beginRead?(id: string): { finish(failed: boolean): void }; remapRows?(id:string,order:number[],named?:readonly boolean[]):()=>void } = {}) {
  async function read<T>(id: string, request: () => Promise<T>): Promise<T> {
    const operation = options.beginRead?.(id);
    try { const value = await request(); operation?.finish(false); return value; }
    catch (error) { operation?.finish(true); throw error; }
  }
  const session = createEditSession<AnyMenuPlan>({
    mode: () => api.mode, authSession: () => api.sessionKey(),
    peekAuthSession: () => api.peekSessionKey?.(),
    save: (identity, body, condition) => api.savePlan(identity.id, body, condition),
    read: (identity, options) => api.getPlan(identity.id, options),
  });
  const known = new Set<string>();
  connectPlanImport(api,(id,merge,live)=>{
    if(!known.has(id))return 'absent';
    // open resumes the real record, including detached pending/unknown/conflict state.
    session.open({kind:'plan',id},{schemaVersion:'3',meals:[]},null);
    const state=session.getState();
    if(!live()||state.phase==='closed'||state.identity?.id!==id||!state.draft)return 'rejected';
    const {plan,order,named}=merge(state.draft),restore=options.remapRows?.(id,order,named);
    let accepted=false;
    try{accepted=live()&&session.edit(plan,state.contextId);return accepted?'applied':'rejected';}
    finally{if(!accepted)restore?.();}
  });
  // Catalogs are versioned data, never metadata owned by a plan id.
  const catalogs = new Map<string, TeamCatalog>();
  const pending = new Map<string, Promise<TeamCatalog>>();
  let sequence = 0;
  const loadCatalog = async (force = false): Promise<TeamCatalog> => {
    const state = session.getState(), auth = api.sessionKey();
    const revision = state.source?.commit;
    const key = revision ?? 'current-unsaved';
    if (!force && catalogs.has(key)) return catalogs.get(key)!;
    if (pending.has(key)) return pending.get(key)!;
    const request = read(state.identity!.id, () => api.getCatalog({...(revision ? {revision} : {}), ...(force ? {force:true} : {})})).then(catalog => {
      if (revision && catalog.commit !== revision) throw new Error('catalog_revision_mismatch');
      if (auth === api.sessionKey()) catalogs.set(key,catalog);
      return catalog;
    }).finally(() => pending.delete(key));
    pending.set(key,request); return request;
  };
  const loadLatestCatalog = async (): Promise<TeamCatalog> => {
    const state=session.getState(),auth=api.sessionKey();
    if(!state.identity)throw new Error('plan_not_open');
    const catalog=await read(state.identity.id,()=>api.getCatalog({force:true}));
    if(auth!==api.sessionKey())throw new Error('session_changed');
    catalogs.set(catalog.commit,catalog);
    return catalog;
  };
  const mutate = (fn: (draft: MenuPlanV3) => void | boolean, contextId = session.getState().contextId) => {
    const state = session.getState();
    if (!state.draft || state.contextId !== contextId) return false;
    const next = toSavePlan({plan: state.draft});
    if (fn(next) === false) return false; // A no-op must not mark the plan dirty.
    return session.edit(next, contextId);
  };
  /** Add and weekly adoption start each new row at one serving. Imported, saved and cleared counts stay as given. */
  function addRows(rows: readonly {date: string; mealType: MealType; dishRef: string}[], contextId?: number) {
    if (!rows.length) return false;
    return mutate(plan => {
      for (const {date, mealType, dishRef} of rows) plan.meals.push({date, mealType, dishRef, plannedServings: DEFAULT_PLANNED_SERVINGS});
    }, contextId);
  }
  return {
    session, api,
    async load(id: string, isCurrent: () => boolean = () => true, imported?: AnyMenuPlan, consumed?: () => void): Promise<TeamCatalog | null> {
      const ticket = ++sequence, auth = api.sessionKey();
      const live = () => ticket === sequence && isCurrent() && auth === api.sessionKey();
      if (known.has(id)) {
        const state = session.getState();
        if (state.identity?.id === id && state.phase !== 'closed') session.refreshView();
        else session.open({kind:'plan',id},{schemaVersion:'3',meals:[]},null);
      } else {
        const source = await read(id, () => api.getPlan(id));
        if (!live()) return null;
        const start=!source&&/^week-\d{4}-\d{1,2}$/.test(id)?weekStartOfPlanId(id,localDateIso()):null;
        const dateRange=start?{start,end:new Date(Date.parse(`${start}T12:00:00Z`)+6*86400000).toISOString().slice(0,10)}:undefined;
        const initial: AnyMenuPlan = source ? toSavePlan({plan: source.content}) : {schemaVersion:'3',...(dateRange?{dateRange}:{}),meals:[]};
        session.open({kind:'plan',id},initial,source); known.add(id);
      }
      // Import before the next asynchronous boundary: later typing is always newer.
      const state = session.getState();
      if (imported && !state.operationId && state.phase !== 'conflict') {
        if (session.edit(toSavePlan({plan:imported}),state.contextId)) consumed?.();
      }
      const catalog = await loadCatalog();
      return live() ? catalog : null;
    },
    loadCatalog,loadLatestCatalog,
    servings(index: number, raw: string, contextId?: number) {
      const parsed = parseServingsInput(raw);
      if (!parsed.valid) throw new Error('invalid_servings');
      const {value} = parsed;
      return mutate(plan => {const meal=plan.meals[index]; if(!meal)return; if(value===undefined) delete meal.plannedServings; else meal.plannedServings=value;},contextId);
    },
    fillMissingServings(indices: readonly number[], contextId?: number) {
      return mutate(plan => {
        let changed = false;
        for (const index of indices) {
          const meal = plan.meals[index];
          if (!meal || meal.plannedServings !== undefined) continue;
          meal.plannedServings = DEFAULT_PLANNED_SERVINGS;
          changed = true;
        }
        return changed;
      }, contextId);
    },
    add(date: string, mealType: MealType, dishRef: string, contextId?: number) {
      return addRows([{date, mealType, dishRef}], contextId);
    },
    addRows,
    changeDish(index: number, dishRef: string, contextId?: number) {
      return mutate(plan => {const meal=plan.meals[index]; if(meal)meal.dishRef=dishRef;},contextId);
    },
    remove(index: number, contextId?: number) {return mutate(plan => {plan.meals.splice(index,1);},contextId);},
    async compareRemote(): Promise<Source<AnyMenuPlan> | null> {
      const state=session.getState(); if(!state.identity)return null;
      return read(state.identity.id, () => api.getPlan(state.identity!.id,{force:true}));
    },
    detach() { sequence++; session.invalidate(); },
  };
}
