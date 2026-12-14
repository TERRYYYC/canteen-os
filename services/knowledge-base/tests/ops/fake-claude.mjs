// A stand-in for the claude CLI in tests: never the real one, never a paid call. On PATH there is only this fake and node, so
// the real CLI cannot be reached. It answers every dish and row it is sent in the job's JSON contract and logs each call.
// FAKE_CLAUDE_COST sets the cost it reports ('none' reports none); with FAKE_CLAUDE_HANG_AFTER=n, calls after the nth hang,
// as a run interrupted in the middle of a call.
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SCRIPT = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = process.getBuiltinModule('node:fs');
let input = '';
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const log = process.env.FAKE_CLAUDE_LOG;
  const calls = log && existsSync(log) ? readFileSync(log, 'utf8').split('\\n').filter(Boolean).length : 0;
  if (log) appendFileSync(log, JSON.stringify({ call: calls + 1, flags: process.argv.slice(2).filter(a => a.startsWith('--')) }) + '\\n');
  const hangAfter = Number(process.env.FAKE_CLAUDE_HANG_AFTER || 0);
  if (hangAfter && calls + 1 > hangAfter) { setInterval(() => {}, 1000); return; }
  const sent = JSON.parse(input.includes('\\n\\n') ? input.slice(input.lastIndexOf('\\n\\n') + 2) : input);
  const items = sent.dishes.map(dish => ({ ref: dish.ref, course: 'side', composition: 'vegetable', basis: '假模型', standalone: true, containsAnimalIngredients: false,
    rows: dish.rows.map(row => ({ ref: row.ref, role: 'main', roleBasis: '假模型', animal: 'none', identity: { status: 'undetermined', reason: '假模型' } })) }));
  const cost = process.env.FAKE_CLAUDE_COST || '0.0123';
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, result: JSON.stringify({ items }),
    modelUsage: { 'fake-model': {} }, ...(cost === 'none' ? {} : { total_cost_usd: Number(cost) }) }));
});
`;

export async function fakeClaude(extra = {}) {
  const bin = await mkdtemp(join(tmpdir(), 'fake-claude-'));
  await writeFile(join(bin, 'claude'), SCRIPT);
  await chmod(join(bin, 'claude'), 0o755);
  const log = join(bin, 'calls.jsonl');
  return { bin, log, env: { ...process.env, PATH: `${bin}:${dirname(process.execPath)}`, FAKE_CLAUDE_LOG: log, ...extra },
    calls: async () => (existsSync(log) ? (await readFile(log, 'utf8')).split('\n').filter(Boolean).length : 0) };
}

export const lines = async file => (existsSync(file) ? (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);

// Wait until a condition holds (a file has a line, a call came in), checking every 100 ms.
export async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('timed out waiting');
}
