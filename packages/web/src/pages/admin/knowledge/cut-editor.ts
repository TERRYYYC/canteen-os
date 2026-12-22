import type { Ingredient, I18n } from '../../../api/knowledge';
import { h } from '../../../dom';
import type { Lang } from '../../../i18n';
import { cutButtonText, recipeCutPicker } from '../../recipe-cut-picker';
import { recipeCutText } from '../../prep-handoff';
import { cutDrafts, resetIngredientCut } from './model';
import { button, words } from './ui';

/** Each row owns its own draft. Opening the palette, including after a language change, never applies a default. */
export function cutEditor(row: Ingredient, index: number, cols: number, lang: Lang, changed: () => void) {
  const t = words(lang);
  const label = t('切法', 'Cut', 'Нарізання');
  // Keep the source at the time the cook chose the cut. A partly typed translation can take
  // precedence in the language fallback order on its second keystroke.
  const nameSource = () => (['zh', 'en', 'uk'] as const).find(key => row.name[key]?.trim());
  if (!cutDrafts.has(row)) cutDrafts.set(row, { open: false, nameSource: nameSource() });
  const cell = h('td', { colspan: cols });
  const panel = h('tr', { id: 'kb-cut-' + index, class: 'kb-cut-panel' }, cell);
  const toggle = button('', () => {
    const state = cutDrafts.get(row)!;
    state.open = !state.open;
    render();
  });
  toggle.setAttribute('data-cut-toggle', '');
  toggle.setAttribute('aria-controls', panel.id);
  function summary() {
    const state = cutDrafts.get(row);
    toggle.disabled = !nameSource();
    const text = state?.invalidSize !== undefined ? t('检查尺寸', 'Check size', 'Уточніть розмір')
      : state?.ingredientChanged ? t('重选切法', 'Choose again', 'Виберіть знову')
      : row.prepCut ? cutButtonText(row.prepCut, lang) : '＋ ' + label;
    const full = toggle.disabled ? t('先填写食材名称', 'Enter the ingredient name first', 'Спершу вкажіть назву інгредієнта')
      : row.prepCut && state?.invalidSize === undefined ? recipeCutText(row.prepCut, lang) : text;
    toggle.textContent = text;
    toggle.setAttribute('title', full);
    toggle.setAttribute('aria-label', [String(index + 1), row.name[lang] ?? row.name.zh ?? row.name.en ?? row.name.uk, label, full].join(' · '));
    toggle.setAttribute('aria-expanded', String(!!state?.open));
    toggle.setAttribute('data-cut-state', state?.invalidSize !== undefined || state?.ingredientChanged ? 'check' : row.prepCut ? 'set' : 'empty');
  }
  function render() {
    const state = cutDrafts.get(row);
    summary();
    panel.hidden = !state?.open;
    cell.replaceChildren();
    if (!state?.open) return;
    const picker = recipeCutPicker({ lang, initial: row.prepCut ?? undefined, draft: state, onChange(cut, valid) {
      if (valid) {
        state.ingredientChanged = false;
        if (cut && !row.prepCut) state.nameSource = nameSource();
        if (cut) row.prepCut = cut;
        else delete row.prepCut;
      }
      summary();
      changed();
    } });
    cell.append(picker);
  }
  render();
  return { toggle, panel, rename(next: I18n) {
    // Adding or correcting another translation is not replacing the recorded ingredient.
    const state = cutDrafts.get(row)!;
    const source = state.nameSource;
    const reset = row.prepCut && source && row.name[source]?.trim() !== next[source]?.trim();
    if (reset) resetIngredientCut(row);
    row.name = next;
    // A cook may erase the name with the picker open but before selecting an action.
    if (reset || (state.open && !nameSource())) {
      state.open = false;
      render();
    } else summary();
  } };
}
