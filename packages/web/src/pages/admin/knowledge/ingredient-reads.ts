// Route/session lifetime only. Never retain ingredient names, recipe data or filters after leaving the library.
const pending = new Set<AbortController>();

export function startIngredientRead() {
  const read = new AbortController();
  pending.add(read);
  read.signal.addEventListener('abort', () => pending.delete(read), { once: true });
  return read;
}
export function cancelIngredientReads() {
  for (const read of pending) read.abort();
}
