---
feature_ids: [team-meals, knowledge-base]
topics: [menu-plan, weekly-suggestions, recipe-classification, materialization]
doc_kind: module-contract
created: 2026-12-14
---

# 一周建议：三菜一汤或四菜一汤，全周不重样（08）

依据 [ADR-0013](../adr/0013-kitchen-data-and-weekly-cooking.md) §5、§6 和整合树 `10-kitchen-integration` 的已审说明：`weekly-menu-eligibility.md`（`c760e06`）、`knowledge-base.md`「厨房改版的接入约定」（`394f8d0`）。本文件是 08 的增量合同，整合时再并入[当前工作合同](../current-contract.md)。

**English.** On the plan page the cook picks days, meals and three or four dishes plus a soup. A preview reads 05's dish catalog and fills places only with recipes whose exact version 05 judged eligible: standalone, a vegetable place only for an explicitly animal-free vegetable dish, a meat place only on 05's explicit meat-slot verdict. Rows already planned and locks are judged the same way; nothing is padded or moved to another version. The preview writes nothing. Adopting checks every version and judgment again, fixes each version with the existing materialization call, checks once more and adds all rows to the unsaved draft in one change.

## 师傅怎么用

1. 在「排菜」打开计划，点次要操作行的「一周建议」。默认选中计划日期里的周一至周五、午餐、三菜一汤、荤菜至少 1、素菜至少 1，其余不限。可改日期、餐次、模板和两个最少数。
2. 点「生成建议」。每餐列出荤菜、素菜、不限、汤四类位置：已排的标「已排」，建议标「建议」，缺口写「缺素菜」「缺汤」「缺一道菜（荤素不限）」。上方写建议几道、保留已排几道、缺几处和方案编号，再按类别写短缺；不能参与的菜谱按原因折叠列出。
3. 「锁定」留住这一版；「换一道」只重抽这一处；「换一版」重抽未锁定的全部；「用方案编号重排」按以前的编号重放。
4. 「采用到草稿」先重读菜谱库核对每道菜的版本和判断，再固定还没排进菜单的版本，固定后再核对一次，全部无误才一次加进草稿。之后照常保存、发布。「取消」关闭预览，计划不变。

## 判定（四处共用：新推荐、已排行、锁定、换一道保留项）

| 位置 | 只接受 |
|---|---|
| 任何自动位置 | 菜谱库对**这一确切版本**的有效判断，且 `standalone` 为真（酱料、馅料、半成品、技法片段不自动占位），版本可固定（有食材行） |
| 汤 | `course=soup` |
| 不限 | `course` 为 main 或 side |
| 素菜 | 另需 `composition=vegetable` 且 `containsAnimalIngredients` 明确为否 |
| 荤菜 | 另需 05 给出的 `meatSlotEligible` 为真，且 `composition=meat`、`containsAnimalIngredients` 为是 |

- 判断缺失、过期、不完整、明确未知或属于另一版本，都不占任何自动位置，按原因列出。只调味的虾皮既不抵荤也不抵素，但能独立成菜的主菜或配菜仍可进不限位。
- 已排行按它自己固定的版本核对：没有该版判断的照常保留、参与去重，但不计入菜位，提示「保留但不计入」。从不删改已有行。
- 锁定带版本。菜谱库出现新版时报冲突，不静默换版；锁定的菜已在计划里、已不可用或该餐没有空位，都列出原因。
- 先确定要用的版本，再查它的判断；不因新版缺判断就退回旧版。

## 数据来源与暂定字段

读 `GET /knowledge/kitchen/catalog`（05 接口提交 `977f0c4`，限师傅和管理员），每页 100，跟随 `nextCursor` 到底；游标重复或超过 200 页即报错，不按半份资料生成。每项的 `version`、`classification.fingerprint`、`classification.course/composition` 的 `value` 与 `status`（classified、unknown、missing、stale）及 `ingredientCount` 按 05 的真实字段读取。

资格说明的三个字段 `standalone`、`containsAnimalIngredients`、`meatSlotEligible` 暂按同名字段读条目顶层（`true`/`false`/`null`）。05 现有输出没有这三个字段，所以目前一律判为「判断不完整」，不会自动排任何菜。05 交接提交给出确切路径后只改 `weekly-catalog.ts` 的 `candidateOf()`，并用 05 的真实合成输出重跑联合测试。

## 采用与写入边界

- 预览只读：生成、换一版、换一道、锁定、按编号重排、取消都不发写请求。收藏候选不出现，也不转存。
- 采用前重读目录：任何一道菜不见了、有了新版本、判断变了或不再适合原位置，或日期不在计划范围内，就不固定、不回填，提示变化并按最新判断重排，请师傅再看。
- 逐个固定：目录里已有该版本的直接用；否则走计划页同一条固定调用（幂等键、结果未知时用原请求核实、冲突时回读仓库），与「加一道菜」共用一条固定通道，互相等待。一道被拒时其余照常固定，草稿不动，「换掉这些菜」只重抽这几处。
- 固定后再核对一次版本、判断和草稿，再用一次草稿修改追加所有行（荤、素、不限在前，汤在后）。页面在采用中被重新绘制时不落改动，提示「上次采用没有完成」，再点继续，已固定的不再写。
- 实做记录（09）从已保存的计划读，不从预览计次。

## 版本选择与同版再次固定

- 「加一道菜」从待整理转存：回执带 `effectiveRecipeVersion`（05 同事务整理出的可用版）时，选择键和固定请求都用它；旧回执没有这个字段时用来源版 `recipeVersion`；字段不是有效版本时不固定、不追最新。丢响应后重试沿用原请求，菜谱之后再被编辑也仍固定同一版。
- Worker 候选入口省略版本时取 `effectiveRecipeVersion`，显式指定的版本保持原选，缺字段用来源版，非法值在读取或写入前拒绝。
- 两条固定入口共用同版规则：这一版已固定过时，按菜品文件记录的首次依赖还原（标准食材按 ID 和修订号回读历史修订，技法按引用中的哈希从同一提交的技法表还原），生成结果与已固定内容逐字节一致才返回原 `dishRef`、原 `snapshotHash`、`unchanged:true`，零写入；核实不了就 409 拒绝，不用最新依赖补齐。可按原版还原的缺件仍经原有写前复查（归档、用量出处、未知项、师傅规则）。只有菜谱新修订才取改名后的食材。

## 实现位置

- 算法：`packages/core/src/weekly-suggestions.ts`（纯函数）。
- 目录读取与判断映射：`packages/web/src/pages/admin/weekly-catalog.ts`；预览面板：`plan-weekly.ts`、`plan-weekly.css`，计划页首次打开时才加载。
- 接入：`plan.ts`（入口、host 回调、有效版选择）、`plan-form.ts`（`addRows`）、`api/knowledge.ts`（只放开 `/kitchen/catalog` 一条路径）。
- 固定入口：`packages/worker/src/endpoints/knowledge-materializations.ts`。

## 验证

- `packages/core/test/weekly-suggestions.test.mjs`：08 内部判断模型的合成样本（`fixtures/weekly-synthetic.json`，仅测分配逻辑，不代替 05 输出）。五顿 20 和 25 道、5 道不同汤；半成品皮、凉拌黄瓜、汤底不明、含虾皮、自相矛盾；调味虾皮与牛肉主料分别走新推荐、已排行、锁定；缺失、过期、不完整、未知、别版判断；已排旧版不计位；锁定遇新版；预览后判断变化；跨年周；编号重放。
- `packages/web/test/plan-weekly.test.mjs`：生产计划页加可控传输，目录分页全读、预览零写入、换一版与锁定、编号重放、取消、采用后保存并重开、固定被拒只换那一道、跨年周、锁定项被草稿重复、预览后判断或版本变化拦下采用、05 现有形状零建议、与「加一道菜」互斥、采用中重绘后继续。
- `packages/web/test/plan-weekly-catalog.test.mjs`：05 的知识库代码与 36 菜合成夹具，经 05 的批次写入菜类，08 跟随 05 的真实游标读完四页，分配结果为零建议、25 处缺口、全部「判断不完整」。
- `packages/web/test/team-meals-pages-plan-add-knowledge.test.mjs`：转存 v1、整理 v2，固定请求为 v2，丢响应后同键重试仍 v2；非法有效版不固定。
- `packages/worker/test/recipe-adoption.test.mjs`：生姜改名后两条入口重试原版均 `unchanged`、原哈希、零写入；新修订才取新食材；历史修订读不到时 409；候选入口的有效版、显式版本、旧回执和非法值。
- 隔离副本的浏览器实测记录不进仓库，见本机项目索引。

## 停点与待定

- 等 05：资格三字段的确切路径和真实合成输出（含半成品皮、凉拌黄瓜、调味虾皮与牛肉主料、只改制法加虾皮、只改步骤加肉末的成对样例），以及回执和候选详情里的 `effectiveRecipeVersion`。届时按 05 的确切提交接线并重跑联合测试。
- 目录读取限师傅和管理员；采购账号打开一周建议会看到无权读取的提示。
- 主食、甜点不进模板；以后若要配主食，另加位置类型。
