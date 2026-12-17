/**
 * Translated names of frozen KB dishes in a catalog, for pages that list catalog dishes (the plan editor), from each
 * dish's same-version pack (ADR-0013 §3). Display only: plan rows, saved refs and the catalog stay as recorded.
 *
 * Names belong to one catalog revision and one session. Only the answer for the latest catalog is applied, so a late
 * answer for an older catalog never overwrites newer names, and a session or role change forgets them all.
 */
import { matchingEntries, type AnyDish, type I18nString } from '@canteenos/core';
import type { TeamCatalog, TeamMealsApi } from '../api/team-meals';

type NamesApi = Pick<TeamMealsApi, 'getTranslationPacks'> & Partial<Pick<TeamMealsApi, 'sessionKey'>>;

export function createCatalogNames(api: NamesApi, changed: () => void) {
  const names = new Map<string, I18nString>(), asked = new Set<string>();
  const sessionOf = () => api.sessionKey?.() ?? 0;
  let session = sessionOf(), commit: string | undefined;
  /** Forget everything learned for another session or catalog revision. */
  const scope = (next: string | undefined) => {
    const now = sessionOf();
    if (now === session && next === commit) return;
    session = now; commit = next; names.clear(); asked.clear();
  };
  return {
    /** The dish name with any matching English or Ukrainian added; the recorded name otherwise. */
    name(ref: string, dish: AnyDish | undefined): I18nString | undefined {
      scope(commit);
      return names.get(ref) ?? dish?.name;
    },
    load(catalog: TeamCatalog | null): void {
      if (!catalog || !api.getTranslationPacks) return;
      scope(catalog.commit);
      const refs = Object.keys(catalog.dishes).filter(ref => ref.startsWith('kb-') && !asked.has(ref));
      if (!refs.length) return;
      refs.forEach(ref => asked.add(ref));
      const askedFor = { session, commit: catalog.commit };
      void api.getTranslationPacks(catalog.commit, refs).then(packs => {
        // A newer catalog or another session has been loaded meanwhile: this answer describes neither.
        if (askedFor.session !== sessionOf() || askedFor.session !== session || askedFor.commit !== commit) return;
        let any = false;
        for (const ref of refs) {
          const dish = catalog.dishes[ref];
          const entry = Object.hasOwn(packs, ref) ? matchingEntries(packs[ref], ref, dish, catalog.ingredients).find(item => item.path === '/name') : undefined;
          if (!dish || !entry) { any = names.delete(ref) || any; continue; }
          names.set(ref, { ...dish.name, ...(!dish.name.en && entry.en ? { en: entry.en } : {}), ...(!dish.name.uk && entry.uk ? { uk: entry.uk } : {}) });
          any = true;
        }
        if (any) changed();
      }, () => { /* translations are optional; names stay as recorded */ });
    },
  };
}
