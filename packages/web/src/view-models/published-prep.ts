// Imported only for a projection that carries confirmed helper work.
// The catalog is not needed on the initial menu for old publications.
import { validatePrepTasks, type TeamMealsProjection } from '@canteenos/core';

export function validHelperSheet(projection: TeamMealsProjection, planId: string) {
  const tasks=projection.prepTasks;
  return validatePrepTasks(tasks,projection,planId) && tasks.every(task=>task.owner==='helper');
}
