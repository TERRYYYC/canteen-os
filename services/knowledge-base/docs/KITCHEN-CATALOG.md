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
| 菜类 | 菜名、描述、按顺序的各行名称 |
| 06 的单字段 | `fieldFingerprint(源文)` |

## 2. 每类事实写在哪里

| 事实 | 位置 | 说明 |
|---|---|---|
| 行用途、行绑定 | 菜谱新修订里该行的 `role`、`ingredientId` | 已存菜由批次写出下一版（actor `agent`），候选转存时写成 v2；v1 保持与候选原文一致。Worker 固定时已绑定的行带上 `canonicalIngredientId`，采购按它合并 |
| 菜类 | `kitchen_results`（只追加） | 不进菜谱文档：`dish-v3` 与 `ingredient-v3` 都不允许新增字段，且菜谱文档会被原样固定进 Git |
| 身份属性（部位、采购形态、品牌） | `ingredient_identities` | 同理不进标准食材文档。标准食材文档只有 `name:{zh}`、`aliases`、`trackStock:false`，不写全局 `role` |
| 每条结论的依据 | `kitchen_results.basis`、批次回执 | AI 给出的理由、身份属性和结果（bound / undetermined / part-unknown / name-conflict） |

人工值不覆盖：行上已有非 `unspecified` 的 `role` 或已有 `ingredientId`（无论谁写的）一律保留；人工菜类（经团队入口 `PUT`，actor `web`）永远优先于 AI。

## 3. 可信绑定

1. 身份键 = 规范化后的 `base|part|form|variety`（NFKC、去首尾空白、拉丁字母小写）。只做完全相等匹配，不按同名、包含或相似度合并。
2. 键已存在 → 绑定到该标准食材；行的本菜称谓作为别名记入（每个标准食材每批最多一次新修订，最多 50 个别名）。
3. 键不存在 → 标准名在库内或本批内被另一身份占用即为 `name-conflict`，不建不绑；否则新建标准食材 v1 和身份记录。
4. 肉、禽没有部位（或部位写「未明」之类）→ `part-unknown`，保持本菜行身份。所以鸡胸、带骨鸡腿、部位未明的鸡肉天然分开。
5. AI 判为 `undetermined` 的行同样保持本菜行身份，进入未决项。

身份按「可采购的东西」区分：部位、采购形态（粉、粒、干、冻、罐头……）、品牌或品种不同就是不同标准食材。切法（丝、片、块、末）属于本菜，不进身份。

## 4. 接口

知识库（仅回环，写入需要 `X-KB-Client` 和 `Idempotency-Key`）：

| 方法与路径 | 谁用 | 说明 |
|---|---|---|
| `GET /api/v1/kitchen/subjects?scope=all\|pending&cursor&limit≤50` | AI 作业、06 | 当前主体：定位、各行指纹与现状、步骤、`fields`（06 的可翻译字段及指纹）、`gaps` |
| `GET /api/v1/kitchen/registry` | AI 作业、06 | 标准食材及身份属性、`fields`（标准名） |
| `POST /api/v1/kitchen/batches` | AI 作业（仅 `agent`） | 提交一批结论；同内容重放返回原回执（200） |
| `GET /api/v1/kitchen/batches/:id` | 复核 | 批次回执 |
| `GET /api/v1/kitchen/catalog?cursor&limit≤100` | 08 | 所有已存未归档菜谱的当前版本与菜类，按 recipeId 分页 |
| `GET /api/v1/kitchen/report` | 作业、验收 | 分母、覆盖和全部未决项 |
| `GET /api/v1/recipes/:id/classification` | 页面 | 单道菜当前菜类（ETag 为菜谱版本） |
| `PUT /api/v1/recipes/:id/classification` | 师傅、管理员（仅 `web`） | 人工菜类，需 `If-Match` 当前菜谱版本 |

Worker 网关新增 `GET /knowledge/kitchen/catalog`、`GET|PUT /knowledge/recipes/:id/classification`，限师傅和管理员。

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
| `basisFingerprint` | 判断依据指纹（§1 v2）：菜名、描述、各行名称/原话/食堂用量/用途/预处理/rawText/厨房备注、步骤、参与判断的标准食材（标准名与身份属性）和技法。只改译文不变 |
| `course`、`composition` | 人工值优先（`classification.*.origin`），否则取与本版指纹一致的 AI 值 |
| `standalone` | 能否独立成菜：酱料、馅料、半成品、技法片段为 `false` |
| `containsAnimalIngredients` | 任一行（含调料、汤底、预处理）或步骤出现动物配料即 `true`；每行都确认无、预处理和步骤也无才 `false`；否则 `null` |
| `meatSlotEligible` | 服务端按本版用途推导：荤素为 `meat`、含动物配料，且有一行「肉禽水产」以主料入菜才 `true`；肉禽水产只作调料为 `false`；其用途不明为 `null`。人工 `meat` 标签不会单独促成 `true` |
| `conflicts` | 人工荤素与证据矛盾（人工素却含动物、人工荤却无动物）时为 `["composition"]`，相应自动推荐应暂停 |

- 素位只看 `composition=vegetable` 且 `containsAnimalIngredients=false`：实测预处理加虾皮的一版，AI 荤素仍判 `vegetable`，含动物为 `true`。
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
- **发给 AI 的只有**：菜名、描述、各行名称、原话、预处理、`rawText`，以及每步不超过 240 字的做法，外加现有标准食材的名称和身份属性。来源网址、作者、原片、证据引文、审核记录、菜谱和行的 ID 都不发（`tests/ops/kitchen-classify.test.mjs` 核验）。
- **生成器**：默认 `claude -p`，在空的临时目录运行，关闭全部工具（`--tools ""`）和 MCP，不保存会话；归类规则 [`scripts/kitchen-classify/instructions.md`](../scripts/kitchen-classify/instructions.md) 作为系统提示，菜谱文字只作为数据。`--model` 可换模型；`--generator file` 时作业写出 `input.json` 后停下，由代理写 `output.json` 再续跑。
- **校验**：回答多出任何约定以外的字段（如用量）整批拒收重答，不删字段凑合；缺菜、缺行同样重答，最多三次。随后按契约校验，再由服务端校验指纹和身份规则。
- **写回与续跑**：每批一个幂等键；计划目录保留每批的输入、原始回答、请求和回执，中断后再跑会从未完成的批次继续，已写回的批次只重放回执。全部批次后，对 `name-conflict` 的行用更新后的标准食材表重试一轮。
- **报告**：`report.json` 与 `report.md` 列出分母、覆盖和全部未决项及原因。
- 计划目录含菜谱原文，必须放在仓库外。

## 9. 不做的事

- AI 不写 `qty`、`qtySource`、`yield`、`purchase`、价格、包装，也不推断份数或净料率。
- 不改旧菜谱修订、旧固定菜单或已建清单；新版本只在新排菜时被选用。
- 不改候选文档；不创建新的候选版本。
- 不以浏览、搜索或预览触发归类或转存。
