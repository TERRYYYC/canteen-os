// Private kitchen indexes share the same versioned subject, title and pagination contract.
export const INDEX_CURSOR = /^[0-9a-f]{64}_[1-9][0-9]{0,8}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Fields = Record<string, unknown>;

export function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid kitchen index");
}
export function fields(value: unknown): Fields {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}
export function names(value: unknown, sidecar = false) {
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

export function dishIdentity({ kind, id, version }: Fields) {
  check(typeof id === "string" && UUID.test(id));
  check(kind === "recipe" ? typeof version === "number" && Number.isSafeInteger(version) && version > 0
    : kind === "candidate" && typeof version === "string" && /^[a-f0-9]{64}$/.test(version));
  return { kind, id, version };
}
export function namedDish(row: Fields) {
  return { ...dishIdentity(row), title: names(row.title),
    translatedTitle: row.translatedTitle === undefined ? undefined : names(row.translatedTitle, true) };
}

export function indexPage<T>(value: unknown, query: URLSearchParams, project: (item: unknown) => T) {
  const { items, total, nextCursor } = fields(value);
  const cursor = query.get("cursor");
  const offset = cursor ? Number(cursor.slice(65)) : 0, limit = Number(query.get("limit") ?? 50);
  check(typeof total === "number" && Number.isSafeInteger(total) && (cursor ? total > offset : total >= 0));
  check(Array.isArray(items) && items.length === Math.min(limit, total - offset));
  const end = offset + items.length;
  if (end === total) check(nextCursor === null);
  else check(typeof nextCursor === "string" && INDEX_CURSOR.test(nextCursor) && Number(nextCursor.slice(65)) === end &&
    (!cursor || cursor.slice(0, 64) === nextCursor.slice(0, 64)));
  return { items: items.map(project), total, nextCursor };
}
