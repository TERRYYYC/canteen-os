import { UUID, check, fields, indexPage, namedDish, names } from "./kitchen-index.js";

// Keep this route a name-only projection even when connected to a different version of the local service.
export const INDEX_ENDPOINT = "GET /knowledge/kitchen/ingredient-index";

export function validIndexTarget(query: URLSearchParams): boolean {
  const kind = query.get("kind"), id = query.get("id"), version = query.get("version");
  if (kind === null && id === null && version === null) return true;
  if (query.has("cursor") || query.has("limit") || !id || !UUID.test(id) || !version) return false;
  return kind === "recipe" ? /^[1-9][0-9]{0,15}$/.test(version) && Number.isSafeInteger(Number(version))
    : kind === "candidate" && /^[a-f0-9]{64}$/.test(version);
}

function line(value: unknown) {
  const { name, translatedName, state, standard } = fields(value);
  check(state === undefined || state === "bound" || state === "proposed" || state === "undetermined");
  check((state === "bound") === (standard !== undefined));
  return { name: names(name), state, standard: standard === undefined ? undefined : names(standard),
    translatedName: translatedName === undefined ? undefined : names(translatedName, true) };
}
function dish(value: unknown) {
  const row = fields(value);
  check(Array.isArray(row.ingredients));
  return { ...namedDish(row), ingredients: row.ingredients.map(line) };
}
export function ingredientPage(value: unknown, query: URLSearchParams) {
  const page = indexPage(value, query, dish);
  if (query.has("kind")) {
    const item = page.items[0];
    check(page.total === 1 && item && item.kind === query.get("kind") && item.id === query.get("id") &&
      String(item.version) === query.get("version"));
  }
  return page;
}
