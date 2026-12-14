/**
 * Translated names of frozen KB dishes in a catalog, for pages that list catalog dishes (the plan editor), from each
 * dish's same-version pack (ADR-0013 §3). Display only: plan rows, saved refs and the catalog stay as recorded.
 */
import { matchingEntries, type AnyDish, type I18nString } from '@canteenos/core';
import type { TeamCatalog, TeamMealsApi } from '../api/team-meals';

export function createCatalogNames(api: TeamMealsApi, changed: () => void) {
  const names = new Map<string, I18nString>(), asked = new Set<string>();
  return {
    /** The dish name with any matching English or Ukrainian added; the recorded name otherwise. */
    name(ref: string, dish: AnyDish | undefined): I18nString | undefined { return names.get(ref) ?? dish?.name; },
    load(catalog: TeamCatalog | null): void {
      if (!catalog || !api.getTranslationPacks) return;
      const refs = Object.keys(catalog.dishes).filter(ref => ref.startsWith('kb-') && !asked.has(`${catalog.commit}:${ref}`));
      if (!refs.length) return;
      refs.forEach(ref => asked.add(`${catalog.commit}:${ref}`));
      void api.getTranslationPacks(catalog.commit, refs).then(packs => {
        let any = false;
        for (const [ref, pack] of Object.entries(packs)) {
          const dish = catalog.dishes[ref];
          const entry = matchingEntries(pack, ref, dish, catalog.ingredients).find(item => item.path === '/name');
          if (!dish || !entry) continue;
          names.set(ref, { ...dish.name, ...(!dish.name.en && entry.en ? { en: entry.en } : {}), ...(!dish.name.uk && entry.uk ? { uk: entry.uk } : {}) });
          any = true;
        }
        if (any) changed();
      }, () => { /* translations are optional; names stay as recorded */ });
    },
  };
}
