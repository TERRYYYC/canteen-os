import { clearToken, getAuthSessionVersion, onAuthSessionChange, peekAuthSessionVersion, peekToken } from './token';
import type { HttpTransport } from '../api/transport';
import { ApiError } from '../api/types';

// Mac-only navigation. A buyer is signed in for shopping but has no kitchen editor.
// Keep the decision in memory for one observed session, never in URLs or storage.
type Access = { session: number; canManageKitchen?: boolean; pending?: Promise<void> };
let current: Access | undefined;
onAuthSessionChange(() => { current = undefined; });

export function kitchenAccess(): boolean | undefined {
  if (!peekToken()) return false;
  if (import.meta.env?.VITE_LOCAL_MODE !== '1') return true;
  return current && current.session === peekAuthSessionVersion() ? current.canManageKitchen : undefined;
}

async function readAccess(entry: Access): Promise<void> {
  let transport: HttpTransport | undefined;
  try {
    const {HttpTransport} = await import('../api/transport');
    if (entry.session !== peekAuthSessionVersion()) return;
    transport = new HttpTransport(import.meta.env.VITE_WORKER_URL);
    const info = await transport.request<{canManageKitchen: unknown}>({
      method: 'GET', path: '/local/capabilities', timeoutMs: 3000,
    });
    if (typeof info.canManageKitchen === 'boolean') entry.canManageKitchen = info.canManageKitchen;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && entry.session === peekAuthSessionVersion()) clearToken();
  } finally {
    transport?.dispose();
  }
}

export async function ensureKitchenAccess(): Promise<void> {
  const session = getAuthSessionVersion();
  if (kitchenAccess() !== undefined) return;
  const entry: Access = current ??= {session};
  // An unavailable service must not turn into a permanent denial. Try on the next visit.
  entry.pending ??= readAccess(entry).finally(() => { delete entry.pending; });
  await entry.pending;
}
