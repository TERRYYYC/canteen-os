// 08 weekly suggestions: the pure algorithm. Most cases use 08's own synthetic pool (fixtures/weekly-synthetic.json) in
// the internal judgment model; the eligibility cases follow docs/modules/weekly-menu-eligibility.md (10-kitchen-integration
// c760e06). The joint acceptance with 05's real output is a separate test against 05's endpoint.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { suggestWeeklyMenu, weeklyAdoption, weekChanges, stableDishKey, plannedDish, recipeKey, rolesOf, exclusionOf, validateWeeklyTemplate } from "../dist/index.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/weekly-synthetic.json", import.meta.url), "utf8"));
const candidate = r => ({ key: recipeKey(r.id), recipeId: r.id, version: r.version, title: r.title, ...(r.judgment ? { judgment: { version: r.version, ...r.judgment } } : {}) });
const POOL = fixture.recipes.map(candidate);
const byTitle = zh => POOL.find(c => c.title.zh === zh);
const dishRefOf = (id, version) => `kb-${id.replaceAll("-", "")}-v${version}`;
const THREE = { dishes: 3, soups: 1, meat: 1, vegetable: 1 };
const FOUR = { dishes: 4, soups: 1, meat: 1, vegetable: 1 };
const week = (start, days = 5, meals = ["lunch"]) => Array.from({ length: days }, (_, i) => new Date(Date.parse(`${start}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10))
  .flatMap(date => meals.map(mealType => ({ date, mealType })));
const MON_FRI = week("2026-12-14");
const run = (over = {}) => suggestWeeklyMenu({ slots: MON_FRI, template: THREE, candidates: POOL, plan: [], seed: "a1b2c3", ...over });
const keysOf = result => result.slots.flatMap(slot => slot.items.map(item => item.key));
const assigned = result => result.slots.map(slot => slot.items.map(item => `${item.role}:${item.key}`).join(","));
/** A plan row at the version it fixed, with the judgment of that version when given. */
const planRow = (date, mealType, dishRef, index, judgment) => { const { key, version } = plannedDish(dishRef); return { date, mealType, dishRef, key, index, ...(version ? { version } : {}), ...(judgment ? { judgment: { ...judgment, version } } : {}) }; };
const pinOf = (slot, item) => ({ date: slot.date, mealType: slot.mealType, key: item.key, version: item.candidate.version, fingerprint: item.candidate.judgment.fingerprint, role: item.role,
  at: slot.items.slice(0, slot.items.indexOf(item)).filter(other => other.role === item.role).length });
let made = 0;
/** One judged recipe for the eligibility cases; fields not given are a complete, standalone vegetable side. */
const dish = (zh, j = {}, version = 1) => { const id = `7e000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;
  return { key: recipeKey(id), recipeId: id, version, title: { zh }, judgment: { version, fingerprint: made.toString(16).padStart(64, "a"), course: "side", composition: "vegetable", standalone: true, containsAnimalIngredients: false, meatSlotEligible: false, ...j } }; };
const one = (candidates, over = {}) => suggestWeeklyMenu({ slots: week("2026-12-14", 1), template: THREE, candidates, plan: [], seed: "s", ...over });
const roleOf = (result, key) => result.slots.flatMap(slot => slot.items).find(item => item.key === key)?.role;

function assertWellFormed(result, template) {
  const keys = keysOf(result);
  assert.equal(new Set(keys).size, keys.length, "no dish twice in the plan");
  for (const slot of result.slots) {
    const used = slot.items.filter(item => item.role !== "extra");
    assert.ok(used.filter(item => item.role === "soup").length <= template.soups && used.filter(item => item.role !== "soup").length <= template.dishes, "a meal never exceeds its places");
    for (const item of used) {
      const j = item.candidate?.judgment ?? item.row?.judgment;
      assert.ok(j, "every filled place has a judgment");
      assert.equal(j.standalone, true, "every automatic place stands on its own");
      if (item.role === "soup") assert.equal(j.course, "soup");
      else assert.ok(["main", "side"].includes(j.course));
      if (item.role === "meat") assert.ok(j.meatSlotEligible === true && j.composition === "meat" && j.containsAnimalIngredients === true);
      if (item.role === "vegetable") assert.ok(j.composition === "vegetable" && j.containsAnimalIngredients === false);
    }
  }
}

test("enough judged recipes: five lunches of three dishes and a soup make 20 different dishes with 5 different soups", () => {
  const result = run();
  assertWellFormed(result, THREE);
  assert.equal(result.counts.places, 20);
  assert.equal(result.counts.filled, 20);
  assert.deepEqual(result.gaps, []);
  assert.equal(new Set(result.slots.map(slot => slot.items.find(item => item.role === "soup").key)).size, 5);
  for (const slot of result.slots) {
    assert.equal(slot.items.length, 4);
    assert.ok(slot.items.some(item => item.role === "meat") && slot.items.some(item => item.role === "vegetable"));
  }
  // Recipes outside these menus are listed with the reason, never placed.
  const reasons = Object.fromEntries(["missing", "unsuitable"].map(r => [r, result.exclusions.filter(e => e.reason === r).length]));
  assert.deepEqual(reasons, { missing: 3, unsuitable: 4 });
  const used = new Set(keysOf(result));
  for (const { candidate } of result.exclusions) assert.ok(!used.has(candidate.key));
});

test("enough judged recipes: five lunches of four dishes and a soup make 25 different dishes", () => {
  const result = run({ template: FOUR });
  assertWellFormed(result, FOUR);
  assert.equal(result.counts.filled, 25);
  assert.deepEqual(result.gaps, []);
});

test("the seed replays exactly, whatever order the recipes arrive in; another seed draws another week", () => {
  const first = run();
  assert.deepEqual(run(), first);
  assert.deepEqual(run({ candidates: [...POOL].reverse() }), first);
  const other = run({ seed: "ffee01" });
  assertWellFormed(other, THREE);
  assert.equal(other.counts.filled, 20);
  assert.notDeepEqual(assigned(other), assigned(first));
});

test("locking dishes from a seed's own week and replaying that seed gives the same week", () => {
  const first = run({ template: FOUR });
  const locks = first.slots.flatMap(slot => slot.items.filter((_, i) => i % 2 === 0).map(item => pinOf(slot, item)));
  const replay = run({ template: FOUR, locks });
  assert.deepEqual(replay.slots.map(slot => slot.items.map(item => `${item.role}:${item.key}`)), first.slots.map(slot => slot.items.map(item => `${item.role}:${item.key}`)));
  assert.equal(replay.counts.locked, locks.length);
});

test("eligibility: a semi-finished skin labelled side and vegetable takes no automatic place, not even by a lock or a kept pick", () => {
  const skin = dish("麻糍皮", { standalone: false }), cucumber = dish("凉拌黄瓜");
  assert.equal(exclusionOf(skin), "not-standalone");
  assert.deepEqual(rolesOf(skin.judgment), []);
  const result = one([skin, cucumber], {
    locks: [{ date: "2026-12-14", mealType: "lunch", key: skin.key, version: 1, role: "vegetable" }],
    keep: [{ date: "2026-12-14", mealType: "lunch", key: skin.key, version: 1, role: "any" }] });
  assert.equal(roleOf(result, skin.key), undefined);
  assert.deepEqual(result.conflicts.map(c => [c.kind, c.reason]), [["lock-unavailable", "not-standalone"]]);
  assert.equal(roleOf(result, cucumber.key), "vegetable");
});

test("eligibility: cold cucumber with no animal ingredients fills the vegetable place; as the only fit it is not taken by a free place", () => {
  const cucumber = dish("凉拌黄瓜"), mixed = dish("虾皮拌菠菜", { composition: "mixed", containsAnimalIngredients: true });
  assert.deepEqual(rolesOf(cucumber.judgment), ["vegetable", "any"]);
  for (const seed of ["a", "b", "c", "d", "e", "f"]) {
    const result = one([cucumber, mixed], { seed });
    assert.equal(roleOf(result, cucumber.key), "vegetable", seed);
    assert.equal(roleOf(result, mixed.key), "any", "a confirmed mixed side with shrimp skin still fills a free place");
  }
});

test("eligibility: a vegetable label is not a vegetable dish without explicit absence of animal ingredients", () => {
  const stock = dish("汤底不明的烩菜", { containsAnimalIngredients: null });
  const shrimp = dish("芥末老虎菜", { containsAnimalIngredients: true });
  const clash = dish("自相矛盾", { composition: "vegetable", containsAnimalIngredients: true, meatSlotEligible: true });
  for (const d of [stock, shrimp, clash]) assert.deepEqual(rolesOf(d.judgment), ["any"], d.title.zh);
  const result = one([stock, shrimp, clash], { template: { dishes: 3, soups: 0, meat: 1, vegetable: 1 } });
  assert.deepEqual(result.slots[0].gaps, ["meat", "vegetable"]);
  assert.equal(result.counts.filled, 1);
});

test("eligibility: both labelled meat with animal ingredients, only the beef main fills the meat place; seasoning shrimp alone leaves meat and vegetable missing", () => {
  const shrimpOnly = dish("甲·调味虾皮拌菜", { composition: "meat", containsAnimalIngredients: true, meatSlotEligible: false });
  const beef = dish("乙·牛肉为主料", { composition: "meat", containsAnimalIngredients: true, meatSlotEligible: true });
  assert.deepEqual(rolesOf(shrimpOnly.judgment), ["any"]);
  assert.deepEqual(rolesOf(beef.judgment), ["meat", "any"]);
  const both = one([shrimpOnly, beef]);
  assert.equal(roleOf(both, beef.key), "meat");
  assert.equal(roleOf(both, shrimpOnly.key), "any");
  const alone = one([shrimpOnly]);
  assert.equal(roleOf(alone, shrimpOnly.key), "any");
  assert.deepEqual(alone.slots[0].gaps, ["meat", "vegetable", "soup"]);
  // The same verdicts hold for rows already planned and for a lock.
  const other = dish("甲的另一道同类菜", shrimpOnly.judgment);
  const planned = one([], { plan: [planRow("2026-12-14", "lunch", dishRefOf(beef.recipeId, 1), 0, beef.judgment), planRow("2026-12-14", "lunch", dishRefOf(other.recipeId, 1), 1, other.judgment)] });
  assert.deepEqual(planned.slots[0].items.map(item => item.role), ["meat", "any"]);
  assert.deepEqual(planned.slots[0].gaps, ["vegetable", "soup"]);
  const locked = one([shrimpOnly, beef], { locks: [{ date: "2026-12-14", mealType: "lunch", key: shrimpOnly.key, version: 1, role: "meat" }] });
  assert.equal(roleOf(locked, shrimpOnly.key), "any", "a lock asking for the meat place cannot make seasoning shrimp a meat dish");
  assert.equal(roleOf(locked, beef.key), "meat");
});

test("eligibility: missing, stale, incomplete, conflicting, explicitly unknown or another version's judgment never fills a place", () => {
  const base = dish("凉拌黄瓜");
  const cases = [
    [{ ...base, key: "recipe:m", judgment: undefined }, "missing"],
    [{ ...base, key: "recipe:s", judgment: undefined, withheld: "stale" }, "stale"],
    [{ ...base, key: "recipe:i", judgment: undefined, withheld: "incomplete" }, "incomplete"],
    // 05 pauses automatic placement while a person's label contradicts the evidence.
    [{ ...base, key: "recipe:c", judgment: undefined, withheld: "conflict" }, "conflict"],
    [{ ...base, key: "recipe:u", judgment: { ...base.judgment, course: null } }, "unknown"],
    [{ ...base, key: "recipe:n", judgment: { ...base.judgment, standalone: null } }, "standalone-unknown"],
    [{ ...base, key: "recipe:v", version: 2 }, "missing"],
    [{ ...base, key: "recipe:f", fixable: false }, "unfixable"],
    [{ ...base, key: "recipe:d", judgment: { ...base.judgment, course: "dessert" } }, "unsuitable"],
  ];
  for (const [c, reason] of cases) assert.equal(exclusionOf(c), reason, c.key);
  const result = one(cases.map(([c]) => c));
  assert.equal(result.counts.filled, 0);
  assert.deepEqual(result.exclusions.map(e => e.reason).sort(), cases.map(([, r]) => r).sort());
});

test("a row already planned is judged at the version it fixed: an older version without its own judgment is kept but fills no place", () => {
  const veg = byTitle("合成素菜 01");
  // The plan has v1 while the library judges v2: the row stays, the vegetable place is filled by another dish.
  const newer = { ...veg, version: 2, judgment: { ...veg.judgment, version: 2 } };
  const candidates = POOL.map(c => (c.key === veg.key ? newer : c));
  const result = run({ candidates, plan: [planRow("2026-12-14", "lunch", dishRefOf(veg.recipeId, 1), 0)] });
  assertWellFormed(result, THREE);
  const monday = result.slots[0];
  assert.equal(monday.unverifiedExisting, 1);
  assert.equal(monday.items.find(item => item.source === "existing").role, "extra");
  assert.equal(monday.items.filter(item => item.role !== "extra").length, 4, "the meal still gets all four places");
  assert.equal(keysOf(result).filter(key => key === veg.key).length, 1, "the dish is not suggested again");
  // At the version it fixed, with that version's judgment, the row takes its place.
  const verified = run({ plan: [planRow("2026-12-14", "lunch", dishRefOf(veg.recipeId, 1), 0, veg.judgment)] });
  assert.equal(verified.slots[0].items.find(item => item.source === "existing").role, "vegetable");
  assert.equal(verified.slots[0].unverifiedExisting, 0);
});

test("a dish already in the plan in an older version is the same dish: it is not suggested again", () => {
  const meat = byTitle("合成荤菜 01");
  assert.equal(meat.version, 3);
  const plan = [planRow("2026-12-16", "lunch", dishRefOf(meat.recipeId, 1), 0)];
  for (const seed of ["s1", "s2", "s3", "s4", "s5"]) {
    const result = run({ plan, seed });
    assert.ok(!result.slots.some(slot => slot.items.some(item => item.source === "suggested" && item.key === meat.key)), seed);
    assert.deepEqual(result.alreadyPlanned.map(c => c.key), [meat.key]);
  }
});

test("scarce kinds first: a free place never takes the last vegetable dish a later meal needs", () => {
  const v1 = dish("V1"), v2 = dish("V2"), x1 = dish("X1", { composition: "mixed", containsAnimalIngredients: true });
  for (const seed of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    const result = suggestWeeklyMenu({ slots: week("2026-12-14", 2), template: { dishes: 2, soups: 0, meat: 0, vegetable: 1 }, candidates: [v1, v2, x1], plan: [], seed });
    assert.deepEqual(result.slots.map(slot => slot.items.find(item => item.role === "vegetable")?.key).sort(), [v1.key, v2.key].sort(), seed);
    assert.deepEqual(result.gaps, [{ date: "2026-12-15", mealType: "lunch", role: "any" }]);
  }
});

test("no repeat across lunch and dinner; when the pool runs out the shortage is counted, never padded", () => {
  const result = run({ slots: week("2026-12-14", 5, ["lunch", "dinner"]) });
  assertWellFormed(result, THREE);
  assert.equal(result.counts.places, 40);
  // 7 soups for 10 soup places; 27 standalone main or side dishes for 30 dish places.
  assert.equal(result.counts.filled, 7 + 27);
  assert.deepEqual(result.shortages.map(s => [s.role, s.open, s.filled]), [["soup", 10, 7], ["any", 10, 7]]);
});

test("locks stay put across seeds; a lock that would repeat a planned dish is reported and left out", () => {
  const soup = byTitle("合成汤 03"), lock = { date: "2026-12-15", mealType: "lunch", key: soup.key, version: 1, role: "soup" };
  for (const seed of ["one", "two", "three"]) {
    const tuesday = run({ locks: [lock], seed }).slots[1].items.find(item => item.role === "soup");
    assert.deepEqual([tuesday.key, tuesday.source], [soup.key, "locked"]);
  }
  const result = run({ locks: [lock], plan: [planRow("2026-12-17", "lunch", dishRefOf(soup.recipeId, 1), 0, soup.judgment)] });
  assertWellFormed(result, THREE);
  assert.deepEqual(result.conflicts.map(c => [c.kind, c.pin.date, c.rows?.map(r => r.date)]), [["lock-repeat", "2026-12-15", ["2026-12-17"]]]);
  assert.equal(keysOf(result).filter(key => key === soup.key).length, 1);
});

test("a conflicting lock holds its dish out of the week until the chef decides; a kept pick that no longer matches is only dropped", () => {
  // Each case has exactly one dish that fits, so without the hold the matching would surely place it.
  const only = { dishes: 1, soups: 0, meat: 0, vegetable: 1 };
  const cucumber = dish("凉拌黄瓜"), pin = { date: "2026-12-14", mealType: "lunch", key: cucumber.key, version: 1, fingerprint: cucumber.judgment.fingerprint, role: "vegetable" };
  const newer = { ...cucumber, version: 2, judgment: { ...cucumber.judgment, version: 2 } };
  const version = one([newer], { template: only, locks: [pin] });
  assert.deepEqual([version.conflicts.map(c => [c.kind, c.current]), version.counts.filled, version.slots[0].gaps], [[["lock-version", 2]], 0, ["vegetable"]]);
  const rejudged = { ...cucumber, judgment: { ...cucumber.judgment, fingerprint: "c".repeat(64) } };
  const judgment = one([rejudged], { template: only, locks: [pin] });
  assert.deepEqual([judgment.conflicts.map(c => c.kind), judgment.counts.filled], [["lock-judgment"], 0]);
  // No room on Monday (a judged soup is planned there): the locked soup is not moved to Tuesday.
  const soup = dish("番茄蛋汤", { course: "soup", composition: "mixed", containsAnimalIngredients: true }), planned = dish("已排的汤", { course: "soup" });
  const room = suggestWeeklyMenu({ slots: week("2026-12-14", 2), template: { dishes: 1, soups: 1, meat: 0, vegetable: 0 }, candidates: [soup], seed: "s",
    plan: [planRow("2026-12-14", "lunch", dishRefOf(planned.recipeId, 1), 0, planned.judgment)],
    locks: [{ date: "2026-12-14", mealType: "lunch", key: soup.key, version: 1, fingerprint: soup.judgment.fingerprint, role: "soup" }] });
  assert.deepEqual(room.conflicts.map(c => c.kind), ["lock-no-room"]);
  assert.ok(!keysOf(room).includes(soup.key));
  assert.deepEqual(room.slots[1].gaps, ["any", "soup"]);
  // The same changes on kept picks drop them quietly; the dish comes back under what it is now.
  const kept = one([rejudged], { template: only, keep: [pin] });
  assert.deepEqual([kept.conflicts, roleOf(kept, cucumber.key), kept.slots[0].items[0].source], [[], "vegetable", "suggested"]);
  const keptOld = one([newer], { template: only, keep: [pin] });
  assert.deepEqual([keptOld.conflicts, keptOld.slots[0].items[0].candidate.version], [[], 2]);
});

test("locks that cannot stay are reported with the reason: unjudged, unsuitable, turned down, gone, duplicate, no room", () => {
  const missing = byTitle("合成未判断 01"), dessert = byTitle("合成甜点 01"), meat = byTitle("合成荤菜 02"), soup = byTitle("合成汤 01");
  const existingSoup = byTitle("合成汤 02");
  const result = run({
    exclude: [meat.key],
    plan: [planRow("2026-12-18", "lunch", dishRefOf(existingSoup.recipeId, 1), 0, existingSoup.judgment)],
    locks: [
      { date: "2026-12-14", mealType: "lunch", key: missing.key, version: 1 },
      { date: "2026-12-14", mealType: "lunch", key: dessert.key, version: 1 },
      { date: "2026-12-15", mealType: "lunch", key: meat.key, version: 1 },
      { date: "2026-12-15", mealType: "lunch", key: "recipe:00000000-0000-4000-8000-000000000000", version: 1 },
      { date: "2026-12-16", mealType: "lunch", key: soup.key, version: 1, role: "soup" },
      { date: "2026-12-17", mealType: "lunch", key: soup.key, version: 1, role: "soup" },
      { date: "2026-12-18", mealType: "lunch", key: byTitle("合成汤 04").key, version: 1, role: "soup" },
    ],
  });
  assert.deepEqual(result.conflicts.map(c => [c.kind, c.pin.date, c.reason ?? null]), [
    ["lock-unavailable", "2026-12-14", "unsuitable"],
    ["lock-unavailable", "2026-12-14", "missing"],
    ["lock-unavailable", "2026-12-15", "gone"],
    ["lock-unavailable", "2026-12-15", "excluded"],
    ["lock-duplicate", "2026-12-17", null],
    ["lock-no-room", "2026-12-18", null],
  ]);
  assertWellFormed(result, THREE);
});

test("swap one: the other suggestions are kept, the turned-down dish leaves the week and its place is drawn again", () => {
  const first = run();
  const target = first.slots[2].items.find(item => item.role === "vegetable");
  const keep = first.slots.flatMap(slot => slot.items.filter(item => item !== target).map(item => pinOf(slot, item)));
  const second = run({ keep, exclude: [target.key], seed: "next" });
  assertWellFormed(second, THREE);
  assert.ok(!keysOf(second).includes(target.key));
  second.slots.forEach((slot, i) => slot.items.forEach(item => {
    if (i === 2 && item.role === "vegetable") assert.equal(item.source, "suggested");
    else assert.ok(first.slots[i].items.some(old => old.role === item.role && old.key === item.key) && item.source === "kept");
  }));
  assert.deepEqual(second.conflicts, []);
});

test("swap one in a meal with two free places: every kept dish goes back to the place it was shown at, whichever way its key sorts", () => {
  const first = run({ template: FOUR });
  assertWellFormed(first, FOUR);
  // The seed's order of the two free dishes of a meal is not the order of their keys: kept by key alone, a meal's free
  // dishes change places when one dish elsewhere is swapped.
  const free = first.slots.map(slot => slot.items.filter(item => item.role === "any"));
  assert.ok(free.some(pair => pair[0].key > pair[1].key) && free.some(pair => pair[0].key < pair[1].key), "the seed draws the free dishes both ways round");
  const target = first.slots[0].items.find(item => item.role === "soup");
  const keep = first.slots.flatMap(slot => slot.items.filter(item => item !== target).map(item => pinOf(slot, item)));
  const second = run({ template: FOUR, keep, exclude: [target.key], seed: "next" });
  assertWellFormed(second, FOUR);
  assert.ok(!keysOf(second).includes(target.key));
  second.slots.forEach((slot, i) => slot.items.forEach((item, at) => {
    const old = first.slots[i].items[at];
    assert.equal(item.role, old.role);
    if (old === target) { assert.notEqual(item.key, old.key); assert.equal(item.source, "suggested"); }
    else { assert.equal(item.key, old.key); assert.equal(item.source, "kept"); }
  }));
  assert.deepEqual(second.conflicts, []);
});

test("rows already in a meal are kept: judged rows take their place, others stay as extras that fill nothing", () => {
  const meat5 = byTitle("合成荤菜 05"), meat6 = byTitle("合成荤菜 06"), meat7 = byTitle("合成荤菜 07"), meat8 = byTitle("合成荤菜 08"), dessert = byTitle("合成甜点 01");
  const veg1 = byTitle("合成素菜 01");
  const plan = [
    planRow("2026-12-14", "lunch", dishRefOf(meat5.recipeId, 1), 0, meat5.judgment),
    planRow("2026-12-14", "lunch", "tomato-egg-stir-fry", 1),
    planRow("2026-12-15", "lunch", dishRefOf(meat6.recipeId, 1), 2, meat6.judgment),
    planRow("2026-12-15", "lunch", dishRefOf(meat7.recipeId, 1), 3, meat7.judgment),
    planRow("2026-12-15", "lunch", dishRefOf(meat8.recipeId, 1), 4, meat8.judgment),
    planRow("2026-12-15", "lunch", dishRefOf(dessert.recipeId, 1), 5, dessert.judgment),
    planRow("2026-12-19", "dinner", dishRefOf(veg1.recipeId, 1), 6, veg1.judgment),
  ];
  const result = run({ plan });
  assertWellFormed(result, THREE);
  // Monday: the old Git dish has no judgment, so it fills no place; four places are still filled.
  assert.deepEqual(result.slots[0].items.map(item => [item.role, item.source]), [["meat", "existing"], ["vegetable", "suggested"], ["any", "suggested"], ["soup", "suggested"], ["extra", "existing"]]);
  assert.equal(result.slots[0].unverifiedExisting, 1);
  assert.deepEqual(result.slots[1].items.map(item => [item.role, item.source]), [["meat", "existing"], ["vegetable", "suggested"], ["any", "existing"], ["soup", "suggested"], ["extra", "existing"], ["extra", "existing"]]);
  assert.equal(result.counts.existing, 6);
  assert.ok(!keysOf(result).includes(veg1.key));
});

test("dishes the plan already repeats are reported and left alone", () => {
  const plan = [0, 1, 2].map(i => planRow(["2026-10-05", "2026-10-07", "2026-10-09"][i], i === 2 ? "dinner" : "lunch", "tomato-egg-stir-fry", i));
  const result = run({ slots: week("2026-10-05"), plan });
  assert.deepEqual(result.planRepeats.map(r => [r.key, r.rows.map(row => row.date)]), [["dish:tomato-egg-stir-fry", ["2026-10-05", "2026-10-07", "2026-10-09"]]]);
});

test("a week across the new year: ISO week 2026-53 runs from 28 December to 1 January in day order", () => {
  const slots = week("2026-12-28").reverse();
  const result = run({ slots });
  assert.deepEqual(result.slots.map(slot => slot.date), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
  assert.equal(result.counts.filled, 20);
  const short = run({ slots, candidates: POOL.filter(c => c.judgment?.course !== "soup").concat(POOL.filter(c => c.judgment?.course === "soup").slice(0, 4)) });
  assert.deepEqual(short.gaps, [{ date: "2027-01-01", mealType: "lunch", role: "soup" }]);
});

test("adoption lists new rows with version, place and judgment; recomputing the week shows any change, rows already planned included", () => {
  const meat = byTitle("合成荤菜 05");
  const plan = [planRow("2026-12-14", "lunch", dishRefOf(meat.recipeId, 1), 0, meat.judgment)];
  const before = run({ plan });
  const rows = weeklyAdoption(before);
  assert.equal(rows.length, 19);
  assert.ok(!rows.some(row => row.key === meat.key));
  assert.ok(rows.every(row => row.judgment.version === row.version && row.version === POOL.find(c => c.key === row.key).version));
  const keep = before.slots.flatMap(slot => slot.items.filter(item => item.source !== "existing").map(item => pinOf(slot, item)));
  const again = (candidates, plan2 = plan) => run({ candidates, plan: plan2, keep, seed: before.seed });
  assert.deepEqual(weekChanges(before, again(POOL)), [], "nothing changed: the same week");
  // A suggested meat dish's verdict turns to no on the same version (a person's correction).
  const meatRow = rows.find(row => row.role === "meat");
  const corrected = POOL.map(c => (c.key === meatRow.key ? { ...c, judgment: { ...c.judgment, meatSlotEligible: false, fingerprint: "f".repeat(64) } } : c));
  assert.deepEqual(weekChanges(before, again(corrected), corrected).filter(c => c.key === meatRow.key).map(c => [c.reason, c.existing]), [["judgment", false]]);
  // The planned meat dish is re-judged: it no longer holds Monday's meat place, so the week differs.
  const plannedChanged = [planRow("2026-12-14", "lunch", dishRefOf(meat.recipeId, 1), 0, { ...meat.judgment, meatSlotEligible: false, fingerprint: "d".repeat(64) })];
  assert.deepEqual(weekChanges(before, again(POOL, plannedChanged)).find(c => c.existing), { date: "2026-12-14", mealType: "lunch", key: meat.key, existing: true, reason: "judgment" });
  const bumped = POOL.map(c => (c.key === meatRow.key ? { ...c, version: c.version + 1, judgment: { ...c.judgment, version: c.version + 1 } } : c));
  assert.deepEqual(weekChanges(before, again(bumped), bumped).filter(c => c.key === meatRow.key).map(c => c.reason), ["version"]);
  const removed = POOL.filter(c => c.key !== meatRow.key);
  assert.deepEqual(weekChanges(before, again(removed), removed).filter(c => c.key === meatRow.key).map(c => c.reason), ["gone"]);
});

test("identity, roles and template rules", () => {
  const id = "2fe587dc-0d6f-417c-a2d9-ea75ae8e4fe2";
  assert.deepEqual(plannedDish("kb-2fe587dc0d6f417ca2d9ea75ae8e4fe2-v7"), { key: `recipe:${id}`, version: 7 });
  assert.deepEqual(plannedDish("anything", { source: "knowledge", recipeId: id, recipeVersion: 2 }), { key: `recipe:${id}`, version: 2 });
  assert.equal(stableDishKey("tomato-egg-stir-fry"), "dish:tomato-egg-stir-fry");
  assert.equal(validateWeeklyTemplate(THREE), null);
  assert.ok(validateWeeklyTemplate({ dishes: 3, soups: 1, meat: 2, vegetable: 2 }));
  assert.throws(() => run({ template: { dishes: 3, soups: 1, meat: 3, vegetable: 1 } }), RangeError);
  assert.throws(() => run({ slots: [{ date: "2026-13-01", mealType: "lunch" }] }), RangeError);
});

test("comparing a week with itself finds nothing, even when one meal holds the same dish twice, at one version or two", () => {
  const meat = byTitle("合成荤菜 05");
  const j = version => ({ version, fingerprint: `${version}`.padStart(64, "c"), course: "main", composition: "meat", standalone: true, containsAnimalIngredients: true, meatSlotEligible: true });
  for (const versions of [[1, 1], [1, 2]]) {
    const plan = versions.map((version, index) => planRow("2026-12-14", "lunch", dishRefOf(meat.recipeId, version), index, j(version)));
    const result = suggestWeeklyMenu({ slots: week("2026-12-14", 1), template: THREE, candidates: POOL, plan, seed: "twice" });
    assert.equal(result.slots[0].items.filter(item => item.source === "existing").length, 2, "both rows stay");
    assert.deepEqual(weekChanges(result, result), [], `versions ${versions}`);
    assert.deepEqual(weekChanges(result, structuredClone(result)), [], `versions ${versions}, recomputed`);
    // The second row moving to another meal is a change of that row only.
    const moved = suggestWeeklyMenu({ slots: week("2026-12-14", 2), template: THREE, candidates: POOL, plan: [plan[0], { ...plan[1], date: "2026-12-15" }], seed: "twice" });
    const before = suggestWeeklyMenu({ slots: week("2026-12-14", 2), template: THREE, candidates: POOL, plan, seed: "twice" });
    assert.ok(weekChanges(before, moved).some(change => change.existing && change.key === meat.key), "a planned row that moved is reported");
  }
});
