import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const actions = JSON.parse(read('../../../schemas/prep-board.schema.json')).$defs.PrepAction.enum;

test('each cut has its own self-contained diagram, including when opened directly', () => {
  const seen = new Map();
  for (const action of actions) {
    const svg = read(`../public/guide/cuts/${action}.svg`);
    assert.match(svg, /<svg\b[^>]*\bviewBox="[^"]+"/, action);
    assert.doesNotMatch(svg, /<(?:!|\?|script|image|foreignObject|style|text|animate|set)/i, action);
    assert.doesNotMatch(svg, /\s(?:on\w+|(?:xlink:)?href|style)\s*=|url\((?!#)/i, action);
    for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) {
      assert.ok(svg.includes(`id="${id}"`), `${action} has a broken reference to #${id}`);
    }
    assert.ok(!seen.has(svg), `${action} reuses the diagram for ${seen.get(svg)}`);
    seen.set(svg, action);
  }
});
