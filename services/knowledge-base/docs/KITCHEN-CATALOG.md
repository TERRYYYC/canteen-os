---
feature_ids: [knowledge-base, team-meals]
topics: [standard-ingredient, ingredient-role, dish-class, source-locator, ai-job]
doc_kind: api-contract
created: 2026-12-14
---

# 厨房目录：食材用途、标准食材与菜类（ADR-0013 §2.2–2.4）

05 负责三件事的写入：每行食材的用途（`role`）、把行绑定到共用的标准食材（`ingredientId`）、每道菜的菜类（`course` + `composition`）。06 只写附译，08 只读菜类。AI 不写用量、每份净料、净料率、价格或包装；契约里没有这些字段，带了就 400。

机器可读契约见 [`contracts/kitchen-catalog.schema.json`](../contracts/kitchen-catalog.schema.json)，共享定位的纯函数见 [`apps/api/kitchen-locator.mjs`](../apps/api/kitchen-locator.mjs)，迁移见 [`db/007_kitchen_catalog.sql`](../db/007_kitchen_catalog.sql)。

## 1. 共享定位（05 和 06 共用）

| 部分 | 取值 |
|---|---|
| subject | `{kind:'recipe',recipeId,version}`、`{kind:'candidate',candidateId,digest}`、`{kind:'ingredient',ingredientId,version}` |
| target | `{kind:'dish'}`、`{kind:'ingredient',rowId}`、`{kind:'step',stepId}`、`{kind:'record'}`（标准食材本身） |
| field | 05：`role`、`ingredient`、`course`、`composition`；06：`title`、`description`、`name`、`preparation`、`original`、`rawText`、`kitchenPrep.note`、`kitchenPrep.size`、`text` |
| fingerprint | 结果所依据源文的 sha256。源文按 zh → en → uk 取第一个有内容的语种，所以补译文不会让归类失效 |

**迁移规则。** 行和步骤 ID 在同一来源的候选版本之间、候选转存为菜谱时都保持不变（验收副本实测：行 ID 跨来源 0 重复）。结果对新对象仍然有效的条件是：同一 target ID、同一 field、指纹相同。否则重新排队，不覆盖新内容。菜类按谱系迁移：候选的谱系是 `source:<收藏作品ID>`，菜谱的是 `recipe:<菜谱ID>`，转存时由 05 把仍有效的菜类复制进菜谱谱系，并记下 `migratedFrom`。

**当前主体（分母）。** 每个未归档菜谱的当前版本，加上每个来源最新且仍待整理的候选；排除非菜谱来源、已拒绝和历史候选。验收副本 `Acceptance-e5c40d4` 为 82 个候选 + 6 道已存菜。

| 指纹 | 依据 |
|---|---|
| 行（用途、身份） | 菜名、行名、原话（旧 `amount.raw` 与新 `originalAmount` 归一）、预处理、`rawText` |
| 菜判断（菜类、独立成菜、动物配料、荤位） | v2：菜名、描述，各行名称、原话、食堂用量、用途、预处理、rawText、厨房备注（切法、时机、所用技法），全部步骤。判断不读取标准食材记录，所以绑定不在其中，采纳映射不会让判断失效 |
| 06 的单字段 | `fieldFingerprint(源文)` |

## 2. 每类事实写在哪里

| 事实 | 位置 | 说明 |
|---|---|---|
| 行用途 | 菜谱新修订里该行的 `role` | AI 直接写：已存菜由批次写出下一版（actor `agent`），候选转存时写成 v2；v1 保持与候选原文一致 |
| 行绑定 | 菜谱新修订里该行的 `ingredientId` | 只来自已采纳的规则或人的逐行决定，见 §3。Worker 固定时已绑定的行带上 `canonicalIngredientId`，采购按它合并 |
| 菜类 | `kitchen_results`（只追加） | 不进菜谱文档：`dish-v3` 与 `ingredient-v3` 都不允许新增字段，且菜谱文档会被原样固定进 Git |
| 身份属性（部位、采购形态、品牌） | `ingredient_identities` | 同理不进标准食材文档。标准食材文档只有 `name:{zh}`、`aliases`、`trackStock:false`，不写全局 `role` |
| 每条结论的依据 | `kitchen_results.basis`、批次回执 | AI 给出的理由、身份属性和结果（bound / proposed / undetermined / part-unknown / name-conflict）；菜判断的 `standalone`、`containsAnimalIngredients` 和逐行动物来源记在同一菜判断的依据里 |
| 人的逐行绑定决定 | `kitchen_results`，`origin='human'`、`field='ingredient'` | 按菜谱谱系和行 ID 记录（不看指纹）：`bind`、`unbind`（值为空，即显式不绑定）、`auto`（恢复自动） |
| 已采纳的规则 | `ingredient_identities` | 每条记录操作者、所采纳预览的摘要、规则版本（产生建议的生成器）和作用行 |

人工值不覆盖：人的逐行绑定决定、人的用途和人工菜类（经团队入口，actor `web`）永远优先于 AI。

- **用途**：初次导入时空着的用途由 AI 补。
  - 人在编辑中改动用途（包括改回「未分类」）时，保存钩子把它记为这一行的人工用途，和绑定决定分开记录。之后保存、重开、重跑都保留。首次保存不记录，其中的用途来源不明，同样保留。
  - 只有由 AI 作业实际写入的用途，在依据指纹变化后才重新列入待判，新答案可以替换。判断方法：这一行当前用途开始的那一版修订由作业写出（`recipe_revisions.actor` 为 `agent`），转存时由作业写入的同样算。人设的用途（建菜时填写、编辑中新增行时填写）即使与 AI 答案相同，也算人工或来源不明，不会被改写。新答案为「未分类」时，作业自己写入的旧用途会被清掉（不再计入荤位等），人设的用途永远不清。作业写入的用途是否仍算数，按下一条核对：只改了步骤或其他行、行换了位置，或作业没看到完整做法时，作业写入的用途重新待判，修复前写入的旧结果同样适用。
- **绑定**：已有的 `ingredientId` 保留，新绑定只按 §3 的人工选择或已采纳规则写入。
- **AI 逐行结论何时算数**（Sol 与 Astra 对 `9b8d138` 的复审）：用途和身份都只对作业判断时的那道菜算数。核对以作业提交的主体为准，即采集时的修订版本或不可变的候选：
  - 行 ID 和顺序相同。名称相同、只靠厨房备注区分的两行，换了 ID 也能识别。
  - 整菜上下文 `answerContext` 相同：每一行（含厨房备注）和每一步，不含用途；绑定本就不在依据里。
  - 能证明看过完整做法（Sol 对 `17c1ae5` 的复审第 1 条，Astra 的边界记录 `catalog-17c1ae5.json`）。整菜判断用同一规则。依据是作业实际发了什么，不是它的版本号，所以按作业版本看它可能漏掉什么：
    - 版本 3 起：每项附上这道菜实际发出内容的摘要 `input.digest`，即 [`kitchen-input.mjs`](../apps/api/kitchen-input.mjs) 的 `inputDigest`，不含名称冲突提示。写入时与该主体自己的内容核对，缺少或不一致就整份不写。只有整菜回答、不带行的项也一样（Sol 对 `890fdba` 的复审第 1 条）。整道菜过长时作业整道不发（§8）。
    - 版本 2：输入超过 4 万字符时不发步骤，所以只在该版输入不超过 4 万字符时算数。它的名称冲突重试带着未记录的提示重问冲突行，提示可能让整道菜超限，所以对「此前另一批次已出现名称冲突的行」的回答不算数。整菜回答从不来自重试，不受这一条影响。
    - 版本 1 及其他：除上两条外，还须没超出前 30 步、每步 240 字的截断。
  - 采纳（Sol 对 `17c1ae5` 的复审第 2 条）：采纳本身不判断，只在它所采纳的那条建议仍然算数时算数。新采纳记下预览实际给出的那条建议结果（`proposalResult`），因为同一批次可能对同一来源的两个候选给出行 ID、依据、身份键都相同的建议（Sol 对 `890fdba` 的复审第 2 条）。更早的采纳没有记下结果：同一行、同一依据、同一身份键、在采纳之前、仍对这道菜算数的建议存在，它才算数，这正是预览会给出的那条。
    - 按旧规则采纳了证明不了看过完整做法的建议：候选转存时不绑定，该行重新待判。
    - 已写进菜谱修订的绑定是师傅的采纳操作，留在修订里，不自动撤销，但不再显示为 AI 已核实（显示 `kept`），需要时由人逐行改。
    - 采纳回执、标准食材记录和已固定的单据都不变。
  - 写入时：不满足的回答整份不写，带不带整菜回答都一样，各行回执为 `stale`。迟到的回答不会被当成对新版的回答。
  - 读取时：读取、建议、规则复用、候选预览、转存和「恢复自动匹配」都只取仍满足条件的最新一条。不满足的旧结论留在库里，只让这一行显示为待判，而不是从未判断。
  - 荤位按本版用途计算，只认同一次整菜判断给出的逐行动物证据；带行的整菜判断会同时重判各行用途，所以荤位不会落在未经核对的用途上。

## 3. 标准食材绑定：建议、采纳与逐行纠正（ADR-0013 §6、bc59641）

用途和菜类由 AI 自动写入；影响采购归并的新映射要先由师傅或管理员整批采纳。

1. **身份键** = 规范化后的 `base|part|form|variety`（NFKC、去首尾空白、拉丁字母小写），只做完全相等匹配，不按同名、包含或相似度合并。部位、采购形态、品牌不同就是不同的东西；切法（丝、片、块、末）不进身份。
2. **已采纳的规则自动复用**：键已有身份记录时直接绑定，键唯一，所以不会二义。
3. **新映射只是建议**（`proposed`）：不建档、不绑定，各行在采购里仍各自成行。标准名在库内或本批内已被另一身份占用，判为 `name-conflict`；肉、禽没有部位，判为 `part-unknown`；判不出，判为 `undetermined`。后三种都保持本菜行身份。
4. **预览** `GET /kitchen/proposals`：按身份键分组，列出标准名、名称变体、身份属性、作用的菜和行（含各行在本菜的用途，候选取已记录的用途）、合并前后（`mergeEffect`：原来各成一行，采纳后合成一行）、产生建议的规则版本、名称冲突，以及每组的 `digest`。
   - 每行带上它自己那条结果的批次 `batchId`：按本行谱系选中结果，规则也取自该批次。两个来源即使行 ID 和文字相同，也不会互借批次或规则。
   - 组摘要覆盖身份键、标准名、身份属性，以及逐行的确切主体（菜谱 ID 和版本，或候选 ID 和摘要）、行 ID、依据指纹、批次、建议结果（每行的 `resultId`）和规则，按稳定顺序计算。预览之后，该菜换版（包括同一次采纳让同菜其他组换版）、候选转存、规则变化、人工排除，都会改变摘要。
5. **整批采纳** `POST /kitchen/adoptions` `{groups:[{key,digest}], operator, note?}`：只接受团队入口（`web`），Worker 侧限师傅和管理员。每组摘要必须与当前建议一致，否则 `409 PREVIEW_CHANGED`（`details.keys` 列出变化的组）；有名称冲突的组为 `409 NAME_CONFLICT`。采纳后建标准食材 v1 和身份记录（操作者、摘要、规则版本、作用行），已存菜写出新修订绑定作用行，候选在转存时绑定；人逐行决定过的行不动。行名成为别名的条件：没有任何当前建议以它为标准名，也没有另一种建议身份出现同名行，所以一个名称不会既是标准名又是别名，也不会同时是两条记录的别名。同一请求键重放原样返回回执，不会重复建档或升版；内容相同但换了请求键，按新请求处理（组已采纳则为 `409 PREVIEW_CHANGED`）。
6. **逐行纠正**沿用「食材与调料 → 详情 → 对应的标准食材」，只影响这一行。之后改切法、重开、重排、重跑或迟到的结果都不会改它。
   - **换绑**：选另一条标准食材并保存菜谱。服务端比较前后两版，记下人工 `bind`。
   - **明确不绑定**：选「明确不绑定：单独一行，不参与合并」，立即记录为人工决定 `POST /recipes/:id/ingredient-decisions` `{rowId, decision:"unbind", note?}`（`If-Match` 当前版本）。已绑定的行写出不含绑定的新修订，决定记在新修订上；从未绑定、只有建议的行不升版，只记决定，这条建议从此不进预览和合并。显式不绑定由人工决定记录表示，而不只是空着的 `ingredientId`。在已绑定的行上选「不绑定」并保存，服务端同样记为人工 `unbind`。
   - 本页有未保存的修改时，先保存或放弃，再记录决定。
7. **恢复自动** 同一接口 `{rowId, decision:"auto", note?}`（不写 `decision` 时即为 `auto`）：解除这一行的人工保护，回到自动匹配。
   - 已采纳规则下仍有效的绑定立即写入。
   - 人工选过的标准食材被去掉；没有规则时，这一行不绑定，原有建议重新显示。
   - 结果与当前绑定不同时才写出新修订。
   - 人的每次写入（菜类、决定、采纳）各是一个请求：同一请求键重放原样返回；内容相同但换了请求键，就是新的一次写入，不会被当成旧请求（Sol 复审第 5 条）。
8. **Mac 采购账号**照常新增、编辑和转存菜谱，但改不了绑定：
   - 编辑时，Worker 按所编辑的那一版恢复每行绑定，所以客户端漏传也不会丢失绑定。
   - 新增菜谱时，Worker 去掉所有行的 `ingredientId`。
   - 它不能读写本节的决定、行状态和采纳建议（Worker 403）。

主体视图中行的 `ingredient.status`：`missing`/`stale`（尚无判断）、`proposed`（已有建议）、`classified`/`recorded`/`kept`（已绑定）、`human`（人的决定；`value` 为空即明确不绑定）、`unknown`（判不出或冲突，附 `reason`）。

`GET /recipes/:id/classification` 另给每行的 `binding`，编辑器的折叠行据此显示：

| `state` | 折叠行 | 其他字段 |
|---|---|---|
| `bound` | 已绑定：标准名 | `by`：`person` 人工选择、`rule` 已采纳的映射、`existing` 原有绑定；`ingredientId`、`standardName` |
| `proposed` | 建议：标准名，待采纳 | `standardName`、`key` |
| `unbound` | 人工不绑定 | `by: "person"` |
| `none` | 未绑定 | `reason`：`undetermined`、`part-unknown`、`name-conflict`、`stale` 等；从未判断时不带 |

## 4. 接口

知识库（仅回环，写入需要 `X-KB-Client` 和 `Idempotency-Key`）：

| 方法与路径 | 谁用 | 说明 |
|---|---|---|
| `GET /api/v1/kitchen/subjects?scope=all\|pending&cursor&limit≤50` | AI 作业、06 | 当前主体：定位、各行指纹与现状、步骤、`fields`（06 的可翻译字段及指纹）、`gaps` |
| `GET /api/v1/kitchen/registry` | AI 作业、06 | 标准食材及身份属性、`fields`（标准名） |
| `POST /api/v1/kitchen/batches` | AI 作业（仅 `agent`） | 提交一批结论；同内容重放返回原回执（200）。逐行结论只有在当前这道菜仍是作业采集时那道菜、且作业发出的是整道菜时才记录和写入（§2「AI 逐行结论何时算数」），否则各行回执为 `stale`，什么也不写，带不带整菜回答都一样。版本 3 起每项须带 `input.digest`。整菜结论同样只有在作业发出的是整道菜时才记录，不带行也一样；本批带的各行结果都须仍有效；带行的回答还必须按当前顺序带全本菜的行。请求头 `X-KB-Replay-Only: 1` 只按请求键取回已有回执，没有回执时返回 `409 NO_RECEIPT`，不写入任何内容 |
| `GET /api/v1/kitchen/batches/:id` | 复核 | 批次回执 |
| `GET /api/v1/kitchen/catalog?cursor&limit≤100` | 08 | 所有已存未归档菜谱的当前版本与菜类，按 recipeId 分页 |
| `GET /api/v1/kitchen/report` | 作业、验收 | 分母、覆盖、菜判断状态、建议、已采纳规则、人工决定和全部未决项 |
| `GET /api/v1/kitchen/proposals` | 师傅、管理员 | 待采纳的映射建议（§3） |
| `POST /api/v1/kitchen/adoptions` | 师傅、管理员（仅 `web`） | 整批采纳（§3） |
| `POST /api/v1/recipes/:id/ingredient-decisions` | 师傅、管理员（仅 `web`） | 某行明确不绑定或恢复自动匹配（§3） |
| `GET /api/v1/recipes/:id/revisions/:version/eligibility` | 08 | 确切版本的菜判断与资格（§5） |
| `GET /api/v1/recipes/:id/classification` | 页面 | 单道菜当前菜类，及每行的绑定状态 `rows[].binding`（§3） |
| `PUT /api/v1/recipes/:id/classification` | 师傅、管理员（仅 `web`） | 人工菜类，需 `If-Match` 当前菜谱版本 |

Worker 网关新增 `GET /knowledge/kitchen/catalog`、`GET /knowledge/kitchen/proposals`、`POST /knowledge/kitchen/adoptions`、`GET|PUT /knowledge/recipes/:id/classification`、`GET /knowledge/recipes/:id/revisions/:version/eligibility`、`POST /knowledge/recipes/:id/ingredient-decisions`，均限师傅和管理员。

## 4.1 转存回执（04、08）

候选转存（`POST /api/v1/favorites/candidates/:id/review`）和候选详情（`GET /api/v1/favorites/candidates/:id`）都返回：

| 字段 | 含义 |
|---|---|
| `digest` | 候选的不可变摘要，即用户所选的版本；列表 `candidateSummary.digest` 同值 |
| `recipeVersion` | 转存时保存的原文版（候选原样） |
| `effectiveRecipeVersion` | 同一事务里写出的整理版；没有整理结果时等于 `recipeVersion` |

- 请求体可带 `digest`（04 请始终带上）。同一请求成功后再次提交（断线重试），先原样返回原回执，即使菜谱已被编辑到 v3、来源已有更新的候选。
- 首次转存在同一事务核对：所选候选仍是该来源最新的，否则 `409 CANDIDATE_SUPERSEDED`，`details` 为 `{currentCandidateId, currentDigest}`；`digest` 与候选不符时 `409 CANDIDATE_DIGEST_MISMATCH`，`details` 为 `{currentDigest}`。
- 固定菜谱用 `effectiveRecipeVersion`。只有旧回执缺少该字段时才用 `recipeVersion`；字段存在但不是不小于 `recipeVersion` 的正整数时应报错，不追最新。
- 有效版取自转存事务写下的不可变写入回执（`kitchen-transfer-<candidateId>`），后续编辑不会改变它。
- Mac 本机获准转存的采购账号经 Worker 白名单拿到 `digest`、`recipeVersion`、`effectiveRecipeVersion`，其余私有字段不透传。
- 真实接口产出的样例：[`tests/fixtures/kitchen-catalog/transfer-receipts.json`](../tests/fixtures/kitchen-catalog/transfer-receipts.json)，由同目录 `make-samples.mjs` 重新生成。

## 5. 08 怎么读菜类与资格（weekly-menu-eligibility c760e06）

按确切版本读：`GET /knowledge/recipes/:id/revisions/:version/eligibility[?fingerprint=<上次读到的依据指纹>]`（知识库 `/api/v1/recipes/:id/revisions/:version/eligibility`）。当前版本也可从 `GET /knowledge/kitchen/catalog` 每项的 `eligibility` 一并取得。两处都限师傅、管理员。

```json
{ "recipeId": "…", "version": 2, "basisFingerprint": "…", "status": "valid",
  "course": "side", "composition": "vegetable", "standalone": true,
  "containsAnimalIngredients": false, "meatSlotEligible": false, "conflicts": [],
  "classification": { "course": { "value": "side", "origin": "ai" }, "composition": { "value": "vegetable", "origin": "ai" } } }
```

| 字段 | 取值与规则 |
|---|---|
| `status` | `valid` 判断建立在这一版的完整依据上；`stale` 有判断但依据已变；`missing` 从未判断。带 `?fingerprint=` 且不一致时也返回 `stale`。非 `valid` 时三态字段都为 `null` |
| `basisFingerprint` | 判断依据指纹（§1 v2）：菜名、描述、各行名称/原话/食堂用量/用途/预处理/rawText/厨房备注（切法、时机、技法）、步骤与技法。不含标准食材记录，只改译文也不变。整菜判断按行 ID 记录动物配料证据，所以只有当各行 ID 与内容的对应关系和判断时那一版相同（同样的行 ID、同样的顺序）时才算有效；交换或替换行 ID 后为 `stale`，荤位为 `null`，等新判断 |
| `course`、`composition` | 人工值优先（`classification.*.origin`）。否则取本版那次 AI 判断的值：指纹一致、且是在本版这些行 ID（同样顺序）上做出的最新一次。资格也取自这一次判断。找到后，菜类、荤素和资格都按这次判断的确切主体读取（同一批次里同一来源的两个候选版本不会互相借用）。交换或替换行 ID 后，新版在重判前菜类、荤素和资格都为待判（`stale`），旧版仍读自己的判断。候选转存时，带走的也是在同一组行 ID 上做出的那次判断。判断还须能证明看过完整做法，按作业版本核对（§2「AI 逐行结论何时算数」）：版本 3 起核对它附上的内容摘要；版本 2 要求该版输入不超过 4 万字符；更早的作业另须没超出前 30 步、每步 240 字的截断。否则列为待判，原回执保留 |
| `standalone` | 能否独立成菜：酱料、馅料、半成品、技法片段为 `false` |
| `containsAnimalIngredients` | 任一行（含调料、汤底、预处理）或步骤出现动物配料即 `true`；每行都确认无、预处理和步骤也无才 `false`；否则 `null` |
| `meatSlotEligible` | 服务端按本版用途推导：荤素为 `meat`、含动物配料，且有一行「肉禽水产」以主料入菜才 `true`；肉禽水产只作调料为 `false`；其用途不明为 `null`。人工 `meat` 标签不会单独促成 `true` |
| `conflicts` | 人工荤素与证据矛盾（人工素却含动物、人工荤却无动物）时为 `["composition"]`，相应自动推荐应暂停 |

- 素位必须同时看 `composition=vegetable` 和 `containsAnimalIngredients=false`：预处理加虾皮的一版，AI 的荤素有时仍判 `vegetable`（首轮实测出现过），含动物为 `true`。
- 判断按版本记录。新修订不会继承旧判断；作业重判写回用途时可能再生成一版，判断落在作业留下的版本上，中间版本保持 `stale`。
- 05 实际产出的合成样例（真实模型判断）：[`tests/fixtures/kitchen-catalog/eligibility-samples.json`](../tests/fixtures/kitchen-catalog/eligibility-samples.json)，覆盖麻糍皮、凉拌黄瓜及三个派生版、含虾皮的混合配菜、汤底不明的汤，以及人工同标 `meat` 的甲乙两道。由 `make-eligibility-samples.mjs` 重新生成（会调用本机模型）。
- 排菜固定的仍是 `recipeId + version`；判断不进固定文件。`ingredientCount` 为 0 的菜谱不能固定到菜单。

## 6. 06 怎么接

- 用 `GET /api/v1/kitchen/subjects` 的 `fields` 或 `translatableFields(recipe)` 取源文和指纹；标准食材名用 `registry` 的 `fields`。附译以完整定位（subject + target + field + fingerprint + 语种）为键。
- 已绑定的行在新固定的菜单里显示**标准食材名**（主应用 #125 的既有设计），因此备料和采购的英乌显示需要标准食材名的附译；本菜称谓仍保留在知识库行内。
- 06 不写 `role`、`ingredientId`、菜类，也不为译文新建菜谱修订。

## 7. 合成夹具

[`tests/fixtures/kitchen-catalog/synthetic-library.json`](../tests/fixtures/kitchen-catalog/synthetic-library.json)：36 道虚构菜，6 道汤、10 道主菜、14 道配菜、3 道主食、1 道甜品、1 道其他，另有 1 道菜类未知，期望计数写在 `expectedCounts`。足够排满五顿四菜一汤（25 道、5 道不同的汤）。`tests/api/kitchen-catalog.test.mjs` 演示了如何把它装进临时知识库并分页读出。

## 8. 本机 AI 作业

```sh
node scripts/kitchen-classify.mjs run --api http://127.0.0.1:<知识库端口> --dir <仓库外的计划目录>
node scripts/kitchen-classify.mjs report --api http://127.0.0.1:<知识库端口> --dir <同一目录>
```

- **收集**：`/kitchen/subjects?scope=pending` 按指纹算出全部缺口（初次即全部当前主体；之后导入、转存、编辑造成的缺口自动出现，无需另行登记），每批最多 6 道菜、110 行。
- **启动前说明**：用 `claude` 时先列出待处理的菜数、行数、批数、发给模型的字段（含标准目录和别名）和费用估算（实测约每道 0.09 美元，重试上限按 1.5 倍），只有带 `--yes` 才调用模型；日常导入不会触发。
- **发给 AI 的只有**：菜名、描述、各行名称、原话、预处理、`rawText`、食堂用量、厨房备注与切法，以及完整做法（不截步骤），外加现有标准食材的名称、身份属性和别名。来源网址、作者、原片、证据引文、审核记录、菜谱和行的 ID 都不发（`tests/ops/kitchen-classify.test.mjs` 核验）。
  - 每批按输入大小分（8 万字符）。
  - 单道菜输入超过 4 万字符时整道不发，行也不问，日志和报告点名，留给人工；绝不按部分输入判断。名称冲突重试的输入含提示，按含提示的大小算。
  - 每项附上实际发出内容的摘要 `input.digest`（生成器版本 3），知识库据此核对发出的是不是整道菜。
- **生成器**：默认 `claude -p`，在空的临时目录运行，关闭全部工具（`--tools ""`）和 MCP，不保存会话；归类规则 [`scripts/kitchen-classify/instructions.md`](../scripts/kitchen-classify/instructions.md) 作为系统提示，菜谱文字只作为数据。`--model` 可换模型；`--generator file` 时作业写出 `input.json` 后停下，由代理写 `output.json` 再续跑。
- **校验**：回答多出任何约定以外的字段（如用量）整批拒收重答，不删字段凑合；缺菜、缺行同样重答，最多三次。随后按契约校验，再由服务端校验指纹和身份规则。
- **写回与续跑**：每批一个幂等键；计划目录保留每批的输入、原始回答、请求和回执，中断后再跑会从未完成的批次继续，已写回的批次只重放回执；回执丢失时，用同一请求键重发，取回原回执，不新建批次、不升版。
- **失败**：坏回答、写入被拒、模型失败都会在该批目录留下 `error.json`（原因与时间），退出码为 1；下次运行重试该批，成功后清掉标记。
- **名称冲突重试**：首轮全部通过后，只规划一次，对 `name-conflict` 的行用更新后的标准食材表重试，并告诉模型哪个名称已被占用。加上提示后超过 4 万字符的菜不重试，日志和报告点名，留给人工。它和首轮一样可等待（`--generator file`）、中断后接续、失败后重试，计入本轮状态；首轮还有失败批次时先不规划。
- **续跑旧计划**：计划版本 1（`18f1556` 之前）存的是截断的输入，前 30 步、每步 240 字；计划版本 2 把过长的菜存成只有行、没有步骤的输入。续跑时：
  - 已有回执的批次照旧；
  - 有请求文件、但没有回执的批次，先按原请求键取回回执（只取不写）；
  - 其余未完成的批次放到一边，从知识库重新取，整道发或整道不发，绝不提交按截断或缺步骤的输入做出的判断。
  - 未完成的名称冲突重试：可能已提交的批次同样先按原请求键取回回执，它已记下的费用先写进计划、再把旧重试放到一边（中途停下也不丢），然后按现在的冲突重新规划。新的重试是新一代，用自己的请求键，不与旧重试用过的键冲突；旧重试的目录连同回执留在一旁。
- **费用记录**：每次调用一返回，就把费用记进 `state.json`；带 `--cost-log <文件>` 时同时追加一行，含时间、计划、批次、第几次尝试、模型和 `costUSD`。中断时，已返回的调用仍有记录；命令行返回了费用后才以错误退出，费用也照记。命令行没有报告费用的记为 `null`（未知），不当作 0，报告写出未知的次数。名称冲突重试的调用记在同一计划下（`pass: "retry"`），费用一返回先记进 `retry/state.json`；重试中途停下再续跑，从那里接着算，已有回执的批次不再调用，只计一次。样例生成脚本把这份记录放在样例旁边（`eligibility-samples.costs.jsonl`），每次运行的汇总包括重试。
- **报告**：`report.json` 与 `report.md` 列出分母和覆盖，按「当前候选」「已存菜谱」分开计数（已绑定、已有建议、人工不绑定、尚无判断/待定），写明实际发给模型的字段（含标准目录的标准名、身份属性和别名，以及本次条数）和不发送的内容，列出本轮每批状态（完成、等待、失败及原因）和全部未决项。
- 计划目录含菜谱原文，必须放在仓库外。

## 9. 不做的事

- AI 不写 `qty`、`qtySource`、`yield`、`purchase`、价格、包装，也不推断份数或净料率。
- 不改旧菜谱修订、旧固定菜单或已建清单；新版本只在新排菜时被选用。
- 不改候选文档；不创建新的候选版本。
- 不以浏览、搜索或预览触发归类或转存。

## 菜品标签

主厨和管理员通过 Worker 的 `/knowledge/kitchen/dish-tags` 查看和修改标签。知识库只在回环地址提供 `/api/v1/kitchen/dish-tags`。两端都禁止缓存。浏览、搜索和改标签都不会把候选转存为菜谱。

- `GET` 与食材索引使用相同的当前主体、排序及分页方式。可传 `limit`（1–100，默认 50）和 `cursor`，网关可追加 `translations=1` 获取同版标题附译。响应为 `{items,total,nextCursor}`。主体、版本、规则、标签、归类批次或使用中的译文变化时，旧游标返回 `409 INDEX_CHANGED`。丢弃已读页后从头重读。
- 每项仅含 `{kind,id,version,title,translatedTitle?,revision,tags,origin}`。已入库菜谱用 `kind=recipe` 和正整数版本。待整理候选用 `kind=candidate` 和 64 位小写十六进制摘要。标题按语言返回，附译只补缺译的英文和乌克兰文。响应不带食材、步骤、原片证据、备注或操作人。
- `tags` 的菜系 `cuisine`、辣度 `heat`、菜型 `category` 各取一个[词表](../contracts/dish-tags.json)中的代码，主要做法 `methods` 取 0 至 16 个不重复代码。辣度有不辣、辣、辣椒可选和待确认四种。信息不足时保留 `unknown` 或空数组。
- `origin` 标明当前值的出处。人工修改 `chef` 优先，其次是离线导入且依据仍相同的建议 `curated`，最后是按菜谱原文、手写标签和已有菜类生成的 `suggested`。读取不会写入数据库。浏览器不能指定出处。
- `PUT` 的 JSON 请求体仅含 `{kind,id,version,revision,baseTags,tags}`。始终传读取时的修订号和四项原标签 `baseTags`，防止同版菜类调整导致建议变化时覆盖新结果。新标签放在 `tags`。带上 `X-KB-Client: web` 和 `Idempotency-Key`。成功返回该项，修订号加一，不带附译。`tags=null` 恢复当前可用的建议。失联重试使用相同请求键与内容，原回执可重放。
- 服务在同一事务核对主体的当前版本和标签修订。主体换版、候选已处理或菜谱已归档时返回 `409 VERSION_CONFLICT`，同版标签已变时返回 `409 TAG_REVISION_CONFLICT`，请求键用于不同内容时返回 `409 IDEMPOTENCY_KEY_REUSED`。先核对当前值再决定是否重新提交。

[迁移 010](../db/010_dish_tags.sql) 只增加独立的标签修订表。候选转存时在同一事务将该候选有效的建议和人工选择带到新菜谱。菜名、描述、食材或步骤的源文、手写标签等判断依据变更后，旧标签留在历史中，页面改用当前依据的建议。仅换封面、调整基础份数或绑定标准食材可沿用原标签。修改标签不改变菜谱版本、手写标签、旧菜单或已建清单。周排菜仍按第 5 节核对指定版本的判断和资格。

## 只读食材索引（菜谱库）

主厨和管理员在本机菜谱库展开“按食材找菜”后，页面经 Worker 请求 `GET /knowledge/kitchen/ingredient-index`。沿用厨房目录的角色范围，未登录返回 401，采购账号（含本机）返回 403，两种情况都不访问知识库。知识库仅供本机回环访问，对应 `GET /api/v1/kitchen/ingredient-index`。两个入口都无写入，响应禁止缓存。

- 分母与上面的“当前主体”相同。按种类、ID 排序，同名不同做法各计一次。每道菜保留所有食材行的顺序和重复项。页面明确标出这是本次读取的已入库和待整理菜谱，独立于普通搜索。展开单份做法时只显示该版本，候选已处理或版本不符时提示重读。
- 从索引展开做法时，页面并行请求详情和一次精确索引。索引请求同时提供 `kind`、`id`（小写 UUID）、`version`（菜谱正整数版本或候选的 64 位小写十六进制摘要），不能和分页参数混用。只返回当前主体中该版本的一项。已存新版本、候选已处理、被新候选取代或来源已标为非菜谱时均返回 409。页面确认详情与索引同版、食材原称逐行一致、列表中显示的名称、附译和绑定仍然有效，才显示做法。核对失败时提示重新读取。
- 浏览全库时页面只传 `limit`（正整数 1–100，默认 50）、`cursor`（前一页的 `nextCursor`）。未知、重复、格式错误的参数返回 400。只有网关可向知识库追加 `translations=1` 以读同版附译。游标绑定主体、版本、食材目录和归类批次。读取附译时还核对附译批次、停用状态和最后写入的译文记录，即使同一批次分次追加也能发现变化。翻页期间变化返回 409，页面丢弃本轮结果。整轮读完后仍为一次快照，用户可重新读取。
- 成功返回 `{items,total,nextCursor}`，末页游标为 null。游标只含快照校验值及下一页的起始位置。服务和网关逐字段投影，网关不回传上游错误详情或自定义头。无来源作品、采集、原话、证据、步骤、媒体、备注、采购 ID、译文作业记录或操作人。仅展开单份做法时经原有权限读取该做法。
- 每项仅有 `{kind,id,version,title,translatedTitle?,ingredients}`。已存 `recipe` 用正整数版本，待整理 `candidate` 用该候选的内容摘要。食材行仅有 `{name,translatedName?,standard?,state?}`，不含行 ID。`title/name/standard` 仅有原文档或标准食材中的 zh/en/uk 文本。`translatedTitle/translatedName` 仅有同版仍有效的缺译 en/uk 文本，供显示和本页查找，不替代手写字段。
- `state=bound` 及 `standard` 只用于当前有效的绑定（候选按转存规则预览）。已有建议但未采纳时仅给 `state=proposed`，未定或明确不绑定时仅给 `state=undetermined`，其余按原名称查找。畜肉原称未明确肉种或部位，或羊肉部位与绑定的子类冲突时，旧采购绑定不能代替确认。例如“羊腩（示例用整扇羊排）”和误绑了羊腿的“羊腩”都可按“羊腩”查到，保留“子类待核”和“先问主厨”。分类和分工均为本页建议，不改原方、采购绑定、人工译文、一餐分工或已发布快照。
