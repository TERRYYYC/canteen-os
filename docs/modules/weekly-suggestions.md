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
2. 点「生成建议」。每餐列出荤菜、素菜、不限、汤四类位置：已排的标「已排」，建议标「建议」，缺口写「缺素菜」「缺汤」「缺一道菜（荤素不限）」。排出的每一版都先由 Worker 只读核对能否排进菜单，核对完才可采用；被拒的那一版退出本周、按 Worker 的原话列出，同一道菜的其他版本不受影响。上方写建议几道、保留已排几道、缺几处和方案编号，再按类别写短缺；不能参与的菜谱按原因折叠列出。
3. 「锁定」留住这一版；「换一道」只重抽这一处；「换一版」重抽未锁定的全部；「用方案编号重排」按以前的编号重放。锁定的菜出了新版、同版判断变了或该餐没有空位时，这道菜先不排（任何版本都不会被重排进来），提示里可「解锁」或「改用新版 / 按新判断锁定」。
4. 「采用到草稿」只在下列都成立时一次加进草稿：草稿还是点采用时的那一版（份数等任何编辑都算改动）；用最新菜谱库把整周重算一遍，结果与预览一致（已排行的判断也在内）；每道菜都经 Worker 固定或核实，`dishRef` 与 `snapshotHash` 和预览核对的一致；团队目录里这道菜的快照也对得上。任何一条不成立都不改草稿，提示变化并按最新情况重排。之后照常保存、发布。「取消」关闭预览，计划不变。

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
- 锁定带版本和判断指纹。菜谱库出现新版、同版判断改了或该餐没有空位时报冲突，并把这道菜扣在本周之外，直到师傅解锁或明确改用新版；锁定的菜已在计划里或已不可用，也列出原因。换一道保留的项不是锁定，对不上时直接丢弃，这道菜按现在的判断重新参与。
- 先确定要用的版本，再查它的判断；不因新版缺判断就退回旧版。

## 数据来源与暂定字段

读 `GET /knowledge/kitchen/catalog`（05 接口提交 `977f0c4`，限师傅和管理员），每页 100，跟随 `nextCursor` 到底；游标重复或超过 200 页即报错，不按半份资料生成。每项的 `version`、`classification.fingerprint`、`classification.course/composition` 的 `value` 与 `status`（classified、unknown、missing、stale）及 `ingredientCount` 按 05 的真实字段读取。

资格说明的三个字段 `standalone`、`containsAnimalIngredients`、`meatSlotEligible` 暂按同名字段读条目顶层（`true`/`false`/`null`）。05 现有输出没有这三个字段，所以目前一律判为「判断不完整」，不会自动排任何菜。05 交接提交给出确切路径后只改 `weekly-catalog.ts` 的 `candidateOf()`，并用 05 的真实合成输出重跑联合测试。

## 采用与写入边界

- 预览不写入：生成、换一版、换一道、锁定、按编号重排、取消只发读请求，包括逐版的只读核验 `GET /knowledge-materializations/recipes/:id/versions/:version`（与固定共用同一套准备、比对和写前复查，返回 `state`=fixed、repair 或 new 以及 `dishRef`、`snapshotHash`，从不写入）。收藏候选不出现，也不转存。
- 采用前重读目录并整周重算：与预览有任何差别（某道菜不见了、有新版本、判断变了、位置或缺口变了，已排行在内），或草稿修订变了，就不固定、不回填，提示变化并按最新情况重排。
- 逐个经 Worker：已固定过的版本也走固定入口，由 Worker 按首次依赖核实后以 `unchanged` 重放；新版本此时固定。返回的 `dishRef` 或 `snapshotHash` 与预览核对的不同（例如预览后标准食材改了名），就不回填，这一版重新核对后再采用。与「加一道菜」共用一条固定通道，互相等待。一道被拒时草稿不动，只把这一版记为不能固定，「换掉这些菜」只重抽这几处。
- 结果未知时保留原请求和幂等键，再点用原请求核对；Worker 的拒绝就是结论，计划页不再用「目录里已有这道菜」把拒绝改判为成功（加一道菜同样）。
- 全部通过后再核对一次整周和草稿修订，只在点采用时的那个草稿修订上一次追加所有行（荤、素、不限在前，汤在后）。页面在采用中被重新绘制时不落改动，提示「上次采用没有完成」，再点继续，已固定的只做核实不再写。
- 实做记录（09）从已保存的计划读，不从预览计次。

## 版本选择与同版再次固定

- 「加一道菜」从待整理转存：列表摘要带候选 `digest` 时随转存请求一起发出，候选已换版由知识库拒绝、不转存（05/04 补齐摘要和接收后生效）。回执带 `effectiveRecipeVersion`（05 同事务整理出的可用版）时，选择键和固定请求都用它；旧回执没有这个字段时用来源版 `recipeVersion`；字段不是有效版本时不固定、不追最新。转存或固定丢响应后都用原请求和键重试，菜谱之后再被编辑也仍固定同一版。
- Worker 候选入口省略版本时取 `effectiveRecipeVersion`，显式指定的版本保持原选，缺字段用来源版，非法值在读取或写入前拒绝。
- 两条固定入口共用同版规则：这一版已固定过时，按菜品文件记录的首次依赖还原（标准食材按 ID 和修订号回读历史修订，技法按引用中的哈希从同一提交的技法表还原），生成结果与已固定内容逐字节一致才返回原 `dishRef`、原 `snapshotHash`、`unchanged:true`，零写入；核实不了（历史修订读不到或不是对象、已固定菜品不是有效对象、技法引用对不上等）就以 `fixed_snapshot_unverifiable`（409，三语说明）拒绝，不用最新依赖补齐。知识库回答不是对象时一律按资料不完整处理（422），不出现 500。可按原版还原的缺件仍经原有写前复查（归档、用量出处、未知项、师傅规则）。只有菜谱新修订才取改名后的食材。

## 实现位置

- 算法：`packages/core/src/weekly-suggestions.ts`（纯函数）。
- 目录读取与判断映射：`packages/web/src/pages/admin/weekly-catalog.ts`；预览面板：`plan-weekly.ts`、`plan-weekly.css`，计划页首次打开时才加载。
- 接入：`plan.ts`（入口、host 回调、有效版选择）、`plan-form.ts`（`addRows`）、`api/knowledge.ts`（只放开 `/kitchen/catalog` 一条路径）。
- 固定入口与只读核验：`packages/worker/src/endpoints/knowledge-materializations.ts`；`write.ts` 的 `commitImmutableFiles` 增加 `dryRun`（同一套比对与写前复查，不写入）；路由与权限见 `index.ts`、`auth.ts`（与固定入口同权，含本机团队扩展）。

## 验证

- `packages/core/test/weekly-suggestions.test.mjs`：08 内部判断模型的合成样本（`fixtures/weekly-synthetic.json`，仅测分配逻辑，不代替 05 输出）。五顿 20 和 25 道、5 道不同汤；半成品皮、凉拌黄瓜、汤底不明、含虾皮、自相矛盾；调味虾皮与牛肉主料分别走新推荐、已排行、锁定；缺失、过期、不完整、未知、别版判断；已排旧版不计位；锁定遇新版；预览后判断变化；跨年周；编号重放。
- `packages/web/test/plan-weekly.test.mjs`：生产计划页加可控传输，目录分页全读、逐版只读核验、预览零写入、换一版与锁定、编号重放、取消、采用后保存并重开、核验被拒的版本不出现、采用时明确 409 只换那一道、预览后依赖变化（快照不同）不回填、已固定版本采用时也经 Worker 核实、落地但丢响应同键确认、已排行改判、固定挂起时改份数不追加、锁定遇新版扣住到改用新版、旧版被拒不挡新版、跨年周、锁定项被草稿重复、预览后判断或版本变化拦下采用、05 现有形状零建议、与「加一道菜」互斥、采用中重绘后继续。
- `packages/web/test/plan-weekly-catalog.test.mjs`：05 的知识库代码与 36 菜合成夹具，经 05 的批次写入菜类，08 跟随 05 的真实游标读完四页，分配结果为零建议、25 处缺口、全部「判断不完整」。
- `packages/web/test/team-meals-pages-plan-add-knowledge.test.mjs`：转存 v1、整理 v2，固定请求为 v2，丢响应后同键重试仍 v2；非法有效版不固定；摘要随转存发出，转存丢响应同键重放仍固定 v2，候选已变 409 不加行；结果未知后的拒绝不因目录里已有这道菜而改判。
- `packages/worker/test/recipe-adoption.test.mjs`：生姜改名后两条入口重试原版均 `unchanged`、原哈希、零写入；新修订才取新食材；历史修订读不到或不是对象、已固定菜品为 `null` 时 409；知识库回答不是对象时 422；只读核验对新版本、已固定、改名后、未分类未知项、归档、缺件补写给出与固定一致的结论且零写入，采购无权；候选入口的有效版、显式版本、旧回执和非法值。
- 隔离副本的浏览器实测记录不进仓库，见本机项目索引。

## 停点与待定

- 等 05：资格三字段的确切路径和真实合成输出（含半成品皮、凉拌黄瓜、调味虾皮与牛肉主料、只改制法加虾皮、只改步骤加肉末的成对样例），以及回执和候选详情里的 `effectiveRecipeVersion`。届时按 05 的确切提交接线并重跑联合测试。
- 目录读取限师傅和管理员；采购账号打开一周建议会看到无权读取的提示。
- 主食、甜点不进模板；以后若要配主食，另加位置类型。
