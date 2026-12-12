import { ApiError } from '../api/types';
import { clearToken, getAuthSessionVersion, peekAuthSessionVersion } from '../admin/token';
import { h } from '../dom';
import { planChoiceLabel, planHref, weekPlanId } from '../plan-selection';
import { word } from './record-display';
import type { PageCtx } from '../types';
import type { FrozenMealRenderOptions } from './prep';
import { hasChefToken } from './chef-only';

interface TeamSelection {
  planId: string;
  revision: string;
  session: number;
  pending: boolean;
}

/** A selected ID alone (e.g. from a shared URL) is never a team read grant. */
export function localTeamSelection(ctx: PageCtx): TeamSelection | undefined {
  const { planId, planSelection } = ctx;
  if (!ctx.refreshLocalPublication || !planId || !planSelection?.teamRevision || !hasChefToken()) return;
  const choice = planSelection.teamPlans?.find(item => item.id === planId);
  if (!choice) return;
  return { planId, revision:planSelection.teamRevision, session:getAuthSessionVersion(), pending:choice.pending === true };
}

/** A missing week is still a team view, even before the first publication. */
export function localTeamPicker(ctx: PageCtx): HTMLElement | undefined {
  const { planSelection, lang, route } = ctx;
  if (!ctx.refreshLocalPublication || !planSelection?.teamPlans || !planSelection.teamRevision || !hasChefToken()) return;
  const week = weekPlanId();
  return h('section', { class:'published-picker' },
    h('h2', { role:'status' }, word(lang,'选择团队菜单','Choose a team menu','Виберіть меню команди')),
    h('div', { class:'published-options' },
      ...planSelection.teamPlans.map(choice => h('a', { href:planHref(route, '', choice.id) }, planChoiceLabel(choice, lang))),
      h('a', { href:planHref('admin','plan/'+week,week) }, word(lang,'排本周的菜','Plan this week','Запланувати страви на цей тиждень'))));
}

/** Read the same Git snapshot as the authenticated picker, even if another save
 * arrives during navigation. Neither the public reader nor the current KB owns it. */
export async function loadLocalSavedPlan(selection: TeamSelection) {
  try { return await readSavedPlan(selection); }
  catch (error) {
    if (error instanceof ApiError && error.status === 401 && peekAuthSessionVersion() === selection.session) clearToken();
    throw error;
  }
}

async function readSavedPlan({planId, revision, session}: TeamSelection) {
  const [{getTeamMealsApi}, {createTeamMealsViewModel}] = await Promise.all([
    import('../api/team-meals'), import('../view-models/team-meals'),
  ]);
  function guard() {
    if (peekAuthSessionVersion() !== session || !hasChefToken()) throw new Error('session_changed');
  }
  guard();
  const api = getTeamMealsApi();
  const source = await api.getPlan(planId, {revision});
  guard();
  if (!source || source.commit !== revision) throw new Error('basis_unavailable');
  const selection = source.content.meals.map(({date,mealType}) => ({menuPlanRef:planId,date,mealType}));
  const vm = createTeamMealsViewModel(api);
  const view = await vm.loadSaved({
    revision, selection, at:new Date().toISOString(), shoppingListVersion:'2',
    emptyMenuPlanRefs: selection.length ? [] : [planId],
  });
  guard();
  const asset: NonNullable<FrozenMealRenderOptions['asset']> = async query => {
    if (query.revision !== revision) throw new Error('revision_mismatch');
    return vm.getAsset(view, {owner:query.owner,pointer:query.pointer});
  };
  const techniqueAsset = async (id:string) => {
    guard();
    // The projection contains a subset. Use the original catalog's index for image binding.
    const catalog = await api.getCatalog({revision});
    const index = catalog.techniques.findIndex(item => item.id === id);
    if (catalog.commit !== revision || index < 0) throw new Error('asset_binding_invalid');
    return vm.getAsset(view, {owner:'data/techniques.json',pointer:`/${index}/image`});
  };
  return {
    kind:'saved' as const, planId, sourceRevision:revision, projection:view.projection,
    mode:view.mode, asset, techniqueAsset, dispose:vm.dispose,
  };
}

export type LocalSavedPlan = Awaited<ReturnType<typeof loadLocalSavedPlan>>;
