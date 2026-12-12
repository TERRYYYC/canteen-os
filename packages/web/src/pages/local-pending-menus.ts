import { getApi } from '../api/client';
import { getTeamMealsApi } from '../api/team-meals';
import { h } from '../dom';
import { pick, type Lang } from '../i18n';
import { planChoiceLabel, planHref, publishedPlanChoice, type PlanSelection } from '../plan-selection';
import { word } from './record-display';

/** Recent saved plans are private. The changes index is bounded, newest first.
 * Read their names and dishes at the same snapshot, never from the live editor. */
export async function renderPendingMenus(panel: HTMLElement, lang: Lang, published: string, active: () => boolean, selection?:PlanSelection) {
  const api = getTeamMealsApi();
  if (api.mode !== 'real') return;
  if (selection?.teamPlans) {
    // The picker already holds every week. Keep just the selected plan's edit
    // shortcut above the menu, including when the public menu is still empty.
    const selected=selection.teamPlans.find(plan=>plan.id===selection.id);
    if (selected) {
      if(!selected.pending)return;
      const id=selected.id;
      const revision=selection.teamRevision;
      const [source,catalog]=await Promise.all([api.getPlan(id,{revision}),api.getCatalog({revision})]);
      if(!source||!active())return;
      const names=[...new Set(source.content.meals.map(meal=>pick(catalog.dishes[meal.dishRef]?.name,lang)).filter(Boolean))];
      panel.append(h('div',{class:'published-options'},h('a',{href:planHref('admin','plan/'+id,id)},
        h('span',{},names.slice(0,3).join(lang==='zh'?'、':', ') || planChoiceLabel(selected,lang)),
        h('span',{class:'local-continue'},word(lang,'继续排菜','Edit plan','До плану')))));
    } else {
      const options=selection.teamPlans.filter(plan=>plan.pending);
      if(!options.length)return;
      panel.append(h('h2',{},word(lang,'计划中','In planning','У плануванні')),
        h('div',{class:'published-options'},...options.map(plan=>
          h('a',{href:planHref('menu','',plan.id)},planChoiceLabel(plan,lang)))));
    }
    panel.hidden=false;
    return;
  }
  const { onlineCommit, unpublished, truncated } = await getApi().getChanges({ force: true });
  if (!active() || onlineCommit !== published) return;
  const ids = new Set<string>();
  for (const change of unpublished) for (const file of change.files) {
    const id = /^data\/menu-plans\/([a-z][a-z0-9-]*)\.json$/.exec(file)?.[1];
    if (id) ids.add(id);
  }
  const revision = unpublished[0]?.sha;
  const limit = 3;
  if (ids.size && revision) {
    const recent = [...ids].slice(0, limit);
    const [catalog, plans] = await Promise.all([
      api.getCatalog({revision}),
      Promise.all(recent.map(async id => ({id, source: await api.getPlan(id, {revision})}))),
    ]);
    if (!active()) return;
    const rows = [];
    for (const {id, source} of plans) {
      if (!source) continue;
      const plan = source.content;
      const names = [...new Set(plan.meals.map(meal => pick(catalog.dishes[meal.dishRef]?.name, lang)).filter(Boolean))];
      const description = names.slice(0, 3).join(lang === 'zh' ? '、' : ', ') + (names.length > 3 ? '…' : '');
      const label = planChoiceLabel(publishedPlanChoice(id, plan), lang);
      rows.push(h('a', {href:planHref('admin', 'plan/'+id, id)},
        h('span', {}, h('strong', {}, label), description && h('small', {}, description)),
        h('span', {class:'local-continue'}, word(lang,'继续排菜','Edit plan','До плану'))));
    }
    if (rows.length) panel.append(
      h('h2', {}, word(lang,'已保存，待发布','Saved, awaiting publication','Збережено, очікує публікації')),
      h('div', {class:'published-options'}, ...rows));
  }
  if (truncated || ids.size > limit) panel.append(h('a', {href:'#/admin/publish'},
    word(lang,'查看近期待发布的改动','See recent changes','Переглянути останні зміни')));
  panel.hidden = !panel.firstChild;
}
