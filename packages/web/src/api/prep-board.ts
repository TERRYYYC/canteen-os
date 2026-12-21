import { validatePrepTasks, type PrepInputs, type PrepTask } from '@canteenos/core';
import { conditionHeaders, type HttpTransport } from './transport';
import { ApiError } from './types';

export interface BoardState {
  revision:string;
  planBlobSha:string;
  blobSha:string|null;
  tasks:PrepTask[];
  stale:boolean;
}
const sha=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{40}$/.test(s);
const invalid=()=>new ApiError(502,'bad_response','');
/** The view owns the transport. No background retry or credential storage. */
export function prepBoardApi(transport:Pick<HttpTransport,'request'>, inputs:PrepInputs & {sourceRevision?:string}, planId:string) {
  if(!/^[a-z][a-z0-9-]*$/.test(planId))throw new ApiError(400,'bad_id','');
  const path='/prep-boards/'+planId;
  function parse(response:unknown):BoardState {
    if(!response||typeof response!=='object')throw invalid();
    const {ok,revision,planBlobSha,blobSha,tasks,stale}=response as Record<string,unknown>;
    if(ok!==true||!sha(revision)||!sha(planBlobSha)||!(blobSha===null||sha(blobSha))||
        typeof stale!=='boolean'||!validatePrepTasks(tasks,inputs,planId)||
        (blobSha===null&&(stale||tasks.length>0))||(stale&&tasks.length>0))throw invalid();
    return {revision,planBlobSha,blobSha,tasks,stale};
  }
  return {
    async read(revision?:string):Promise<BoardState> {
      if(revision!==undefined&&!sha(revision))throw new ApiError(400,'invalid_revision','');
      const state=parse(await transport.request({method:'GET',path:revision?path+'?revision='+revision:path}));
      if(revision&&revision!==state.revision)throw invalid();
      return state;
    },
    async save(view:BoardState,tasks:PrepTask[],replaceStale=false):Promise<BoardState> {
      if(view.stale!==replaceStale)throw new ApiError(409,'conflict','');
      if(!validatePrepTasks(tasks,inputs,planId))throw new ApiError(400,'invalid_source','');
      const headers=conditionHeaders(view.blobSha?{ifMatch:view.blobSha}:{ifNoneMatch:'*'});
      // Saving one row advances the board but never updates other ingredients on screen.
      const sourceRevision=inputs.sourceRevision;
      const response=await transport.request<Record<string,unknown>>({method:'POST',path,headers,
        json:{planRevision:view.revision,planBlobSha:view.planBlobSha,tasks,
          ...(sourceRevision&&sourceRevision!==view.revision?{sourceRevision}:{}),...(replaceStale?{replaceStale:true}:{})}});
      const state=parse(response);
      if(!state.blobSha||state.planBlobSha!==view.planBlobSha||state.stale||
        response.commit!==state.revision||!samePrepTasks(tasks,state.tasks))throw invalid();
      return state;
    }
  };
}

/** Serialization may reorder rows and keys. Compare all accepted fields, never just row counts. */
export function samePrepTasks(a:PrepTask[],b:PrepTask[]):boolean{
  const normalized=(tasks:PrepTask[])=>tasks.map(t=>JSON.stringify([t.mealIndex,t.componentIndex,t.dishRef,
    t.ingredientRef,t.owner,t.quantity?.value,t.quantity?.unit,t.timing,t.action,t.sizeMm,t.form])).sort();
  return JSON.stringify(normalized(a))===JSON.stringify(normalized(b));
}
