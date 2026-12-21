import { clearToken, getAuthSessionVersion, onAuthSessionChange, peekAuthSessionVersion, peekToken } from './token';
import type { HttpTransport } from '../api/transport';
import { ApiError } from '../api/types';

import type { TeamPlanIndex } from '../plan-selection';

// All Mac members share the daily kitchen. Personal source material stays separate.
// Keep the decision in memory for one observed session, never in URLs or storage.
type Access = { session: number; canManageKitchen?: boolean; canAccessFavorites?:boolean; canRecordCooking?:boolean; canAssignPrep?:boolean; pending?: Promise<void> };
let current: Access | undefined;
onAuthSessionChange(() => { current = undefined; });

export function kitchenAccess(): boolean | undefined {
  if (!peekToken()) return false;
  if (import.meta.env?.VITE_LOCAL_MODE !== '1') return true;
  return current && current.session === peekAuthSessionVersion() ? current.canManageKitchen : undefined;
}

export function canAccessFavorites():boolean {
  return import.meta.env?.VITE_LOCAL_MODE !== '1' || (kitchenAccess() === true && current?.canAccessFavorites === true);
}

/**
 * 实做记录只给师傅和管理员，而且只在本机模式（私有存储）下提供：本机采购账户共享排菜和发布，但不继承它；
 * 托管部署没有私有存储，Worker 对任何角色都关闭这几个端点，所以入口也不给。服务没给这个标志时按不能处理。
 */
export function canRecordCooking():boolean {
  return import.meta.env?.VITE_LOCAL_MODE === '1' && kitchenAccess() === true && current?.canRecordCooking === true;
}

export function canAssignPrep():boolean {
  return import.meta.env?.VITE_LOCAL_MODE === '1' && kitchenAccess() === true && current?.canAssignPrep === true;
}

async function localRead<T>(path:string,session:number):Promise<T|undefined> {
  let transport: HttpTransport | undefined;
  try {
    const {HttpTransport} = await import('../api/transport');
    if (session !== peekAuthSessionVersion()) return;
    transport = new HttpTransport(import.meta.env.VITE_WORKER_URL);
    const info = await transport.request<T>({method:'GET',path,timeoutMs:3000});
    if(session===peekAuthSessionVersion())return info;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && session === peekAuthSessionVersion()) clearToken();
  } finally {
    transport?.dispose();
  }
}

async function readAccess(entry:Access):Promise<void>{
  const info=await localRead<{canManageKitchen:unknown;canAccessFavorites?:unknown;canRecordCooking?:unknown;canAssignPrep?:unknown}>('/local/capabilities',entry.session);
  if(typeof info?.canManageKitchen==='boolean'){
    entry.canManageKitchen=info.canManageKitchen;
    entry.canAccessFavorites=info.canAccessFavorites===true;
    entry.canRecordCooking=info.canRecordCooking===true;
    entry.canAssignPrep=info.canAssignPrep===true;
  }
}

export async function readTeamPlans():Promise<TeamPlanIndex|undefined>{
  if(!current||kitchenAccess()!==true)return;
  const index=await localRead<TeamPlanIndex>('/local/plans',current.session);
  if(index&&/^[0-9a-f]{40}$/.test(index.revision)&&Array.isArray(index.plans))return index;
}

export async function ensureKitchenAccess(): Promise<void> {
  const session = getAuthSessionVersion();
  if (kitchenAccess() !== undefined) return;
  const entry: Access = current ??= {session};
  // An unavailable service must not turn into a permanent denial. Try on the next visit.
  entry.pending ??= readAccess(entry).finally(() => { delete entry.pending; });
  await entry.pending;
}
