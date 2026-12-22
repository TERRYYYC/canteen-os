import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the shareable guide contains only local public artwork and no login, server or plan dependency', () => {
  const script = fileURLToPath(new URL('../scripts/export-kitchen-guide.mjs', import.meta.url));
  const html = execFileSync(process.execPath, [script], { encoding: 'utf8', maxBuffer: 6 * 1024 * 1024 });
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /<script[^>]*\bsrc=|<link |canteenos\.token|sessionStorage|#\/admin|\/local\/plans|127\.0\.0\.1|\/Users\/|\.sqlite|\/logins\//);
  const raw = html.match(/<script type="application\/json" id="guide-images">([^<]*)<\/script>/);
  assert.ok(raw);
  const images = Object.values(JSON.parse(raw[1]));
  assert.equal(images.filter(v => v.startsWith('data:image/webp;base64,')).length,4);
  assert.equal(images.filter(v => v.startsWith('data:image/svg+xml;base64,')).length,43);
  assert.equal(images.length,47);
});
