import { h } from '../dom';
import { pick } from '../i18n';
import { planChoiceLabel, planHref } from '../plan-selection';
import type { PageCtx } from '../types';
import { word } from './record-display';

/** Show where a reader can go, without silently changing the selected week or reusing its meal/dish. */
export function publishedPlanPicker(ctx: PageCtx): HTMLElement {
  const { lang, planId, route } = ctx;
  const purchase = route === 'purchase';
  const attr = purchase ? 'data-purchase-readonly-state' : route === 'dishes' ? 'data-dishes-state' : 'data-publication-state';
  const state = planId ? 'not-published' : purchase ? 'no-selection' : 'choose-plan';
  const title = planId
    ? word(lang, '所选计划尚未在本版发布', 'The selected plan is not in this publication', 'Вибраного плану немає в цій публікації')
    : word(lang, '选择一个计划查看', 'Choose a plan to view', 'Виберіть план для перегляду');
  const plans = ctx.publication?.manifest.plans ?? [];
  const choices = (ctx.planSelection?.publishedChoices ?? [])
    .filter(choice => plans.includes(choice.id))
    .sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''));
  const prompt = choices.length
    ? word(lang, '查看已发布的计划', 'View published plans', 'Переглянути опубліковані плани')
    : word(lang, '暂时无法读取已发布的计划，请稍后重试。', 'Published plans are unavailable. Try again later.', 'Опубліковані плани недоступні. Спробуйте пізніше.');
  return h('section', { class: 'published-picker', [attr]: state },
    h('h2', { role: 'status' }, title),
    h('p', {}, prompt),
    h('div', { class: 'published-options' }, ...choices.map(choice => {
      const names = choice.dishNames?.map(name => pick(name, lang)).filter(Boolean).join(lang === 'zh' ? '、' : ', ');
      const label = planChoiceLabel(choice, lang);
      return h('a', { href: planHref(route, '', choice.id) },
        h('span', {}, h('strong', {}, names || label), names ? h('small', {}, label) : null),
        h('span', { 'aria-hidden': 'true' }, '→'));
    })));
}
