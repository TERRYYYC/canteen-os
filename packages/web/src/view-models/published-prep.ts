// Imported only for a projection that carries recipe cuts or confirmed helper work.
// The catalog is not needed on the initial menu for old publications.
import { isRecipeCut, prepTaskStatus, type TeamMealsProjection } from '@canteenos/core';

export function publishedPrepStatus(projection: TeamMealsProjection, planId: string) {
  for (const dish of Object.values(projection.dishes)) {
    for (const row of dish.components ?? []) {
      if ('prepCut' in row && !isRecipeCut(row.prepCut)) return 'invalid';
    }
  }
  if (!Object.hasOwn(projection, 'prepTasks')) return 'valid';
  const tasks=projection.prepTasks;
  if (!Array.isArray(tasks) || !tasks.every(task=>task?.owner==='helper')) return 'invalid';
  return prepTaskStatus(tasks,projection,planId);
}
