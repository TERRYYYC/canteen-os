import { check, dishIdentity, fields, indexPage, namedDish } from "./kitchen-index.js";

export const READ_DISH_TAGS = "GET /knowledge/kitchen/dish-tags";
export const WRITE_DISH_TAGS = "PUT /knowledge/kitchen/dish-tags";

// The KB owns the vocabulary. Only bounded tag identifiers and the four display dimensions cross this route.
function tag(value: unknown) {
  check(typeof value === "string" && /^[a-z_]{1,32}$/.test(value));
  return value;
}
function tags(value: unknown, writing = false) {
  const row = fields(value);
  if (writing) check(Object.keys(row).length === 4);
  check(Array.isArray(row.methods) && row.methods.length <= 16);
  return { cuisine: tag(row.cuisine), heat: tag(row.heat), category: tag(row.category), methods: row.methods.map(tag) };
}
function revision(value: unknown) {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}
export function dishTagEdit(value: unknown) {
  const row = fields(value);
  check(Object.keys(row).length === 6);
  const current = revision(row.revision);
  check(current < Number.MAX_SAFE_INTEGER);
  // Suggestions may change at the same revision. Send the displayed tags even when resetting a choice.
  return { ...dishIdentity(row), revision: current, baseTags: tags(row.baseTags, true),
    tags: row.tags === null ? null : tags(row.tags, true) };
}
function item(value: unknown) {
  const row = fields(value), origin = row.origin;
  check(origin === "suggested" || origin === "curated" || origin === "chef");
  return { ...namedDish(row), revision: revision(row.revision), tags: tags(row.tags), origin };
}

// Do not reflect arbitrary upstream messages or debug details in the private index.
const errors = new Map<string, [number, string]>([
  ["INVALID_QUERY", [400, "请重新读取菜品标签"]],
  ["INVALID_CURSOR", [400, "请重新读取菜品标签"]],
  ["INVALID_BODY", [400, "请检查菜品版本和标签"]],
  ["INVALID_ID", [400, "请重新选择菜品"]],
  ["INVALID_VERSION", [400, "请重新读取菜品版本"]],
  ["IDEMPOTENCY_KEY_REQUIRED", [400, "修改菜品标签需要请求编号"]],
  ["INVALID_DISH_TAGS", [400, "请检查菜品标签"]],
  ["PERSON_ONLY", [403, "只有师傅和管理员能修改菜品标签"]],
  ["INDEX_CHANGED", [409, "菜谱或标签已更新，请重新读取"]],
  ["VERSION_CONFLICT", [409, "菜谱或待整理的做法已更新，请重新读取后再修改"]],
  ["TAG_REVISION_CONFLICT", [409, "标签已更新，请重新读取后再修改"]],
  ["IDEMPOTENCY_KEY_REUSED", [409, "这个请求编号已用于其他修改，请重新读取"]],
  ["DATABASE_BUSY", [503, "菜谱库繁忙，请稍后再试"]],
]);

export function dishTagResponse(value: unknown, status: number, query: URLSearchParams, edit?: ReturnType<typeof dishTagEdit>) {
  if (status !== 200) {
    const { code } = fields(fields(value).error);
    check(typeof code === "string");
    const known = errors.get(code);
    check(known && known[0] === status);
    return { error: { code, message: known[1] } };
  }
  if (!edit) return indexPage(value, query, item);
  // A retry must acknowledge the same subject, revision and choice. Reset restores curated or suggested tags.
  const receipt = item(value);
  check(receipt.kind === edit.kind && receipt.id === edit.id && receipt.version === edit.version && receipt.revision === edit.revision + 1);
  check(edit.tags === null ? receipt.origin !== "chef"
    : receipt.origin === "chef" && JSON.stringify(receipt.tags) === JSON.stringify(edit.tags));
  return receipt;
}
