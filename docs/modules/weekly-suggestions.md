---
feature_ids: [team-meals, knowledge-base]
topics: [menu-plan, weekly-suggestions, recipe-classification, materialization]
doc_kind: module-contract
created: 2026-12-14
---

# 一周建议：三菜一汤或四菜一汤，全周不重样（08）

依据 [ADR-0013](../adr/0013-kitchen-data-and-weekly-cooking.md) §5、§6 和整合树 `10-kitchen-integration` 的已审说明：`weekly-menu-eligibility.md`（`c760e06`）、`knowledge-base.md`「厨房改版的接入约定」（`394f8d0`）。本文件是 08 的增量合同，整合时再并入[当前工作合同](../current-contract.md)。

**English.** On the plan page the cook picks days, meals and three or four dishes plus a soup. A preview reads 05's dish catalog (each item's `eligibility` block) and fills places only with recipes whose exact version 05 judged valid and eligible: standalone, a vegetable place only for an explicitly animal-free vegetable dish, a meat place only on 05's explicit meat-slot verdict. A planned dish fixed at a version the catalog no longer lists is judged at that version, read from 05's exact-version endpoint. Locks are judged the same way; nothing is padded or moved to another version. The preview writes nothing. Adopting reads and checks every version and judgment again, fixes each version with the existing materialization call, checks once more and adds all rows to the unsaved draft in one change.

## 师傅怎么用

1. 在「排菜」打开计划，点次要操作行的「一周建议」。默认选中计划日期里的周一至周五、午餐、三菜一汤、荤菜至少 1、素菜至少 1，其余不限。可改日期、餐次、模板和两个最少数。
2. 点「生成建议」。每餐列出荤菜、素菜、不限、汤四类位置：已排的标「已排」，建议标「建议」，缺口写「缺素菜」「缺汤」「缺一道菜（荤素不限）」。排出的每一版都先由 Worker 只读核对能否排进菜单，核对完才可采用；被拒的那一版退出本周、按 Worker 的原话列出，同一道菜的其他版本不受影响。上方写建议几道、保留已排几道、缺几处和方案编号，再按类别写短缺；不能参与的菜谱按原因折叠列出。
3. 「锁定」留住这一版；「换一道」只重抽这一处；「换一版」重抽未锁定的全部；「用方案编号重排」按以前的编号重放。锁定的菜出了新版、同版判断变了或该餐没有空位时，这道菜先不排（任何版本都不会被重排进来），提示里可「解锁」或「改用新版 / 按新判断锁定」。
4. 「采用到草稿」只在下列都成立时一次加进草稿：草稿还是点采用时的那一版（份数等任何编辑都算改动）；用最新菜谱库把整周重算一遍，结果与预览一致（已排行的判断也在内）；每道菜都经 Worker 固定或核实，且只按预览核对过的那份快照固定，否则 Worker 在写入前拒绝；回填前新读到的团队目录里，这道菜的快照也对得上。任何一条不成立都不改草稿，提示变化并按最新情况重排。之后照常保存、发布。「取消」关闭预览，计划不变。

## 判定（四处共用：新推荐、已排行、锁定、换一道保留项）

| 位置 | 只接受 |
|---|---|
| 任何自动位置 | 菜谱库对**这一确切版本**的有效判断（`status=valid`，没有 `conflicts`），且 `standalone` 为真（酱料、馅料、半成品、技法片段不自动占位），版本可固定（有食材行） |
| 汤 | `course=soup` |
| 不限 | `course` 为 main 或 side |
| 素菜 | 另需 `composition=vegetable` 且 `containsAnimalIngredients` 明确为否 |
| 荤菜 | 另需 05 给出的 `meatSlotEligible` 为真，且 `composition=meat`、`containsAnimalIngredients` 为是 |

- 判断缺失、过期、不完整、人工荤素与依据矛盾（05 的 `conflicts`，05 规定暂停自动推荐）、明确未知或属于另一版本，都不占任何自动位置，按原因列出。只调味的虾皮既不抵荤也不抵素，但能独立成菜的主菜或配菜仍可进不限位。
- 已排行按它自己固定的版本核对：目录列的正是这一版时用目录里的判断，否则按版本向 05 读这一版的判断（见下节）。没有可用判断的照常保留、参与去重，但不计入菜位，提示「保留但不计入」。从不删改已有行。
- 计入菜位的已排行与新排的菜一样经 Worker 只读核验：结果须为 fixed，菜谱未归档，且团队菜单里这道菜的 `snapshotHash` 就是核验给出的那份。核验被拒（例如首次依赖已核实不了）、已归档或快照对不上时，这一行保留但不计入，菜位按缺口或建议重排，并列出原因。采用前和回填前各再核验一次（不沿用预览时的结果）。
- 已归档的菜谱只能重放已固定的历史，不能据此纳入新排菜（`knowledge-base.md` 394f8d0「同版再次固定」）：Worker 的固定与只读核验回答都带当前的 `archived`；已归档的不进新推荐、不计入菜位，采用时固定回答显示已归档就不回填。
- 同一餐里同一道菜排了两行（版本可以不同、份数可以不同）时逐行保留；整周比对按草稿行逐条对应，不按菜品取第一条。
- 判断指纹由 05 的依据指纹与判断值共同组成：同一版本被人改了标签，即使内容没变，也算判断变了（锁定扣住、采用前拦下）。
- 锁定带版本和判断指纹。菜谱库出现新版、同版判断改了或该餐没有空位时报冲突，并把这道菜扣在本周之外，直到师傅解锁或明确改用新版；锁定的菜已在计划里或已不可用，也列出原因。换一道保留的项不是锁定，对不上时直接丢弃，这道菜按现在的判断重新参与。
- 先确定要用的版本，再查它的判断；不因新版缺判断就退回旧版。

## 数据来源（05 `849f083`，`services/knowledge-base/docs/KITCHEN-CATALOG.md` §5）

- 当前版本：`GET /knowledge/kitchen/catalog`，每页 100，跟随 `nextCursor` 到底；游标重复或超过 200 页即报错，不按半份资料生成。每项读 `version`、`ingredientCount`（为 0 不能固定）、顶层 `course`/`composition`（人工值优先）和 `eligibility` 块：`status`（valid、stale、missing）、`basisFingerprint`、`standalone`、`containsAnimalIngredients`、`meatSlotEligible`、`conflicts`。
- 确切版本：已排行固定的版本不是目录当前版本时（菜谱已改过或已不在目录里），读 `GET /knowledge/recipes/:id/revisions/:version/eligibility`，同样的字段摊平在顶层。404（05 没有这一版）按「从未判断」处理；其他失败停止读取，与目录一致。生成预览和采用前复查都按当前草稿读；预览后草稿新加的这类行，在核对阶段先读完再允许采用（提示「正在读取已排菜那一版的判断」）。
- 只认 `status=valid`：stale、missing 按原样列出；块缺失或字段不全为「判断不完整」（05 旧接口 `977f0c4` 没有这个块，此时什么都不排）；`conflicts` 非空为「人工荤素与用料依据矛盾，暂停自动排」。不从菜名或食材名猜。
- 两处都限师傅和管理员；采购账号读不到，一周建议会显示无权读取。

## 采用与写入边界

- 预览不写入：生成、换一版、换一道、锁定、按编号重排、取消只发读请求，包括逐版的只读核验 `GET /knowledge-materializations/recipes/:id/versions/:version`（与固定共用同一套准备、比对和写前复查，返回 `state`=fixed、repair 或 new 以及 `dishRef`、`snapshotHash`，从不写入）。核验的范围是排出的每一版和计入菜位的已排行。收藏候选不出现，也不转存。
- 采用前重读目录和已排旧版的判断，整周重算：与预览有任何差别（某道菜不见了、有新版本、判断变了、位置或缺口变了，已排行在内），或草稿修订变了，就不固定、不回填，提示变化并按最新情况重排。整周比对已覆盖 05 建议的 `?fingerprint=` 预检，并能发现依据未变、标签被改的情况。
- 逐个经 Worker：固定请求为 `{recipeVersion, expectedSnapshotHash}`，后者是预览核验给出的快照。Worker 在写入前算出要固定的快照：与 `expectedSnapshotHash` 不同（预览后标准食材或技法改了、别人已用别的依赖抢先固定）就以 `snapshot_changed`（409，三语说明）拒绝，零写入；页面不回填，这一版重新核对后再采用，草稿不动。已固定过的版本按首次依赖核实后以 `unchanged` 重放；新版本此时固定。页面仍复核返回的 `dishRef` 与 `snapshotHash`。与「加一道菜」共用一条固定通道，互相等待；「加一道菜」不带预期快照。一道被拒时草稿不动，只把这一版记为不能固定，「换掉这些菜」只重抽这几处。
- 周采用的固定请求有自己的重试身份（这项操作、这一版、这份快照）：「加一道菜」留下的未确认请求不会替它发出，它也不会替「加一道菜」发出；同一请求结果未知时仍按原键原样重发。
- 采用前、回填前都重新只读核验计入菜位的已排行：不成立的保留原行、释放菜位、提示变化，师傅看过后再点采用；核验结果没到就不采用。
- 回填前的目录核对只认这一次成功读到的最新团队目录；读不到（如 502）就不回填，提示「团队菜单目录没读到」，再点采用会重新核对，已固定的只做核实。
- 结果未知时保留原请求和幂等键，再点用原请求核对；Worker 的拒绝就是结论，计划页不再用「目录里已有这道菜」把拒绝改判为成功（加一道菜同样）。
- 全部通过后再核对一次整周和草稿修订，只在点采用时的那个草稿修订上一次追加所有行（荤、素、不限在前，汤在后）。页面在采用中被重新绘制时不落改动，提示「上次采用没有完成」，再点继续，已固定的只做核实不再写。
- 实做记录（09）从已保存的计划读，不从预览计次。

## 版本选择与同版再次固定

- 「加一道菜」固定已存菜谱时，Worker 若回答这一版已归档（完整历史照常重放），就不加进计划，提示菜谱已归档、计划不变。
- 候选首次保存前已有新版（`CANDIDATE_SUPERSEDED`、`CANDIDATE_DIGEST_MISMATCH`）时，收件箱和菜谱库重新读取，新版本原地选中并说明原因，师傅看过后再加；拒绝回答带 `currentCandidateId` 时用它，Mac 采购的回答不带细节，就按同一来源（条目或抖音链接）找新版本。
- 「加一道菜」从待整理转存：列表摘要的候选 `digest`（05 `ae789c0` 起提供，采购账号经 Worker 白名单同样拿到）随转存请求一起发出；候选首次保存前已有新版时 05 以 `409 CANDIDATE_SUPERSEDED` 拒绝，不转存、不固定、不加行。回执带 `effectiveRecipeVersion`（05 同事务整理出的可用版）时，选择键和固定请求都用它；旧回执没有这个字段时用来源版 `recipeVersion`；字段不是有效版本时不固定、不追最新。转存或固定丢响应后都用原请求和键重试，菜谱之后再被编辑也仍固定同一版。
- Worker 候选入口省略版本时取 `effectiveRecipeVersion`，显式指定的版本保持原选，缺字段用来源版，非法值在读取或写入前拒绝。
- Worker 先核形状再取字段：用料、步骤、素材和媒体须为对象列表，图片地址须为文字，否则按「资料不完整」（422 `invalid_source`）拒绝，只读核验与两条固定入口一致，不出现 500，也不让一道菜的坏资料拖住其他菜的核对。
- 两条固定入口共用同版规则：这一版已固定过时，按菜品文件记录的首次依赖还原（标准食材按 ID 和修订号回读历史修订，技法按引用中的哈希从同一提交的技法表还原），生成结果与已固定内容逐字节一致才返回原 `dishRef`、原 `snapshotHash`、`unchanged:true`，零写入；核实不了（历史修订读不到或不是对象、已固定菜品不是有效对象、技法引用对不上等）就以 `fixed_snapshot_unverifiable`（409，三语说明）拒绝，不用最新依赖补齐。知识库回答不是对象时一律按资料不完整处理（422），不出现 500。可按原版还原的缺件仍经原有写前复查（归档、用量出处、未知项、师傅规则）。只有菜谱新修订才取改名后的食材。

## 实现位置

- 算法：`packages/core/src/weekly-suggestions.ts`（纯函数）。
- 目录读取与判断映射：`packages/web/src/pages/admin/weekly-catalog.ts`；预览面板：`plan-weekly.ts`、`plan-weekly.css`，计划页首次打开时才加载。
- 接入：`plan.ts`（入口、host 回调、有效版选择）、`plan-form.ts`（`addRows`）、`api/knowledge.ts`（只放开 `/kitchen/catalog` 一条路径）。
- 固定入口与只读核验：`packages/worker/src/endpoints/knowledge-materializations.ts`；`write.ts` 的 `commitImmutableFiles` 增加 `dryRun`（同一套比对与写前复查，不写入）；路由与权限见 `index.ts`、`auth.ts`（与固定入口同权，含本机团队扩展）。

## 验证

- `packages/core/test/weekly-suggestions.test.mjs`：08 内部判断模型的合成样本（`fixtures/weekly-synthetic.json`，仅测分配逻辑，不代替 05 输出）。五顿 20 和 25 道、5 道不同汤；半成品皮、凉拌黄瓜、汤底不明、含虾皮、自相矛盾；调味虾皮与牛肉主料分别走新推荐、已排行、锁定；缺失、过期、不完整、未知、别版判断；已排旧版不计位；锁定遇新版；预览后判断变化；跨年周；编号重放。
- `packages/web/test/plan-weekly.test.mjs`：生产计划页加可控传输，目录分页全读、逐版只读核验、预览零写入、换一版与锁定、编号重放、取消、采用后保存并重开、核验被拒的版本不出现、采用时明确 409 只换那一道、预览后依赖变化（快照不同）不回填、已固定版本采用时也经 Worker 核实、落地但丢响应同键确认、已排行改判、固定挂起时改份数不追加、锁定遇新版扣住到改用新版、旧版被拒不挡新版、跨年周、锁定项被草稿重复、预览后判断或版本变化拦下采用、05 现有形状零建议、与「加一道菜」互斥、采用中重绘后继续。
- `packages/web/test/plan-weekly-catalog.test.mjs`（05 `849f083`）：①05 真实模型产出 `eligibility-samples.json`，按确切版本和目录条目两种形状读入：乙·牛腱主料占荤位、凉拌黄瓜占素位、汤底不明的清汤萝卜仍是汤，甲·调味虾皮与虾皮拌菠菜只进不限位，麻糍皮不能单独成菜；去掉乙后荤位是缺口，甲不补位；黄瓜三个派生版（预处理加虾皮、步骤加肉末、新增肉行）重判前过期不排、重判后含动物不进素位，排在原版 v2 的已排行按 v2 判断仍占素位，锁在 v2 的遇派生版扣住。②05 的知识库代码与 36 菜库：跟随 05 游标读完四页，每个目录条目的判断块与同版确切读取逐字段一致；只给菜类时 30 道「不确定能否单独成菜」、5 道主食甜点其他、1 道菜类未知，零建议；判过 v1 再改出 v2 后，排在 v1 的已排行经 05 的确切版本读取按 v1 计入素位，05 没有的版本按从未判断处理。
- `packages/web/test/plan-joint-stack.test.mjs`：生产计划页 → 真实 Worker（dist）→ 05 知识库。另有：「加一道菜」的请求在到达 Worker 前丢失后转去周采用，周请求带本次预览的快照、用自己的键，标准食材改名后零写入；打开旧选项后别处固定并归档这道菜，再点添加时 Worker 重放并回答已归档，计划不加；候选换版被拒后新版本原地选中（师傅、采购各一遍）。一周建议：按 05 工程测试的写法给四道菜下判断（牛肉行绑定标准食材），预览经 Worker 逐版只读核验；预览后把标准食材改名，采用时牛肉被 `snapshot_changed` 拒绝、零写入，其余三道按核验过的快照固定；重新核对后采用，牛肉按改名后的修订固定，保存四行；去掉 Worker 前置比对或页面不带预期快照的变异都会使它失败。加一道菜：师傅和 Mac 获准转存的采购各一遍。05 的收藏流程造来源和候选、05 的批次给候选行用途：转存回执 v1/v2，第一次转存的回答丢失，菜谱被改到 v3，原请求同键重试仍固定 v2，计划保存的是 v2 的 `dishRef`，固定菜品逐行保留切法；收件箱省略版本的候选入口取有效版 v2 并原样返回 `unchanged`。首次保存前候选已有新版：05 返回 409，只发出一次转存，不固定、不加行。改用来源版或不带 `digest` 的变异都会使它失败。
- `packages/web/test/team-meals-pages-plan-add-knowledge.test.mjs`：转存 v1、整理 v2，固定请求为 v2，丢响应后同键重试仍 v2；非法有效版不固定；摘要随转存发出，转存丢响应同键重放仍固定 v2，候选已变 409 不加行；结果未知后的拒绝不因目录里已有这道菜而改判。
- `packages/worker/test/recipe-adoption.test.mjs`：归档后完整历史的只读核验与固定重放都回答 `archived: true`；带预期快照的固定在食材改名、技法改名、别人已抢先固定时都被拒、零写入，成功后丢响应同请求重放 `unchanged`，格式不对 400；媒体、素材、用料、步骤中有 `null` 或图片地址不是文字时，只读核验与两条入口都是 422；生姜改名后两条入口重试原版均 `unchanged`、原哈希、零写入；新修订才取新食材；历史修订读不到或不是对象、已固定菜品为 `null` 时 409；知识库回答不是对象时 422；只读核验对新版本、已固定、改名后、未分类未知项、归档、缺件补写给出与固定一致的结论且零写入，采购无权；候选入口的有效版、显式版本、旧回执和非法值。
- 隔离副本的浏览器实测记录不进仓库，见本机项目索引。

## 停点与待定

- 等 05：荤位推导须把动物证据绑定到这一版的实际行身份和内容（Sol 对 08 二轮复验第 2 条：只交换两行 ID 的新版沿用旧判断，调味虾皮被判可抵荤位）。08 的 `plan-weekly-catalog.test.mjs` 已用 05 知识库写成联测，暂标 todo；合入 05 的修复提交后去掉标记。
- 等 05：同一合成样本的 05 实产输出要能在真实知识库里原样重放（菜谱原文含行 ID，以及作业实际发出的批次），08 才能把 05 实产判断、Worker 只读核验和实际菜位或缺口贯通，并记录版本和指纹。

- 接线对的是 05 的 `849f083`（含 `ae789c0`、`06a2ce2`），Sol 尚未复核 05；05 的字段或回执若再改，08 按新的确切提交重合并并重跑两份联测。
- 隔离副本的 6 道真实菜还没有 05 的判断（05 的本机作业要把菜谱原文发给模型，08 的隔离实测不替 Terry 做这件事），所以真实副本只给出缺口；成对样例的结论来自 05 的真实模型产出。
- 05 新增的 `409 CANDIDATE_SUPERSEDED`、`CANDIDATE_DIGEST_MISMATCH` 在共享的 `admin/kit.ts` 错误表里还没有三语文案：计划页现在显示 05 的中文原话，加本页三语的「没有加入，计划不变」。按索引由主写人在审过的提交上补，08 不改共享表。
- 目录读取限师傅和管理员；采购账号打开一周建议会看到无权读取的提示。
- 主食、甜点不进模板；以后若要配主食，另加位置类型。
