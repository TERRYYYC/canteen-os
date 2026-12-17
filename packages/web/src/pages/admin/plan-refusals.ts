/**
 * Refusals the plan page gives itself, worded like the Worker's (zh, en, uk). An archived recipe only replays the history
 * fixed before (both fixing routes allow it); it never goes into a new plan (knowledge-base.md, 394f8d0: 同版再次固定).
 */
import {KnowledgeError} from '../../api/knowledge';

export const archivedRecipe=()=>new KnowledgeError('Recipe archived',409,'recipe_archived',undefined,[{
  zh:'这道菜谱已归档：它只留在原有的菜单里，不能再加入新的排菜。',
  en:'This recipe is archived: it stays on the menus it is already on, but cannot go into a new plan.',
  uk:'Цей рецепт архівовано: він лишається в меню, де вже є, але не може потрапити в новий план.'}]);
