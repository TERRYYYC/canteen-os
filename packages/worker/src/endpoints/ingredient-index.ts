// Keep this route a name-only projection even when connected to a different version of the local service.
export const INDEX_ENDPOINT = "GET /knowledge/kitchen/ingredient-index";
export const INDEX_CURSOR = /^[0-9a-f]{64}_[1-9][0-9]{0,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Fields = Record<string, unknown>;

export function validIndexTarget(query: URLSearchParams): boolean {
  const kind = query.get("kind"), id = query.get("id"), version = query.get("version");
  if (kind === null && id === null && version === null) return true;
  if (query.has("cursor") || query.has("limit") || !id || !UUID.test(id) || !version) return false;
  return kind === "recipe" ? /^[1-9][0-9]{0,15}$/.test(version) && Number.isSafeInteger(Number(version))
    : kind === "candidate" && /^[a-f0-9]{64}$/.test(version);
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid ingredient index");
}
function fields(value: unknown): Fields {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}
function names(value: unknown, sidecar = false) {
  const source = fields(value), result: Record<string, string> = {};
  for (const lang of sidecar ? ["en", "uk"] : ["zh", "en", "uk"]) {
    const text = source[lang];
    if (text === undefined) continue;
    check(typeof text === "string");
    result[lang] = text;
  }
  check(Object.values(result).some(text => text.trim()));
  return result;
}
function line(value: unknown) {
  const { name, translatedName, state, standard } = fields(value);
  check(state === undefined || state === "bound" || state === "proposed" || state === "undetermined");
  check((state === "bound") === (standard !== undefined));
  return { name: names(name), state, standard: standard === undefined ? undefined : names(standard),
    translatedName: translatedName === undefined ? undefined : names(translatedName, true) };
}
function dish(value: unknown) {
  const { kind, id, version, title, translatedTitle, ingredients } = fields(value);
  check(typeof id === "string" && UUID.test(id) && Array.isArray(ingredients));
  check(kind === "recipe" ? typeof version === "number" && Number.isSafeInteger(version) && version > 0
    : kind === "candidate" && typeof version === "string" && /^[a-f0-9]{64}$/.test(version));
  return { kind, id, version, title: names(title), ingredients: ingredients.map(line),
    translatedTitle: translatedTitle === undefined ? undefined : names(translatedTitle, true) };
}
export function ingredientPage(value: unknown, query: URLSearchParams) {
  const { items, total, nextCursor } = fields(value);
  const cursor = query.get("cursor");
  const offset = cursor ? Number(cursor.slice(65)) : 0, limit = Number(query.get("limit") ?? 50);
  check(typeof total === "number" && Number.isSafeInteger(total) && total >= offset);
  check(Array.isArray(items) && items.length === Math.min(limit, total - offset));
  const end = offset + items.length;
  if (end === total) check(nextCursor === null);
  else check(typeof nextCursor === "string" && INDEX_CURSOR.test(nextCursor) && Number(nextCursor.slice(65)) === end &&
    (!cursor || cursor.slice(0, 64) === nextCursor.slice(0, 64)));
  const projected = items.map(dish);
  if (query.has("kind")) {
    const item = projected[0];
    check(total === 1 && item && item.kind === query.get("kind") && item.id === query.get("id") &&
      String(item.version) === query.get("version"));
  }
  return { items: projected, total, nextCursor };
}
