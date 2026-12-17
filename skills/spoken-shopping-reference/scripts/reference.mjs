#!/usr/bin/env node
/**
 * 本单参考量（ADR-0013 §4）的命令行，给跑口述 Skill 的 agent 用。
 *
 *   node skills/spoken-shopping-reference/scripts/reference.mjs template  --list <清单编号> --out <录入表.json|csv>
 *   node skills/spoken-shopping-reference/scripts/reference.mjs preview   --list <清单编号> [--transcript "<原话>" | --transcript-file <文件>] [--sheet <填好的录入表>] [--whole-row <行号>] [--row <行号>] --out <预览.json>
 *   node skills/spoken-shopping-reference/scripts/reference.mjs confirm   --list <清单编号> --preview <预览.json> --yes
 *   node skills/spoken-shopping-reference/scripts/reference.mjs show      --list <清单编号>
 *
 * 服务地址用 --api-base 或环境变量 CANTEENOS_API_BASE；钥匙只从环境变量 CANTEENOS_TOKEN 读，不收命令行参数，
 * 也不写进任何输出。这里不判读任何一句话：录入表和预览都由服务端的 Worker 给出，本脚本只负责取表、把填好的
 * 三列按行标识放回去、把 Worker 的裁决念给师傅听，以及把「预览里已就绪的行」原样交给确认接口。
 * 唯一的写入是 confirm，并且只发预览判定 ready 的行；同一份预览文件重试沿用同一个请求编号。
 * 一行合并了多餐而口述只说其中一餐时，预览把这一行的来源展开并停下（不分摊）。师傅确认作用于整行后，
 * 加 --whole-row <行号> 再预览：命令把听到的那个数作为这一行的手填值交回服务端裁决，自己不判读也不改写。
 * 两行同名、口述只说了名字时，加 --row <行号> 说是哪一行。这是选择，不是手填：命令把选的行连同原话交回
 * 服务端，按原话说的日期和餐次再裁一次，所以跨了几餐的行照样先停下。
 * CSV 的列名和合并规则取自 core（packages/core/dist），所以先 `pnpm -C packages/core build`。
 *
 * 退出码：0 完成；2 用法不对、--whole-row 没有对上被拦下的行、--row 没有对上等选择的同名行，或没有钥匙；3 预览还有要补的行，没有可确认的内容；4 服务拒绝或连不上（确认被拒时没有写入）。
 */
import { createHash, randomUUID } from 'node:crypto';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../../../packages/core/dist/index.js';

const CONFIRM_DRAFT = 'shopping-reference-confirm-draft/1';
const TOKEN_ENV = 'CANTEENOS_TOKEN';
const USAGE = `用法：
  reference.mjs template --list <清单编号> --out <录入表.json|csv>
  reference.mjs preview --list <清单编号> [--transcript "<原话>" | --transcript-file <文件>] [--sheet <填好的录入表>] [--whole-row <行号>] [--row <行号>] --out <预览.json>
  reference.mjs confirm --list <清单编号> --preview <预览.json> --yes
  reference.mjs show --list <清单编号>
--whole-row <行号>：一行合并了多餐、口述只说其中一餐时，师傅确认这个数作用于整行。只在和 --transcript 一起时有效。
--row <行号>：两行同名、口述只说了名字时，选是哪一行。它是选择，不是手填：选的行仍按原话说的日期和餐次裁决。只在和 --transcript 一起时有效。
可选：--api-base <服务地址>（或环境变量 CANTEENOS_API_BASE）。钥匙只从环境变量 ${TOKEN_ENV} 读。`;

/** 读回、单位、餐次和裁决的中文说法。和采购页的中文文案保持一致。 */
const UNITS = { g: '克', kg: '千克', ml: '毫升', l: '升', pcs: '个', pack: '包', tbsp: '汤匙', tsp: '茶匙', pinch: '撮' };
const MEALS = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐' };
const MEAL_RANK = { breakfast: 0, lunch: 1, dinner: 2 };
const REASONS = {
  'ambiguous-row': '清单里有两行都叫这个名字，选是哪一行',
  'unknown-ingredient': '清单里没有这一项',
  'missing-target': '没有说要改哪一行',
  'missing-unit': '缺单位',
  'unit-unconfirmed': '这个单位要换算，确认建议值后才采用',
  'scope-mismatch': '说的日期或餐次不在这份清单里',
  'ambiguous-day': '清单里有不止一个这一天，没说是哪一天',
  'row-scope-wider': '这一行还用于别的餐次；参考量是整行一个数，不分摊',
  'duplicate-target': '这一行被说了两次，留一个',
  'ambiguous-amount': '这一句里说了两个数，没说是哪一个；留一个再说',
  'unclear-request': '这一句里既说了「不」或「别」，又说了要怎么改，没听懂是哪一件；请再说一次，或改用手填',
  'invalid-quantity': '这个数不能保存（负数、百分比，或没有数字）',
  'vague-amount': '「适量」不是确定数值，不作保存',
};
const NOTES = {
  keep: '这一项保持不改',
  cancel: '已取消未确认的修改',
  unchanged: '和已保存的值相同',
  'recipe-quantity': '每份净料是菜谱用量，不是本次参考量',
  'original-recipe': '原方用量没有被改动',
  'purchase-status': '购买状态要另走采购状态入口，没有自动打勾',
};

class Refused extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function parseArgs(argv) {
  const options = { command: argv[0], transcript: undefined };
  const takes = new Set(['list', 'out', 'sheet', 'transcript', 'transcript-file', 'preview', 'api-base', 'whole-row', 'row']);
  for (let index = 1; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--yes') options.yes = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (takes.has(arg.slice(2))) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Refused(`${arg} 后面要有内容\n${USAGE}`, 2);
      options[arg.slice(2)] = value;
      index++;
    } else throw new Refused(`不认识 ${arg}\n${USAGE}`, 2);
  }
  const need = (...names) => {
    for (const name of names) if (!options[name]) throw new Refused(`缺少 --${name}\n${USAGE}`, 2);
  };
  if (options.help || !options.command) throw new Refused(USAGE, options.help ? 0 : 2);
  if (options['whole-row'] !== undefined && options.command !== 'preview') throw new Refused(`--whole-row 只用于 preview：它确认的是口述里听到的那个数要作用于整行。\n${USAGE}`, 2);
  if (options.row !== undefined && options.command !== 'preview') throw new Refused(`--row 只用于 preview：它说的是同名的几行里选哪一行。\n${USAGE}`, 2);
  if (options.command === 'template') need('list', 'out');
  else if (options.command === 'preview') need('list', 'out');
  else if (options.command === 'confirm') need('list', 'preview');
  else if (options.command === 'show') need('list');
  else throw new Refused(`没有 ${options.command} 这一步\n${USAGE}`, 2);
  return options;
}

/** 服务端的每一次回答都当作不可信输入：结构不对就停，不猜。 */
function expect(condition, message) {
  if (!condition) throw new Refused(message, 4);
}

async function call(context, method, route, { body, headers, writing = false } = {}) {
  const { apiBase, token } = context;
  let response;
  try {
    response = await fetch(new URL(route, apiBase), {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    // 一个发出后没有回答的确认可能已经落盘：同一个预览文件重试会被认出来，不会写两次。
    throw new Refused(writing
      ? '连不上服务，确认的结果未知。用同一份预览文件再执行一次 confirm：请求编号相同，服务端不会重复保存。'
      : '连不上服务，这一步什么都没有做。', 4);
  }
  const text = await response.text();
  let answered = null;
  try { answered = text ? JSON.parse(text) : null; } catch { answered = null; }
  if (!response.ok) {
    const error = answered?.errors?.[0] ?? {};
    const words = error.words?.zh ?? error.message ?? '没有说明';
    throw new Refused(`服务拒绝（${response.status}${error.code ? ` ${error.code}` : ''}）：${words}${error.detail ? `（${error.detail}）` : ''}`, 4);
  }
  expect(answered && typeof answered === 'object', '服务的回答不是 JSON，这一步没有完成。');
  return answered;
}

const amount = quantity => (quantity ? `${quantity.value} ${UNITS[quantity.unit] ?? quantity.unit}` : '');
const dateText = iso => `${Number(iso.slice(5, 7))} 月 ${Number(iso.slice(8, 10))} 日`;
/** The list's scope read in kitchen order (date, then breakfast, lunch, dinner), not in the order its slots are keyed. */
const scopeText = selection => {
  const slots = [...selection].sort((a, b) => a.date.localeCompare(b.date) || MEAL_RANK[a.mealType] - MEAL_RANK[b.mealType])
    .map(slot => `${dateText(slot.date)}${MEALS[slot.mealType] ?? slot.mealType}`);
  return slots.length > 3 ? `${slots.slice(0, 3).join('、')}等 ${slots.length} 餐` : slots.join('、');
};
// An amount or a clearing that named no row has neither a number nor a name to read back.
const rowName = change => !change.row && !change.label ? '没有说是哪一行'
  : `${change.row ? `第 ${change.row} 行 ` : ''}${change.label}${change.dish ? ` · ${change.dish}` : ''}`;

/**
 * 把预览念给师傅听：范围、每一项改什么、哪些还要补、哪些话只是记下，以及其余各行不动。
 * 和采购页一样，只念服务端的裁决，不改写任何一行。
 */
export function readback(preview, rowCount) {
  const lines = [`清单 ${preview.listId} · ${scopeText(preview.basis.selection)} · 基于已保存的 ${preview.expectedBlobSha.slice(0, 12)}`];
  const rows = preview.changes ?? [];
  const ready = rows.filter(change => change.status === 'ready');
  const open = rows.filter(change => change.status !== 'ready');
  if (ready.length) {
    lines.push(`将保存 ${ready.length} 项：`);
    for (const change of ready) {
      const before = change.before?.quantity ? `本次参考 ${amount(change.before.quantity)}` : '空白';
      const after = change.operation === 'clear' ? '清除' : `本次参考 ${amount(change.quantity)}`;
      lines.push(`  ${rowName(change)}：${before} → ${after}`);
    }
  }
  if (open.length) {
    lines.push(`待补 ${open.length} 项（补齐前不会保存）：`);
    for (const change of open) {
      const heard = change.operation === 'clear' ? '清除' : change.quantity ? `本次参考 ${amount(change.quantity)}` : `本次参考 ${change.amount ?? ''}`.trim();
      const names = change.candidates?.length ? `（同名 ${change.candidates.length} 行：${change.candidates.map(row => row.dish).join('、')}）` : '';
      // A clearing refused for its amount is one with an amount typed beside it: a clearing has no amount of its own to be wrong.
      const why = (change.reasons ?? []).map(code => code === 'invalid-quantity' && change.operation === 'clear'
        ? '清除旁边还留着数值或单位：清除时这两格要留空；要留数量就把操作改成 set' : REASONS[code] ?? code);
      lines.push(`  ${rowName(change)}${names}：${heard} —— ${why.join('；')}`);
      if (change.suggestion) lines.push(`    建议换算为 ${amount(change.suggestion)}，确认后才采用`);
      // A row used in several places is opened up: where it comes from, and the ways to answer it.
      if (change.uses?.length) {
        lines.push(`    这一行来自：${change.uses.map(use => `${dateText(use.date)}${MEALS[use.mealType] ?? use.mealType} ${use.dish}（${use.covered ? '说到的' : '没说到'}）`).join('；')}`);
        const typed = change.operation === 'clear' ? '填成 clear' : `填成同样的数${change.suggestion ? '（采用建议值）' : ''}`;
        const reasons = change.reasons ?? [];
        if (reasons.includes('row-scope-wider')) {
          lines.push(`    确认${change.operation === 'clear' ? '清除' : '作用于'}整行：再加 --whole-row ${change.row} 预览，或在录入表里把这一行${typed}。只改其中一餐：换一份范围更窄的已存清单再口述。`);
        } else if (reasons.includes('ambiguous-day')) {
          // A weekday the list has more than once: which of them was meant is the cook's to say; taking the row whole is no answer to it.
          lines.push(`    说清楚是哪一天的日期（例如「${dateText(change.uses[0].date)}」）再预览；这几天的同一行都要改，就说「每个周几」。参考量是整行一个数，不分摊。`);
        } else {
          // A day or a meal the list does not have: the words are what needs correcting, not the row.
          lines.push(`    核对日期或餐次后再说一次：这一行只用于上面这些餐次。参考量是整行一个数，不分摊。`);
        }
      }
    }
  }
  const notes = preview.notes ?? [];
  if (notes.length) {
    lines.push('不改，只是记下：');
    for (const note of notes) lines.push(`  ${note.quote ? `「${note.quote}」` : ''}${NOTES[note.code] ?? note.code}`);
  }
  const touched = new Set(rows.map(change => change.ingredientRef).filter(Boolean)).size;
  const rest = Math.max(rowCount - touched, 0);
  if (open.length) lines.push(`其余 ${rest} 项不动。补齐或去掉要补的行，再预览一次。`);
  else lines.push(ready.length ? `只改这 ${ready.length} 项，其他 ${rest} 项不动。可以确认。` : `没有要保存的改动，${rest} 项都不动。`);
  return lines.join('\n');
}

const validListId = id => /^[a-z][a-z0-9-]*$/.test(id ?? '');

/** A row someone typed into a sheet, as the cook reads it back. */
const typedText = (label, operation, quantity) => `${label} ${operation === 'clear' ? '清除' : quantity ? `本次参考 ${amount(quantity)}` : '本次参考'}`;
const typedOfSheet = sheet => (sheet?.items ?? []).filter(row => row.operation !== 'keep' || row.quantity != null).map(row => typedText(row.label, row.operation, row.quantity));
/**
 * The rows of a sheet someone has begun: a number or a unit filled in, or an operation other than the keep a blank
 * export carries, wherever the row sits and whatever its reading columns hold.
 */
const typedRows = text => core.referenceCsvRows(text).slice(1).filter(cells => (cells[3] ?? '').trim() !== '' || (cells[4] ?? '').trim() !== ''
  || !['', 'keep'].includes((cells[5] ?? '').trim().toLowerCase()));
/**
 * How many rows a CSV has typed. A file that cannot be read as a CSV counts as typed: a file under the name an export
 * would write to is then never written over.
 */
const typedCsvRows = text => { try { return typedRows(text).length; } catch { return 1; } };
/**
 * A file under a name this export would write to is looked at first. A sheet someone has typed into is work: it is
 * never replaced by a blank one, whoever cut it: a filled sheet of another list under that name is kept too. An empty
 * sheet, or a file that is not a sheet, is written over as asked.
 */
function unfilledOrStop(file, listId) {
  if (!existsSync(file)) return;
  const text = safeText(file);
  let sheet; try { sheet = JSON.parse(text); } catch { sheet = undefined; }
  const draft = sheet?.format === core.REFERENCE_DRAFT_FORMAT;
  const typed = draft ? typedOfSheet(sheet).length : file.endsWith('.csv') ? typedCsvRows(text) : 0;
  expect(!typed, draft && sheet.listId !== listId
    ? `同名文件 ${file} 是另一份清单（${sheet.listId}）填过的录入表（${typed} 行有改动），导出会用空白表把它盖掉。请换个文件名导出，或先把那份另存。`
    : `同名文件 ${file} 已经填过（${typed} 行有改动），导出会用空白表把它盖掉。请换个文件名导出，或先把填过的那份另存。`);
}

/** 导出带行标识的录入表。只读。 */
async function template(context, options) {
  const result = await call(context, 'GET', `/shopping-list/${options.list}/reference-template`);
  expect(result.ok === true && result.template?.format === core.REFERENCE_DRAFT_FORMAT && result.template.listId === options.list, '服务给的不是这份清单的录入表。');
  const sheet = result.template;
  const csv = options.out.endsWith('.csv');
  // Both outputs are looked at before either is written, so a refusal leaves both as they were.
  // A CSV carries rows only. Its list, scope and saved state live in the JSON original beside it, the way the acceptance
  // sample pairs its sheet with its JSON. A file of someone else's under that name is not replaced.
  const twin = csv ? originalPath(options.out) : null;
  unfilledOrStop(options.out, sheet.listId);
  if (twin) {
    expect(!existsSync(twin) || isDraftOf(JSON.parse(safeText(twin)), sheet.listId), `同名文件 ${twin} 已存在，而且不是这份清单的录入表原件。请换个文件名导出。`, 4);
    unfilledOrStop(twin, sheet.listId);
  }
  writeFileSync(options.out, csv ? core.referenceTemplateCsv(sheet, sourceOf(sheet)) : `${JSON.stringify(sheet, null, 2)}\n`, { mode: 0o600 });
  if (csv) writeFileSync(twin, `${JSON.stringify(sheet, null, 2)}\n`, { mode: 0o600 });
  console.log(`已导出 ${options.list} 的录入表：${sheet.items.length} 行，基于已保存的 ${sheet.expectedBlobSha.slice(0, 12)}。`);
  console.log(csv ? '只填「本次参考数值」「单位」「操作」三列：设定写数值、规范单位和 set；清除写 clear，数值和单位留空；其余行保持 keep。'
    : '只改每行的 operation 和 quantity：设定写 set 和 {value, unit}；清除写 clear 且不带 quantity；其余行保持 keep。');
  if (csv) {
    console.log(`同时写了同名 .json 原件：这份 CSV 的清单编号、范围和保存状态在里面，两者要放在一起用。`);
    console.log('最后一列「导出来源（只读）」说明这份表是从哪一版清单导出的，每一行都一样：排序时整行一起移动，不要删改。');
  }
  console.log('这是输入草稿，不是清单：不要把它交给整份清单的保存接口。');
}

const canonicalJson = value => JSON.stringify(value, (_key, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
/**
 * 录入表导出时的范围必须还是清单现在的范围。清单在那之后扩大或缩小过，同一行现在可能代表别的餐次：不悄悄换过去，
 * 停下来说明前后范围，重新导出。清单在导出后是否保存过，由 sameCutOrStop 另外比。
 */
function sameScopeOrStop(cut, saved) {
  const slots = basis => JSON.stringify([...(basis?.selection ?? [])].map(canonicalJson).sort());
  expect(cut?.selection && canonicalJson({ ...cut, selection: [] }) === canonicalJson({ ...saved, selection: [] }) && slots(cut) === slots(saved),
    `录入表导出后清单的范围变了：导出时是 ${scopeText(cut?.selection ?? [])}，现在是 ${scopeText(saved.selection)}。请重新导出再填。`);
}
const isDraftOf = (value, listId) => value?.format === core.REFERENCE_DRAFT_FORMAT && value.listId === listId;
/**
 * 录入表只照它导出时的那份清单来判。导出之后清单保存过（blob 变了），哪怕范围没变、每一行都对得上，也不换成最新的清单：
 * 表里的数是照当时的清单填的，直接裁决会给出一份可确认的预览，悄悄盖掉别人后来存的值。停下来说明前后和填过的行，重新导出再填。
 */
function sameCutOrStop(cut, saved, typed) {
  expect(cut?.expectedBlobSha === saved.expectedBlobSha, `录入表导出后清单保存过：导出时基于已保存的 ${String(cut?.expectedBlobSha).slice(0, 12)}，现在是 ${saved.expectedBlobSha.slice(0, 12)}。`
    + (typed.length ? `你填过：${typed.join('；')}。` : '') + '请重新导出，在新表里再填一次，然后重新预览。', 4);
}
const originalPath = file => file.replace(/\.csv$/i, '.json');
const safeText = file => readFileSync(file, 'utf8');
/**
 * The source column of a sheet: the saved list version its JSON original was cut from, hashed. Core gives the text and
 * stays a pure function; the SHA-256 is taken here, where a digest is at hand. Nothing typed into the sheet is part of it.
 */
const sourceOf = template => 'ref1-' + createHash('sha256').update(core.referenceTemplateSourceText(template), 'utf8').digest('hex');
/** A CSV's own list, scope and saved state are in the JSON original it was exported with, beside it under the same name. */
function originalOf(csv) {
  const twin = originalPath(csv);
  expect(existsSync(twin), `这份 CSV 没有同名的 JSON 原件（${twin}）。清单编号、范围和保存状态都在原件里：请把导出时一起导出的那份放在旁边，或改填 JSON。`);
  let original;
  try { original = JSON.parse(safeText(twin)); } catch { throw new Refused(`CSV 的 JSON 原件（${twin}）不是完好的 JSON。`, 4); }
  return original;
}

/**
 * 填好的录入表按行标识放回模板。读-me 列以服务端为准；行标识或快照对不上的行一律停下并说明，
 * 不按行号或名字猜。录入表必须是照清单现在这一版导出的：导出后清单保存过就停下（见 sameCutOrStop）。
 */
const rowKey = row => `${row?.ingredientRef}|${[...(row?.snapshotRefs ?? [])].sort().join('|')}`;
export function mergeSheet(fresh, sheet) {
  expect(sheet?.format === core.REFERENCE_DRAFT_FORMAT && sheet.listId === fresh.listId, '录入表不是这份清单的，请从导出的那份开始填。');
  expect(sheet.shoppingListVersion === fresh.shoppingListVersion, '录入表和清单的版本不一致，请重新导出。');
  sameScopeOrStop(sheet.basis, fresh.basis);
  sameCutOrStop(sheet, fresh, typedOfSheet(sheet));
  const filled = new Map();
  for (const row of sheet.items ?? []) {
    expect(!filled.has(rowKey(row)), `录入表里有一行出现了两次：第 ${row.row} 行 ${row.label}`);
    filled.set(rowKey(row), row);
  }
  const items = fresh.items.map(item => {
    const mine = filled.get(rowKey(item));
    if (!mine) throw new Refused(`录入表缺少清单的第 ${item.row} 行（${item.label}），请用完整的一份再填。`, 4);
    expect(['keep', 'set', 'clear'].includes(mine.operation), `第 ${item.row} 行的操作只能是 keep、set 或 clear。`);
    // A row on keep carries no amount, the way the CSV sheet refuses it: what was typed there reached no row.
    expect(mine.operation !== 'keep' || mine.quantity == null, `第 ${item.row} 行（${item.label}）保持 keep 时不要带 quantity：要设定就改成 set 并填数量，要清除就改成 clear 且不带 quantity。`);
    // What was typed travels as typed. A clearing with an amount beside it is left for the service to judge and refuse:
    // taken off here, the row would confirm as a clearing the cook did not settle.
    return { ...item, operation: mine.operation, quantity: mine.quantity ?? null };
  });
  const known = new Set(fresh.items.map(rowKey));
  const stray = [...filled.values()].find(row => !known.has(rowKey(row)));
  expect(!stray, `录入表的第 ${stray?.row} 行（${stray?.label}）不在这份清单里：行可能被拆分或合并过，请重新导出模板。`);
  expect(items.some(item => item.operation !== 'keep'), '录入表没有填任何一行：三列都是空白的。');
  return { ...fresh, basis: sheet.basis, items };
}

/** 预览：只读。听写、手填或两者一起交给服务端裁决，念给师傅听，并把确认要用的内容存进预览文件。 */
async function preview(context, options, transcript) {
  const result = await call(context, 'GET', `/shopping-list/${options.list}/reference-template`);
  expect(result.ok === true && result.template?.format === core.REFERENCE_DRAFT_FORMAT && result.template.listId === options.list, '服务给的不是这份清单的录入表。');
  const fresh = result.template;
  let sheet = fresh;
  if (options.sheet) {
    const text = readFileSync(options.sheet, 'utf8');
    if (options.sheet.endsWith('.csv')) {
      const original = originalOf(options.sheet);
      expect(isDraftOf(original, options.list) && original.shoppingListVersion === fresh.shoppingListVersion, 'CSV 的 JSON 原件不是这份清单的录入表，请把导出时一起导出的那份放在旁边，或重新导出。');
      // 先配对，后看过期。整表逐行对照同名原件：最后一格的导出来源、行标识和快照都得是同一次导出的。只凭行分不出同一清单的
      // 两个版本（午餐表和午晚餐表的行可以一字不差），所以缺列、九列旧表、改一位、混进一行异版的都整表停下，还没有问过清单。
      let paired;
      try { paired = core.mergeReferenceCsv(original, text, sourceOf(original)); }
      catch (error) {
        if (error?.code === 'invalid-quantity') throw new Refused(`录入表填得不对：${error.message}`, 4);
        throw new Refused(`CSV 和它的 JSON 原件对不上，不是同一次导出：${error.message}。请保留填过的文件：给新表换个文件名，按当前清单重新导出一对文件，核对后再填。`, 4);
      }
      // 配得上的原件还得是清单现在这一版：导出后清单保存过、范围变过、行拆并过，都停下（见 mergeSheet）。
      sheet = mergeSheet(fresh, paired);
    } else sheet = mergeSheet(fresh, JSON.parse(text));
  }
  expect(!transcript || transcript.length <= 4000, '原话太长了，请分几次说。');
  const ask = async (template, picks = {}) => {
    const answered = await call(context, 'POST', `/shopping-list/${options.list}/reference/preview`,
      { body: { template, ...(transcript ? { transcript } : {}), ...(Object.keys(picks).length ? { picks } : {}) } });
    const judged = answered.preview;
    expect(answered.ok === true && judged?.format === core.REFERENCE_PREVIEW_FORMAT && judged.listId === options.list && /^[0-9a-f]{64}$/.test(answered.previewDigest ?? ''),
      '服务给的不是这份清单的预览。');
    return { judged, previewDigest: answered.previewDigest };
  };
  let { judged, previewDigest } = await ask(sheet);
  if (options.row !== undefined) {
    // A name that several rows share: the cook says which row was meant. It is a choice, not a typed answer, so the
    // service judges that row under the scope the words stated; a row that stands for more meals is still held.
    const named = options.row;
    if (!transcript) throw new Refused(`--row 要和 --transcript 一起用：它说的是口述里同名的那几行中选哪一行。\n${USAGE}`, 2);
    const asking = judged.changes.find(change => (change.reasons ?? []).includes('ambiguous-row')
      && (change.candidates ?? []).some(row => [String(row.row), row.ingredientRef].includes(named)));
    if (!asking) {
      // The words are still read back, so the cook sees which rows do wait to be chosen.
      console.log(readback(judged, fresh.items.length));
      throw new Refused(`第 ${named} 行不是等选择的同名行：它没被说到，或名字只对上一行。`, 2);
    }
    const chosen = asking.candidates.find(row => [String(row.row), row.ingredientRef].includes(named));
    ({ judged, previewDigest } = await ask(sheet, { [asking.label]: chosen.row }));
    expect(!judged.changes.some(change => change.label === asking.label && (change.reasons ?? []).includes('ambiguous-row')),
      '服务没有认下选的这一行，什么都没有做。把预览念给师傅听。');
  }
  let wholeRow = null;
  if (options['whole-row'] !== undefined) {
    const named = options['whole-row'];
    if (!transcript) throw new Refused(`--whole-row 要和 --transcript 一起用：它确认的是口述里听到的那个数要作用于整行。\n${USAGE}`, 2);
    const held = judged.changes.find(change => change.status === 'needs-input' && (change.reasons ?? []).includes('row-scope-wider')
      && [String(change.row), change.ingredientRef].includes(named));
    if (!held) {
      // The words are still read back, so the cook sees which rows do wait for their scope.
      console.log(readback(judged, fresh.items.length));
      throw new Refused(`第 ${named} 行不是被拦下来等确认范围的行：它没被说到，或只用于一餐，或已经就绪。`, 2);
    }
    // The cook's confirmation is that row typed with the amount that was heard, or with the suggestion the cook takes.
    // The service judges it again together with the words; nothing is split and nothing is written.
    const heard = held.quantity ?? held.suggestion;
    if (held.operation === 'set' && !heard) throw new Refused(`第 ${held.row} 行还没有可以采用的数值：先补单位，再确认整行。`, 2);
    const taken = { ...sheet, items: sheet.items.map(item => item.ingredientRef === held.ingredientRef
      ? { ...item, operation: held.operation, quantity: held.operation === 'set' ? heard : null } : item) };
    ({ judged, previewDigest } = await ask(taken));
    const saved = judged.changes.filter(change => change.status === 'ready' && change.ingredientRef === held.ingredientRef);
    expect(judged.ready && saved.length === 1 && saved[0].operation === held.operation && JSON.stringify(saved[0].quantity) === JSON.stringify(held.operation === 'set' ? heard : undefined),
      '服务没有把这个数判成作用于整行，什么都没有做。把预览念给师傅听，或在录入表里手填这一行。');
    wholeRow = { row: held.row, label: held.label, ingredientRef: held.ingredientRef, uses: held.uses ?? [] };
  }
  const draft = {
    format: CONFIRM_DRAFT, listId: judged.listId, shoppingListVersion: judged.shoppingListVersion,
    expectedBlobSha: judged.expectedBlobSha, basis: judged.basis,
    // 每次预览是一个内容，配一个新的请求编号；确认和它的重试都沿用这一个。
    requestId: `ref-${randomUUID()}`, previewDigest, preview: judged,
    // The cook's confirmation that a row merged across meals is taken whole: a record of the answer, never a stored field.
    ...(wholeRow ? { wholeRow } : {}),
  };
  const sources = wholeRow?.uses.length ? `：${wholeRow.uses.map(use => `${dateText(use.date)}${MEALS[use.mealType] ?? use.mealType} ${use.dish}（${use.covered ? '说到的' : '没说到'}）`).join('；')}` : '';
  const text = readback(judged, fresh.items.length) + (wholeRow ? `\n第 ${wholeRow.row} 行${wholeRow.label ? ` ${wholeRow.label}` : ''}已确认${judged.changes[0]?.operation === 'clear' ? '清除' : '采用'}整行${sources}。参考量不分摊。` : '');
  writeFileSync(options.out, `${JSON.stringify({ ...draft, readback: text, sheetUsed: options.sheet ?? null, transcriptUsed: !!transcript }, null, 2)}\n`, { mode: 0o600 });
  console.log(text);
  console.log(judged.ready ? `预览已存入 ${path.basename(options.out)}。确认前什么都没有写入。` : `预览已存入 ${path.basename(options.out)}。现在没有可确认的内容。`);
  if (!judged.ready) throw new Refused('', 3);
}

const judgedRows = draft => (draft.preview?.changes ?? []).filter(change => change.status === 'ready');
/** 确认要发送的行：预览里 ready 的行，每行只有清单行标识、快照、操作和数量。 */
export function confirmRows(draft) {
  expect(draft?.format === CONFIRM_DRAFT, '这不是本 Skill 生成的预览文件，请先预览。');
  expect(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(draft.requestId ?? ''), '预览文件里的请求编号不对。');
  const judged = draft.preview;
  expect(judged?.listId === draft.listId && /^[0-9a-f]{64}$/.test(draft.previewDigest ?? '') && typeof judged.ready === 'boolean' && Array.isArray(judged.changes),
    '预览文件不完整，请重新预览。');
  if (!judged.ready) {
    const open = judged.changes.filter(change => change.status !== 'ready');
    throw new Refused(`预览还有 ${open.length} 行没有补齐，不提交：\n${open.map(change => `  ${rowName(change)} —— ${(change.reasons ?? []).map(code => REASONS[code] ?? code).join('；')}`).join('\n')}\n补齐后重新预览。`, 3);
  }
  const changes = judgedRows(draft)
    .map(({ ingredientRef, snapshotRefs, operation, quantity }) => ({ ingredientRef, ...(snapshotRefs ? { snapshotRefs } : {}), operation, ...(quantity ? { quantity } : {}) }));
  expect(changes.length > 0, '预览里没有要保存的行。');
  return changes;
}

/** 唯一的写入：预览判定 ready 的行，带着预览的摘要、清单的锁和这次的请求编号。 */
async function confirm(context, options) {
  if (!options.yes) throw new Refused('确认会把参考量写进清单。师傅看过预览、说可以之后，再加 --yes 执行。', 2);
  let draft;
  try { draft = JSON.parse(readFileSync(options.preview, 'utf8')); } catch { throw new Refused(`读不了预览文件 ${options.preview}，请先预览。`, 2); }
  expect(draft.listId === options.list, `预览文件是清单 ${draft.listId} 的，不是 ${options.list}。`);
  const changes = confirmRows(draft);
  const body = {
    listId: draft.listId, shoppingListVersion: draft.shoppingListVersion, expectedBlobSha: draft.expectedBlobSha, basis: draft.basis,
    requestId: draft.requestId, previewDigest: draft.previewDigest, changes,
  };
  const answered = await call(context, 'POST', `/shopping-list/${options.list}/reference`, { body, headers: { 'If-Match': draft.expectedBlobSha, 'Idempotency-Key': draft.requestId }, writing: true });
  expect(answered.ok === true && typeof answered.blobSha === 'string' && typeof answered.replayed === 'boolean', '服务没有给出保存回执。');
  console.log(answered.replayed
    ? `这次请求之前已经保存过，没有重复写入。清单 ${options.list} 现在是 ${answered.blobSha.slice(0, 12)}。`
    : `已保存 ${changes.length} 行的本次参考量，提交 ${answered.commit.slice(0, 12)}，清单现在是 ${answered.blobSha.slice(0, 12)}。`);
  for (const change of judgedRows(draft)) console.log(`  ${rowName(change)}：${change.operation === 'clear' ? '清除' : `本次参考 ${amount(change.quantity)}`}`);
  console.log('原方、备料、预计采购和购买状态都没有动。');
}

/** 读回清单里已保存的参考量。只读。 */
async function show(context, options) {
  const sheet = (await call(context, 'GET', `/shopping-list/${options.list}/reference-template`)).template;
  expect(sheet?.listId === options.list, '服务给的不是这份清单的录入表。');
  const saved = await call(context, 'GET', `/source/shopping-list/${options.list}`);
  const list = saved.content;
  expect(list?.id === options.list && Array.isArray(list.items), '读不到这份已保存的清单。');
  const withReference = list.items.filter(item => item.reference);
  console.log(`清单 ${options.list} · ${scopeText(list.basis.selection)} · 已保存 ${saved.blobSha.slice(0, 12)}`);
  if (!withReference.length) console.log(`${list.items.length} 行都没有本次参考量。`);
  for (const item of withReference) {
    const row = sheet.items.find(entry => entry.ingredientRef === item.ingredientRef);
    console.log(`  ${row ? `第 ${row.row} 行 ` : ''}${row?.label ?? item.ingredientRef}${row?.dish ? ` · ${row.dish}` : ''}：${item.reference.quantity ? `本次参考 ${amount(item.reference.quantity)}` : '已清除'}（第 ${item.reference.revision} 次写入）`);
  }
  if (withReference.length) console.log(`其余 ${list.items.length - withReference.length} 行没有本次参考量。撤销：预览「清除…本次参考量」或把那一行填成 clear，再确认。`);
}

export async function main(argv, { env = process.env, log = console.log } = {}) {
  const options = parseArgs(argv);
  const token = env[TOKEN_ENV];
  if (!token) throw new Refused(`没有钥匙：把有权编辑这份清单的钥匙放进环境变量 ${TOKEN_ENV}。不要写在命令行或文件里。`, 2);
  const apiBase = options['api-base'] ?? env.CANTEENOS_API_BASE;
  if (!apiBase || !/^https?:\/\//.test(apiBase)) throw new Refused(`没有服务地址：用 --api-base 或环境变量 CANTEENOS_API_BASE。\n${USAGE}`, 2);
  if (!validListId(options.list)) throw new Refused(`清单编号只能是 小写字母、数字和连字符：${options.list}`, 2);
  const context = { apiBase: apiBase.endsWith('/') ? apiBase : `${apiBase}/`, token };
  const transcript = options['transcript-file'] !== undefined ? readFileSync(options['transcript-file'], 'utf8').trim()
    : options.transcript !== undefined ? options.transcript.trim() : undefined;
  if (options.command === 'template') await template(context, options);
  else if (options.command === 'preview') await preview(context, options, transcript);
  else if (options.command === 'confirm') await confirm(context, options);
  else await show(context, options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    const code = error instanceof Refused ? error.exitCode : 4;
    if (error.message) (code === 0 ? console.log : console.error)(error.message);
    process.exit(code);
  });
}
