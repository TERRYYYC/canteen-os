/** Synchronous page capability only. JSON and save operations stay in the original C1 session. */
import type {AnyMenuPlan, MenuPlanV3} from '@canteenos/core';
import type {TeamMealsApi} from '../../api/team-meals';
/** order: each row's place before the import (-1: none). named: whether an import line names the row; a merge that does
 * not say names only the rows with no earlier place. The import page always says (import.ts, mergePlan). */
export type ImportPlan = (base:AnyMenuPlan)=>{plan:MenuPlanV3;order:number[];named?:readonly boolean[]};
export type ImportResult = 'absent'|'applied'|'rejected';
type Apply = (id:string,merge:ImportPlan,live:()=>boolean)=>ImportResult;
const targets=new WeakMap<TeamMealsApi,{auth:number;mode:TeamMealsApi['mode'];apply:Apply}>();
export function connectPlanImport(api:TeamMealsApi,apply:Apply):void {
 targets.set(api,{auth:api.sessionKey(),mode:api.mode,apply});
}
export function applyPlanImport(api:TeamMealsApi,id:string,merge:ImportPlan,live:()=>boolean):ImportResult {
 const target=targets.get(api);
 if(!target)return 'absent';
 if(target.auth!==api.sessionKey()||target.mode!==api.mode||!live())return 'rejected';
 return target.apply(id,merge,live);
}
