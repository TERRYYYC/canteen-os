import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The editor and the picker must agree even when unrelated changes have pushed
// a menu out of the recent changes window. Never index an unsaved editor draft.
export function teamPlans(repository) {
  const revision = repository.getHeadSha();
  const published = JSON.parse(readFileSync(join(repository.current, 'build.json'), 'utf8'));
  const entries = repository.getTree(revision, true);
  const originals = published.commit === revision ? entries : repository.getTree(published.commit, true);
  const blobs = new Map(originals.map(row => [row.path, row.sha]));
  const plans = [];
  for (const row of entries) {
    const id = /^data\/menu-plans\/([a-z][a-z0-9-]*)\.json$/.exec(row.path)?.[1];
    if (!id || row.type !== 'blob') continue;
    const { name, dateRange, meals } = JSON.parse(repository.getBlobText(row.sha));
    const dates = meals.map(meal => meal.date).sort();
    const title = Object.fromEntries(['zh','en','uk'].filter(lang => typeof name?.[lang] === 'string').map(lang => [lang, name[lang]]));
    plans.push({ id, ...(Object.keys(title).length ? { name:title } : {}),
      start:dateRange?.start ?? dates[0], end:dateRange?.end ?? dates.at(-1),
      pending:!published.plans.includes(id) || blobs.get(row.path) !== row.sha });
  }
  plans.sort((a,b) => (b.start ?? '').localeCompare(a.start ?? '') || a.id.localeCompare(b.id));
  return { revision, plans };
}
