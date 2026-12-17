/**
 * 实做记录页的地址：#/admin/cooking-log[/<周一>]?plan=<计划>[&revision=<菜单版本>]。
 * 纯函数：菜单页的回看入口和实做页自己的换周链接共用，不带任何会话或数据。
 */
import { planHref, validPlanId } from '../plan-selection';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const REVISION = /^[0-9a-f]{40}$/;

/** monday 是要看的那个周一；revision 是勾选所依据的菜单版本（菜单回看带进来），不是提交号就不带。 */
export function cookingLogHref(planId: string, monday: string | null = null, revision: string | null = null): string {
  const week = typeof monday === 'string' && ISO_DATE.test(monday) ? `cooking-log/${monday}` : 'cooking-log';
  const base = planHref('admin', week, validPlanId(planId) ? planId : null);
  return typeof revision === 'string' && REVISION.test(revision) ? `${base}&revision=${revision}` : base;
}
