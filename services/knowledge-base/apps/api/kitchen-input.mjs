// What the AI job sends the model about one dish (ADR-0013 §2.2: only the allowed business fields), built in this one place
// for the job and for the knowledge base. The knowledge base rebuilds it to check what a job says it sent, so a dish sent
// in part, or not at all, cannot pass for one seen whole (Sol's review of 17c1ae5, finding 1).
import { createHash } from 'node:crypto';
import { originalWords, sourceText } from './kitchen-locator.mjs';

// A dish whose input, with any name-conflict hints, is larger than this is not sent at all, never in part; a batch stays
// under the second budget.
export const MAX_DISH_CHARS = 40000;
export const MAX_BATCH_CHARS = 80000;

// The content fields of one row as the subjects view serves them, and so as the job reads them.
export function contentRow(row) {
  return { name: row.name, original: originalWords(row), ...(row.preparation ? { preparation: row.preparation } : {}),
    ...(typeof row.rawText === 'string' && row.rawText.trim() ? { rawText: row.rawText } : {}), ...(row.qty ? { qty: row.qty } : {}),
    ...(row.kitchenPrep ? { kitchenPrep: { ...(row.kitchenPrep.note ? { note: row.kitchenPrep.note } : {}), ...(row.kitchenPrep.size ? { size: row.kitchenPrep.size } : {}),
      ...(row.kitchenPrep.timing ? { timing: row.kitchenPrep.timing } : {}) } } : {}) };
}
// A stored document (a revision or a candidate) seen the way the subjects view shows it to the job.
export function dishContent(recipe) {
  return { title: recipe.title, ...(recipe.description ? { description: recipe.description } : {}), rows: (recipe.ingredients ?? []).map(contentRow),
    steps: (recipe.steps ?? []).map(step => ({ text: step.text })) };
}
// The model's input for one dish, exactly as the job sends it: every allowed field of every row, a name-conflict hint on the
// rows that have one, every step in full.
export function dishInput(view, hint = () => null) {
  return { title: sourceText(view.title), ...(view.description ? { description: sourceText(view.description) } : {}),
    rows: view.rows.map(row => ({ name: sourceText(row.name), ...(row.original ? { original: row.original } : {}),
      ...(row.preparation ? { preparation: sourceText(row.preparation) } : {}), ...(row.rawText ? { rawText: row.rawText.trim() } : {}),
      ...(row.qty ? { canteenAmount: `${row.qty.value ?? ''} ${row.qty.unit}`.trim() } : {}), ...(row.kitchenPrep?.note ? { kitchenNote: sourceText(row.kitchenPrep.note) } : {}),
      ...(row.kitchenPrep?.size ? { cut: row.kitchenPrep.size } : {}), ...(hint(view, row) ? { conflict: hint(view, row) } : {}) })),
    steps: view.steps.map(step => sourceText(step.text)).filter(Boolean) };
}
export const inputSize = input => JSON.stringify(input).length;
// What an answer rests on: the dish content the job sent, its hints aside. A job states it with each item; the knowledge base
// compares it with the same digest of the subject's own content.
export function inputDigest(input) {
  return createHash('sha256').update(JSON.stringify({ ...input, rows: input.rows.map(({ conflict, ...row }) => row) })).digest('hex');
}
