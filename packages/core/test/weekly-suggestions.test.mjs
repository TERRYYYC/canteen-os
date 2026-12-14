// 08 weekly suggestions: the pure algorithm on a synthetic pool (fixtures/weekly-synthetic.json) and on a six-recipe
// pool shaped like the real copy. Classification uses ADR-0013 §2.3; the stored field is provisional until 05 lands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { suggestWeeklyMenu, weeklyAdoption, stableDishKey, recipeKey, rolesOf, validateWeeklyTemplate } from "../dist/index.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/weekly-synthetic.json", import.meta.url), "utf8"));
const candidate = r => ({ key: recipeKey(r.id), recipeId: r.id, version: r.version, title: r.title, ...(r.classification ?? {}) });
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
const planRow = (date, mealType, dishRef, index, extra = {}) => ({ date, mealType, dishRef, key: stableDishKey(dishRef), index, ...extra });

function assertWellFormed(result, template) {
  const keys = keysOf(result);
  assert.equal(new Set(keys).size, keys.length, "no dish twice in the plan");
  for (const slot of result.slots) {
    const used = slot.items.filter(item => item.role !== "extra");
    const soups = used.filter(item => item.role === "soup");
    const dishes = used.filter(item => item.role !== "soup");
    assert.ok(soups.length <= template.soups && dishes.length <= template.dishes, "a meal never exceeds its places");
    for (const item of soups) if (item.candidate) assert.equal(item.candidate.course, "soup");
    for (const item of dishes) if (item.candidate) assert.ok(["main", "side"].includes(item.candidate.course), "only main or side dishes take dish places");
    for (const item of used) {
      if (item.role === "meat" && item.candidate) assert.equal(item.candidate.composition, "meat");
      if (item.role === "vegetable" && item.candidate) assert.equal(item.candidate.composition, "vegetable");
    }
  }
}

test("enough recipes: five lunches of three dishes and a soup make 20 different dishes with 5 different soups", () => {
  const result = run();
  assertWellFormed(result, THREE);
  assert.equal(result.counts.places, 20);
  assert.equal(result.counts.filled, 20);
  assert.equal(result.counts.suggested, 20);
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.shortages, []);
  const soups = result.slots.map(slot => slot.items.find(item => item.role === "soup").key);
  assert.equal(new Set(soups).size, 5);
  for (const slot of result.slots) {
    assert.equal(slot.items.length, 4);
    assert.ok(slot.items.some(item => item.candidate.composition === "meat"), "at least one meat dish");
    assert.ok(slot.items.some(item => item.candidate.composition === "vegetable"), "at least one vegetable dish");
  }
  // Recipes outside these menus are listed, never placed.
  assert.deepEqual(result.unclassified.map(c => c.title.en).sort(), ["Synthetic unclassified 01", "Synthetic unclassified 02", "Synthetic unclassified 03"]);
  assert.deepEqual(result.unsuitable.map(c => c.course).sort(), ["dessert", "other", "staple", "staple"]);
  const used = new Set(keysOf(result));
  for (const c of [...result.unclassified, ...result.unsuitable]) assert.ok(!used.has(c.key));
});

test("enough recipes: five lunches of four dishes and a soup make 25 different dishes", () => {
  const result = run({ template: FOUR });
  assertWellFormed(result, FOUR);
  assert.equal(result.counts.filled, 25);
  assert.deepEqual(result.gaps, []);
  for (const slot of result.slots) assert.equal(slot.items.length, 5);
});

test("the seed replays exactly, whatever order the recipes arrive in; another seed draws another week", () => {
  const first = run();
  assert.deepEqual(run(), first);
  const reversed = run({ candidates: [...POOL].reverse() });
  assert.deepEqual(reversed, first);
  const other = run({ seed: "ffee01" });
  assertWellFormed(other, THREE);
  assert.equal(other.counts.filled, 20);
  assert.notDeepEqual(assigned(other), assigned(first));
});

test("six saved recipes like the real copy: what fits is placed once, every missing place is named by day, meal and kind", () => {
  // Shaped like the copy's six recipes once classified: three meat mains, one soup, a dessert and a staple.
  const six = [
    { title: "陈皮排骨", course: "main", composition: "meat" }, { title: "烧椒豆花牛肉", course: "main", composition: "meat" },
    { title: "古法羊腩煲", course: "main", composition: "meat" }, { title: "汤咖喱", course: "soup" },
    { title: "芒果、草莓及奥利奥糯米糍", course: "dessert" }, { title: "游龙戏凤饺子馅", course: "staple" },
  ].map((r, i) => ({ key: recipeKey(`6a000000-0000-4000-8000-00000000000${i + 1}`), recipeId: `6a000000-0000-4000-8000-00000000000${i + 1}`, version: 1, title: { zh: r.title }, course: r.course, ...(r.composition ? { composition: r.composition } : {}) }));
  const result = run({ candidates: six });
  assertWellFormed(result, THREE);
  assert.equal(result.counts.filled, 4);
  assert.equal(new Set(keysOf(result)).size, 4);
  assert.equal(result.gaps.length, 16);
  // Scarce kinds go to the earliest meals; nothing is repeated to fill the rest.
  assert.deepEqual(result.slots.map(slot => slot.items.map(item => item.role).join("+")), ["meat+soup", "meat", "meat", "", ""]);
  assert.deepEqual(result.slots[3].gaps, ["meat", "vegetable", "any", "soup"]);
  assert.deepEqual(result.gaps[0], { date: "2026-12-14", mealType: "lunch", role: "vegetable" });
  assert.deepEqual(result.shortages, [
    { role: "soup", open: 5, filled: 1, available: 1 }, { role: "meat", open: 5, filled: 3, available: 3 },
    { role: "vegetable", open: 5, filled: 0, available: 0 }, { role: "any", open: 5, filled: 0, available: 3 }]);
  assert.deepEqual(result.unsuitable.map(c => c.title.zh).sort(), ["游龙戏凤饺子馅", "芒果、草莓及奥利奥糯米糍"].sort());
  // Before any classification arrives all six are unclassified: nothing is placed and every place is a gap.
  const raw = run({ candidates: six.map(({ course, composition, ...rest }) => rest) });
  assert.equal(raw.counts.filled, 0);
  assert.equal(raw.unclassified.length, 6);
  assert.equal(raw.gaps.length, 20);
});

test("a dish already in the plan in an older version is the same dish: it is not suggested again", () => {
  const meat = byTitle("合成荤菜 01");
  assert.equal(meat.version, 3);
  const plan = [planRow("2026-12-16", "lunch", dishRefOf(meat.recipeId, 1), 0, { course: "main", composition: "meat" })];
  for (const seed of ["s1", "s2", "s3", "s4", "s5"]) {
    const result = run({ plan, seed });
    assert.ok(!result.slots.some(slot => slot.items.some(item => item.source === "suggested" && item.key === meat.key)), seed);
    assert.deepEqual(result.alreadyPlanned.map(c => c.key), [meat.key]);
  }
  // Two versions of one recipe offered together are one dish, at the newer version.
  const both = run({ candidates: [...POOL, { ...meat, version: 2 }], plan: [] });
  assert.equal(keysOf(both).filter(key => key === meat.key).length <= 1, true);
  const placed = both.slots.flatMap(slot => slot.items).find(item => item.key === meat.key);
  if (placed) assert.equal(placed.candidate.version, 3);
});

test("scarce kinds first: a free place never takes the last vegetable dish a later meal needs", () => {
  // Two vegetable dishes and one mixed dish; each lunch needs a vegetable and has one free place.
  const pool = [
    { key: "recipe:v1", recipeId: "v1", version: 1, title: { en: "V1" }, course: "side", composition: "vegetable" },
    { key: "recipe:v2", recipeId: "v2", version: 1, title: { en: "V2" }, course: "side", composition: "vegetable" },
    { key: "recipe:x1", recipeId: "x1", version: 1, title: { en: "X1" }, course: "main", composition: "mixed" },
  ];
  for (const seed of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    const result = suggestWeeklyMenu({ slots: week("2026-12-14", 2), template: { dishes: 2, soups: 0, meat: 0, vegetable: 1 }, candidates: pool, plan: [], seed });
    assert.deepEqual(result.slots.map(slot => slot.items.find(item => item.role === "vegetable")?.key).sort(), ["recipe:v1", "recipe:v2"], seed);
    assert.equal(result.counts.filled, 3);
    assert.deepEqual(result.gaps, [{ date: "2026-12-15", mealType: "lunch", role: "any" }]);
  }
});

test("no repeat across lunch and dinner; when the pool runs out the shortage is counted, never padded", () => {
  const result = run({ slots: week("2026-12-14", 5, ["lunch", "dinner"]) });
  assertWellFormed(result, THREE);
  assert.equal(result.counts.places, 40);
  // 7 soups for 10 soup places; 27 main or side dishes for 30 dish places.
  assert.equal(result.counts.filled, 7 + 27);
  assert.deepEqual(result.shortages.map(s => [s.role, s.open, s.filled]), [["soup", 10, 7], ["any", 10, 7]]);
  assert.equal(result.slots[0].mealType, "lunch");
  assert.equal(result.slots[1].mealType, "dinner");
});

test("locks stay put across seeds; a lock that would repeat a planned dish is reported and left out", () => {
  const soup = byTitle("合成汤 03"), lock = { date: "2026-12-15", mealType: "lunch", key: soup.key, role: "soup" };
  for (const seed of ["one", "two", "three"]) {
    const result = run({ locks: [lock], seed });
    const tuesday = result.slots[1].items.find(item => item.role === "soup");
    assert.equal(tuesday.key, soup.key);
    assert.equal(tuesday.source, "locked");
    assert.equal(result.counts.locked, 1);
  }
  // The same soup is now in the plan on Thursday: the lock conflicts. Thursday keeps its row, Tuesday gets another soup.
  const plan = [planRow("2026-12-17", "lunch", dishRefOf(soup.recipeId, 1), 0, { course: "soup" })];
  const result = run({ locks: [lock], plan });
  assertWellFormed(result, THREE);
  assert.deepEqual(result.conflicts.map(c => [c.kind, c.pin.date, c.rows?.map(r => r.date)]), [["lock-repeat", "2026-12-15", ["2026-12-17"]]]);
  assert.equal(keysOf(result).filter(key => key === soup.key).length, 1);
  assert.equal(result.slots[3].items.find(item => item.role === "soup").source, "existing");
  assert.notEqual(result.slots[1].items.find(item => item.role === "soup").key, soup.key);
});

test("locks that cannot stay are reported with the reason: unclassified, unsuitable, excluded, missing, duplicate, no room", () => {
  const unclassified = byTitle("合成未分类 01"), dessert = byTitle("合成甜点 01"), meat = byTitle("合成荤菜 02"), soup = byTitle("合成汤 01");
  const existingSoup = byTitle("合成汤 02");
  const result = run({
    exclude: [meat.key],
    plan: [planRow("2026-12-18", "lunch", dishRefOf(existingSoup.recipeId, 1), 0, { course: "soup" })],
    locks: [
      { date: "2026-12-14", mealType: "lunch", key: unclassified.key },
      { date: "2026-12-14", mealType: "lunch", key: dessert.key },
      { date: "2026-12-15", mealType: "lunch", key: meat.key },
      { date: "2026-12-15", mealType: "lunch", key: "recipe:00000000-0000-4000-8000-000000000000" },
      { date: "2026-12-16", mealType: "lunch", key: soup.key, role: "soup" },
      { date: "2026-12-17", mealType: "lunch", key: soup.key, role: "soup" },
      { date: "2026-12-18", mealType: "lunch", key: byTitle("合成汤 04").key, role: "soup" },
    ],
  });
  assert.deepEqual(result.conflicts.map(c => [c.kind, c.pin.date, c.reason ?? null]), [
    ["lock-unavailable", "2026-12-14", "unsuitable"],
    ["lock-unavailable", "2026-12-14", "unclassified"],
    ["lock-unavailable", "2026-12-15", "missing"],
    ["lock-unavailable", "2026-12-15", "excluded"],
    ["lock-duplicate", "2026-12-17", null],
    ["lock-no-room", "2026-12-18", null],
  ]);
  assertWellFormed(result, THREE);
  assert.equal(result.slots[2].items.find(item => item.role === "soup").key, soup.key);
  assert.ok(!keysOf(result).includes(meat.key), "an excluded recipe is never suggested");
});

test("swap one: the other suggestions are kept, the turned-down dish leaves the week and its place is drawn again", () => {
  const first = run();
  const target = first.slots[2].items.find(item => item.role === "vegetable");
  const keep = first.slots.flatMap(slot => slot.items.filter(item => item !== target).map(item => ({ date: slot.date, mealType: slot.mealType, key: item.key, role: item.role })));
  const second = run({ keep, exclude: [target.key], seed: "next" });
  assertWellFormed(second, THREE);
  assert.ok(!keysOf(second).includes(target.key));
  second.slots.forEach((slot, i) => slot.items.forEach(item => {
    if (i === 2 && item.role === "vegetable") { assert.equal(item.source, "suggested"); assert.notEqual(item.key, target.key); }
    else { assert.equal(item.source, "kept"); assert.equal(item.key, first.slots[i].items.find(old => old.role === item.role && old.key === item.key)?.key); }
  }));
  assert.deepEqual(second.conflicts, [], "kept suggestions never raise conflicts");
});

test("rows already in a meal are kept: classified rows take their place, a row without a course takes a free place, the rest stay as extras", () => {
  const meat = byTitle("合成荤菜 05"), meat2 = byTitle("合成荤菜 06"), meat3 = byTitle("合成荤菜 07");
  const plan = [
    planRow("2026-12-14", "lunch", dishRefOf(meat.recipeId, 1), 0, { course: "main", composition: "meat" }),
    planRow("2026-12-14", "lunch", "tomato-egg-stir-fry", 1),
    planRow("2026-12-15", "lunch", dishRefOf(meat2.recipeId, 1), 2, { course: "main", composition: "meat" }),
    planRow("2026-12-15", "lunch", dishRefOf(meat3.recipeId, 1), 3, { course: "main", composition: "meat" }),
    planRow("2026-12-15", "lunch", dishRefOf(byTitle("合成荤菜 08").recipeId, 1), 4, { course: "main", composition: "meat" }),
    planRow("2026-12-15", "lunch", dishRefOf(byTitle("合成甜点 01").recipeId, 1), 5, { course: "dessert" }),
    // A meal that is not being filled still counts against repeats.
    planRow("2026-12-19", "dinner", dishRefOf(byTitle("合成素菜 01").recipeId, 1), 6, { course: "side", composition: "vegetable" }),
  ];
  const result = run({ plan });
  assertWellFormed(result, THREE);
  const monday = result.slots[0];
  assert.deepEqual(monday.items.map(item => [item.role, item.source]), [["meat", "existing"], ["vegetable", "suggested"], ["any", "existing"], ["soup", "suggested"]]);
  assert.equal(monday.unclassifiedExisting, 1);
  const tuesday = result.slots[1];
  assert.deepEqual(tuesday.items.map(item => [item.role, item.source]), [["meat", "existing"], ["vegetable", "suggested"], ["any", "existing"], ["soup", "suggested"], ["extra", "existing"], ["extra", "existing"]]);
  assert.equal(result.counts.existing, 6);
  assert.ok(!keysOf(result).includes(byTitle("合成素菜 01").key), "a dish planned outside the filled meals is not suggested");
  assert.equal(result.alreadyPlanned.length, 6);
});

test("dishes the plan already repeats are reported and left alone", () => {
  const plan = [0, 1, 2].map(i => planRow(["2026-10-05", "2026-10-07", "2026-10-09"][i], i === 2 ? "dinner" : "lunch", "tomato-egg-stir-fry", i));
  const result = run({ slots: week("2026-10-05"), plan });
  assert.deepEqual(result.planRepeats.map(r => [r.key, r.rows.map(row => row.date)]), [["dish:tomato-egg-stir-fry", ["2026-10-05", "2026-10-07", "2026-10-09"]]]);
  assert.equal(result.slots[0].items.filter(item => item.source === "existing").length, 1);
  assert.equal(result.slots[2].items.filter(item => item.source === "existing").length, 1);
});

test("a week across the new year: ISO week 2026-53 runs from 28 December to 1 January in day order", () => {
  const slots = week("2026-12-28").reverse();
  const result = run({ slots });
  assert.deepEqual(result.slots.map(slot => slot.date), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
  assert.equal(result.counts.filled, 20);
  const short = run({ slots, candidates: POOL.filter(c => c.course !== "soup").concat(POOL.filter(c => c.course === "soup").slice(0, 4)) });
  assert.deepEqual(short.gaps, [{ date: "2027-01-01", mealType: "lunch", role: "soup" }]);
});

test("adoption lists only new rows, by day and meal, dishes before the soup, with the exact recipe version", () => {
  const meat = byTitle("合成荤菜 05");
  const result = run({ plan: [planRow("2026-12-14", "lunch", dishRefOf(meat.recipeId, 1), 0, { course: "main", composition: "meat" })], locks: [{ date: "2026-12-15", mealType: "lunch", key: byTitle("合成汤 03").key }] });
  const rows = weeklyAdoption(result);
  assert.equal(rows.length, 19);
  assert.ok(!rows.some(row => row.key === meat.key));
  assert.deepEqual(rows.slice(0, 3).map(row => [row.date, POOL.find(c => c.key === row.key).course]), [["2026-12-14", "side"], ["2026-12-14", POOL.find(c => c.key === rows[1].key).course], ["2026-12-14", "soup"]]);
  for (const row of rows) assert.equal(row.version, POOL.find(c => c.key === row.key).version);
  assert.ok(rows.some(row => row.key === byTitle("合成汤 03").key && row.date === "2026-12-15"));
});

test("identity, roles and template rules", () => {
  const id = "2fe587dc-0d6f-417c-a2d9-ea75ae8e4fe2";
  assert.equal(stableDishKey("kb-2fe587dc0d6f417ca2d9ea75ae8e4fe2-v1"), `recipe:${id}`);
  assert.equal(stableDishKey("kb-2fe587dc0d6f417ca2d9ea75ae8e4fe2-v7"), `recipe:${id}`);
  assert.equal(stableDishKey("anything", { source: "knowledge", recipeId: id }), `recipe:${id}`);
  assert.equal(stableDishKey("tomato-egg-stir-fry"), "dish:tomato-egg-stir-fry");
  assert.deepEqual(rolesOf({ course: "side", composition: "meat" }), ["meat", "any"]);
  assert.deepEqual(rolesOf({ course: "main" }), ["any"]);
  assert.deepEqual(rolesOf({ course: "staple", composition: "vegetable" }), []);
  assert.equal(validateWeeklyTemplate(THREE), null);
  assert.ok(validateWeeklyTemplate({ dishes: 3, soups: 1, meat: 2, vegetable: 2 }));
  assert.throws(() => run({ template: { dishes: 3, soups: 1, meat: 3, vegetable: 1 } }), RangeError);
  assert.throws(() => run({ slots: [{ date: "2026-13-01", mealType: "lunch" }] }), RangeError);
});

test("locking dishes from a seed's own week and replaying that seed gives the same week", () => {
  const first = run({ template: FOUR });
  const locks = first.slots.flatMap(slot => slot.items.filter((_, i) => i % 2 === 0).map(item => ({ date: slot.date, mealType: slot.mealType, key: item.key, role: item.role })));
  const replay = run({ template: FOUR, locks });
  assert.deepEqual(replay.slots.map(slot => slot.items.map(item => `${item.role}:${item.key}`)), first.slots.map(slot => slot.items.map(item => `${item.role}:${item.key}`)));
  assert.equal(replay.counts.locked, locks.length);
});
