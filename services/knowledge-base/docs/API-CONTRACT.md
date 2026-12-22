---
feature_ids: [knowledge-base]
topics: [api, sqlite, compatibility]
doc_kind: api-contract
created: 2026-09-19
updated: 2026-12-22
---

> 本合同描述当前服务的接口及兼容字段；产品侧来源确认和厨房核定在 app 外进行（[ADR-0011](../../../docs/adr/0011-recipe-review-outside-app.md)）。
>
> 迁入提交 `2224e6a`（#189）时还没有 #182 的字段。本版本已经支持，见下文「菜谱格式 3」一节：
>
> - 菜谱读写：原方和食堂用量分开记，食堂用量写明出处，提前时长，带位置的 `unknowns`。
> - 标准食材的换算出处。
> - 导入器和收藏审核带上这些字段。
>
> 还没完成的验收有两项：真实资料（#184、#172）和远端部署。
>
> 食材用途、标准食材绑定、菜类和 AI 归类批次（ADR-0013，迁移 `007`）见 [厨房目录](KITCHEN-CATALOG.md)。

# M1 API合同（开发前冻结）

002知识管理增量合同见 [LEGACY-INTEGRATION.md](LEGACY-INTEGRATION.md)。新增GET `/ingredients`、`/techniques`、`/recipes/:id/legacy`；detail/history增加可选顶层 `legacy`，媒体可选rights/sha256/external。recipe写入body保持下列M1合同。

Recipe body使用contracts/import-batch.schema.json的$defs.recipe。title/description是{zh?,en?,uk?}，至少一种非空。数组ingredients/steps/sources/assets及tags省略时归空；baseServings省略时未知。完整 PUT 未带的可选字段清空，已有的 `unknowns` 和保留行上的 `prepCut` 需要明确清除。JSON Schema 2020-12用Ajv2020；同名允许、ID服务端UUID。

## 返回格式

- GET /api/v1/health → {ok:true,sqliteVersion,schemaVersion,releaseId}；不得返回磁盘路径、凭据或业务内容。
- GET /api/v1/kitchen/dish-tags 和 PUT /api/v1/kitchen/dish-tags 读写[菜品标签](KITCHEN-CATALOG.md#菜品标签)。标签修订独立于菜谱版本及原有手写 `recipe.tags`，同时覆盖已入库和待整理菜谱。
- GET /api/v1/recipes?q=&tag=&cursor=&limit= → {items:[{id,title,description?,tags,version,updatedAt,cover?}],nextCursor:null|string}，默认20最多100。`cover` 仅在当前版本关联了可用图片封面时返回，形状为 `{assetId,kind:"image",url,status}`；本地图片需经鉴权图片接口读取，外链仅代表已登记，不保证可访问。授权与来源信息请读取菜谱详情中该版本的 `media` 快照，列表不返回可能变化的素材元数据。搜索标题和配料名；稳定updated_at,id降序游标。
- GET /api/v1/recipes/:id → {id,version,recipe,createdAt,updatedAt,archivedAt:null|string,media:[{assetId,kind,url,status,role,stepId?,clip?}],sourceRecords:[{id,kind,title?,author?,url?,textContent?,assetId?,asset?}]}；ETag为"vN"。recipe.sources保存引用；sourceRecords保存此版本完整来源内容。
- POST /api/v1/recipes body=Recipe → 201，返回与GET detail同结构。
- PUT /api/v1/recipes/:id body=Recipe → 200，返回与GET detail同结构。
- POST /api/v1/recipes/:id/archive body={} → 200，归档并返回detail，默认列表隐藏归档项。
- GET /api/v1/recipes/:id/revisions → {items:[{version,createdAt}]}。
- GET /api/v1/recipes/:id/revisions/:version → 与detail相同的快照结构，createdAt为此版本保存时间；须带当时media与sourceRecords，不能读取当前字段冒充历史。
- GET /api/v1/recipes/:id/source-illustrations?version=N → `{recipeId,recipeVersion,candidateId,approvedCandidateVersion,illustrations:[{assetId,role,sourceStepId,caption?,rightsState:"pending"}],stepLinks:[{sourceStepId,recipeStepId|null}]}`。`N` 必须为唯一的正整数查询参数，且该菜谱历史版本必须存在；无关联的已批准候选时两个候选字段为 `null`、数组为空。只列出关联候选的内部原片参考图，`ingredient`/`finished` 的 `sourceStepId` 为 `null`；步骤仅在候选与指定历史版本的 ID 和文本都相同才关联。响应不带图片 URL、媒体路径、来源原文、音画转写或审核文本；下游 Worker 必须限制主厨/管理员访问，并单独鉴权图片字节。
- POST /api/v1/assets/upload multipart字段file → 201 {id,kind:"image",url,status:"ready"}。
- POST /api/v1/assets/external body={kind:"video"|"image",url:string} → 201 {id,kind,url,status:"ready",external:true}；ready仅表示已登记，不证明外链可用。
- GET /api/v1/assets/:id/content → 已保存的文件字节，正确Content-Type和nosniff；不读取客户端指定路径。
- POST /api/v1/sources body={kind:"web"|"video"|"text"|"file",title?,author?,url?,textContent?,assetId?} → 201 {id,...公开来源字段}。

## 写入条件

- 所有写请求带X-KB-Client:web或agent；菜谱create/update/archive另必带Idempotency-Key，update/archive另带If-Match:"vN"。
- 请求hash包含method/path/If-Match/规范化body。事务BEGIN IMMEDIATE之后先查回执：同键同hash原样重放（包括初次创建的201），同键不同hash409；然后核验版本、保存当前记录及完整快照、回执，再commit。SQL失败全部rollback。
- 缺Idempotency-Key或结构错误400；缺If-Match428；过期版本409；缺引用或跨菜谱步骤引用422；不存在404；DB忙503且可重试。错误统一{error:{code,message,details?}}。不泄露SQL、磁盘路径或堆栈。
- 同批配料/步骤ID重复要拒绝。前端用crypto.randomUUID为新增配料和步骤生成稳定ID。数字量value为十进制字符串，禁止转JS Number再存。
- 步骤素材role=step必须stepId，其他role没有stepId；clip仅适用于video且end>start。保留配料原文，source与asset必须存在且文件已ready。
- 调整顺序需SQLite可行的两阶段序号更新或一次有序替换，并正确处理被删除步骤的素材关系，不破坏其他菜谱。

## 菜谱行切法

格式 1（不带版本号）、2、3 均可在 `recipe.ingredients[]` 上保存可选的 `prepCut`。切法属于这份菜谱里的食材行 ID。同一食材在不同菜里或同一道菜里出现两次，可以分别保存不同的切法。排序不改变对应关系。旧行没有这个字段时保持原样。

- `action` 必填，取值见 [prepCut 合同](../contracts/import-batch.schema.json) 和 [分工工法表](../../../schemas/prep-board.schema.json)。例如 `{"action":"slice","sizeMm":2}` 表示切成 2 毫米厚的片。
- `sizeMm` 可选，范围为 0.1 至 1000 毫米，数值最多三位小数。整用、拍碎等不适用尺寸的工法不能填写。
- `stage` 可省略，表示可按一般备料规则判断。熟后再切用 `after-cooking`，只由主厨处理用 `chef-only`。这两种都不能派给帮厨。切法本身不产生分工、用量或备料时间。
- 厨师或管理员通过 Worker 保存。完整 PUT 保留同一行时须带回已有切法或发送 `prepCut: null` 清除，漏传返回 409 `PREP_CUT_REQUIRED` 和 `details.rowId`。清除指令计入幂等校验，快照中去掉整个字段。删除食材行会一并删除该行切法，历史版本仍保留。POST 不接受空值。收藏候选不能指定切法。
- 本机采购编辑看不到这个字段。Worker 根据 `If-Match` 指向的不可变版本和行 ID 恢复切法，拒绝显式写入、删除该行、更改行名或替换标准食材。后台客户端只能原样保留已有切法。厨房目录按原规则归类和绑定。

切法随菜谱修订文档保存，无需迁移旧数据。仅修改切法不改变原文、`kitchenPrep`、标准食材、用途、数量、菜品分类和英乌附译的匹配依据。固定时复制到该版本的 `components[].prepCut`。后续修改不会回写已固定的菜、已安排的任务或已发布的内容。

## 前端流程

菜谱库 → 新建/详情编辑 → 保存。提供名称、简介、标签、可选人数、配料列表（含原文用量、四种amount.kind）、步骤、图片上传、视频URL登记、来源URL/原文。只填名称能保存；同名结果可并列。编辑冲突保留输入，并允许重新加载比较。只读旧版本有清楚标记。

照片先上传取得assetId，再保存菜谱关联；上传成功但菜谱保存失败，保留可重试状态。来源先POST /sources再关联sourceId。前端不把UUID和协议头放进正常表单。

字段或返回格式需要调整时，先与主调度和另一实现任务同步；不能各自猜测。

## 收藏收件箱查询

`GET /api/v1/favorites/items` 可用 `folder`、`state` 过滤，`limit` 为 1–100。列表按最新候选的状态筛选，无候选时用作品状态，整条作品标记为 `non_recipe` 时优先使用该分类。返回的 `item.state` 保留作品历史状态，例如已存过菜谱的作品再加草稿，`item.state` 仍为 `approved`，可按 `state=needs_review` 找到最新草稿。单独传 `q` 会匹配每条作品最新候选的三语菜名。传 `q` 及 `scope=recipe` 时也会匹配最新候选的配料、做法和说明，跳过 `unknowns` 原话和作品卡片字段。此参数只影响匹配范围，团队页面使用的精简字段由本机 Worker 返回。传 `q` 及 `scope=source` 还会匹配最新候选里的配料、做法和说明文字，以及作品卡片文字、作者和作品编号，用于查找尚无候选的收藏。搜索词按字面匹配，最长 200 字符。翻页时保留原查询和范围，使用返回的 `nextCursor`。

## UUID 表示约定

所有行 ID 和引用 ID 使用小写、36 字符、无前缀的标准 UUID（与 `crypto.randomUUID()` 一致）；大写或 `urn:uuid:` 表示返回 400。共享 JSON Schema 的 `format` 和 `pattern` 同时约束此规则。

## 菜谱格式 3：原方和食堂用量分开记，「没说清」带位置（ADR-0012，canteen-os#182）

字段定义在 `contracts/canteen-quantities.schema.json`，菜谱写入仍走 `import-batch.schema.json` 的 `$defs.recipe`。

### 菜谱修订

`recipeFormatVersion: "3"` 的菜谱：

- **食材行**（`$defs.ingredientV3`）没有 `amount`，改为下面四个可选字段：
  - `originalAmount`：原方用量原话，只显示。
  - `originalQty: {value, unit}`：从原话读出的数，只显示，不进计算。必须同时有 `originalAmount`。
  - `qty: {value, unit}`：食堂用量，采购、备料只用它。
  - `qtySource`：`qty` 的出处。`qty` 和 `qtySource` 必须同时出现。
- 其余行字段（`id`、`name`、`ingredientId`、`rawText`、`role`、`preparation`）照旧。
- `kitchenPrep` 多一个 `leadTime: {value, unit: "min"|"h"|"d"}`，即要提前多久。
- 菜谱顶层多一个 `unknowns[]`，见下文。

数量和出处的形状：

- `value` 是十进制字符串（同 `amount.value`，不转成数字存）。
- `unit` 只能是 CanteenOS 的单位：`g kg ml l pcs pack tbsp tsp pinch to-taste`。`to-taste` 不带 `value`，其他单位必须带。
- `qtySource`：
  - `{kind: "measured"|"specified", by, date}`：师傅实称或指定，写谁（`by`）、哪天（`date`，`YYYY-MM-DD`）。
  - `{kind: "rule", ruleId}`：按师傅规则，只写规则 id（小写字母、数字、短横线），不写 `by`、`date`。
  - `by` 在私有知识库里可以写真名。

`unknowns[]` 每条是 `{kind?, action?, stepId?, ingredientRowId?, text}`：

- `kind`：9 类闭集 `prep-ahead amount net-or-gross cut-size identity heat duration doneness other`。可以缺省，表示还没分类（K2）。
- `action`：只在 `kind` 是 `prep-ahead` 时出现，而且必须有：`marinate soak brine rest cool other`。
- `stepId`、`ingredientRowId`：必须指向本菜谱里的步骤、食材行，否则 422 `INVALID_UNKNOWN_REFERENCE`。两个都不带，就是整道菜的。
- `text`：原话，只给师傅和管理员看（ADR-0010）。
- 完全相同的两条返回 422 `DUPLICATE_UNKNOWN`；最多 200 条。
- 没有条目就不存这个字段，读接口也不返回（K5）。
- 修改时，「不带这个字段」和「写 `[]`」不一样：
  - 写 `[]`：删光，存成新版本（K7）。
  - 不带这个字段，而上一版有条目：409 `UNKNOWNS_REQUIRED`，什么都不存，`details.unknownCount` 是上一版的条数。这样不认识这个字段的客户端保存时，不会悄悄删掉它们。
  - 不带这个字段，上一版本来就没有：照常保存。
  - 同一个 Idempotency-Key 不能既代表「写 `[]`」又代表「不带」：后到的那个返回 409 `IDEMPOTENCY_KEY_REUSED`。

其他校验：

- 带了上面任何新字段，但 `recipeFormatVersion` 不是 `"3"`：400 `RECIPE_FORMAT_REQUIRED`。
- 格式 3 的行带 `amount`、缺出处、出处不全或单位不在列表里：400 `INVALID_RECIPE`。
- 版本只升不降（无 < 2 < 3）。降格式保存返回 409 `FORMAT_DOWNGRADE`，防止旧客户端丢掉新字段。

份数（ADR-0012 §2）：

- 食堂用量按每份记。
- 知识库自带编辑器的做法：
  - 有一行填了食堂用量，保存时 `baseServings` 写 1，界面上写明「份数按每份记」。
  - 上一版的食堂用量是按别的份数记的，保存前挡住，请师傅先逐行换成一份的量，再把份数改成 1。
- API 不拒绝按别的份数记的旧数据，也不改写旧修订。

### 读接口和旧修订

- `GET /recipes/:id`、`GET /recipes/:id/revisions/:v` 原样返回保存时的修订文档：
  - 格式 3 的修订带上面的字段，没有条目时不带 `unknowns`。
  - 旧修订（一行一个 `amount`）不改写（ADR-0009）。回归测试用改动前代码写出的修订，逐字节比对读接口返回（`tests/fixtures/legacy-revisions.json`）。
- 已有菜谱补成格式 3，只会存成新修订号，旧修订号内容不变（K6）。
- 当前关系表 `recipe_ingredients` 的 `amount_*` 列只是投影，修订文档才是全文：
  - 格式 3 的行，`amount_*` 列放食堂用量：有数为 `exact`，`to-taste` 为 `to_taste`，没有为 `unknown`。
  - `amount_raw` 放原方原话。

### 导入器和收藏审核

`scripts/import-video-candidate.mjs`（`apps/api/video-candidate.mjs`）产出格式 3 候选：

- 用量：
  - `stated` 的原话，只在单位能无歧义对上时写 `originalQty`。可对上的有克/g、千克/公斤/kg、斤（×500 g）、两（×50 g）、毫升/ml、升/L、个/只。
  - 片、根、段、勺等只留 `originalAmount`。
  - `stated_imprecise` 只留原话；`not_stated` 两个都不写。
  - 绝不写 `qty`、`qtySource`。服务端也拒绝带食堂用量的候选：400 `INVALID_CANDIDATE`。
- 「没说清」：
  - 候选里每条可以是纯文字（旧解析，没有类别），也可以是 `{text, kind?, action?}`。
  - 整道菜的 `unresolved[]` 不带位置；食材的 `uncertainty`（可为一条或数组）带 `ingredientRowId`；步骤的 `unknowns[]` 带 `stepId`（K1）。
  - 给了类别就原样存，没给就空着（K2）。
  - 平铺的 `unresolved` 字符串照旧保留，给收件箱计数和旧读者用。
  - 导入结果多一个 `unknownCount`。
- 存为菜谱：`POST /favorites/candidates/:id/review` 原样把候选菜谱存成第 1 版，所以 `unknowns`、原方字段都带过去（K4）。旧的单一用量候选仍存成旧格式，`unresolved` 照旧在来源证据里。

### 标准食材

`contracts/standard-ingredient.schema.json` 加两个出处：

- `yieldSource`：净料率的出处，有它就必须有 `yield`。
- `pcsToGramSource`：每个多少克的出处，有它就必须有 `pcsToGram`。

形状同 `qtySource`。旧食材修订不变。

### 给 CanteenOS Worker（#181、#174）的对照

| 知识库（格式 3 修订） | dish-v3 / ingredient-v3 | 转换 |
|---|---|---|
| `ingredients[].originalAmount` | `components[].originalAmount` | 原样 |
| `ingredients[].originalQty` | `components[].originalQty` | `value` 字符串转数字 |
| `ingredients[].qty` | `components[].qty` | `value` 字符串转数字 |
| `ingredients[].qtySource` | `components[].qtySource` | `by` 一律写 `"chef"`，真名不出知识库 |
| `kitchenPrep.leadTime` | `prep.leadTime` | `value` 转数字 |
| `unknowns[].kind` / `action` | `unknowns[].kind` / `action` | 原样 |
| `unknowns[].stepId` / `ingredientRowId` | `stepIndex` / `componentIndex` | 行 ID 换成数组位置 |
| `unknowns[].text` | 无 | 不发布（ADR-0010） |
| `ingredients[].prepCut` | `components[].prepCut` | 按该版食材行原样固定，格式 1、2、3 均适用 |
| 标准食材 `yieldSource` / `pcsToGramSource` | ingredient-v3 同名字段 | `by` 写 `"chef"` |

注意：

- 位置和类别都相同的几条，固定时合成一条（dish-v3 `uniqueItems`）。
- 没有 `kind` 的条目还没分类。怎么处理由 #174 定；建议拒绝固定，等 #184 分完类再固定。
- 旧格式修订没有这些字段，Worker 照旧处理。

### 迁移

格式 3 本身不需要新迁移：新字段都在修订文档（JSON）里，旧库打开后不改任何行。厨房目录迁移 007（05）把 `schemaVersion` 升到 7，附译迁移 008、009 升到 9，见下节。

## 英乌附译（ADR-0013 §3、§6，迁移 008、009）

模块说明见 [菜谱内容的英乌译文](../../../docs/modules/recipe-locales.md)。定位沿用 05 的共享定位器 `apps/api/kitchen-locator.mjs`：对象为菜谱修订、候选（ID + 摘要）或标准食材修订；目标为整道菜、食材行、步骤或标准食材记录本身；字段为 `title` `description` `name` `preparation` `original` `kitchenPrep.note` `kitchenPrep.size` `text`；指纹为 `fieldFingerprint(源文)`。定位器里的 `rawText` 是来源证据，不盘点、不附译，写入会被拒绝。

- 迁移 008 新增 `content_translation_batches` 和只增不改的 `content_translations`，接在 05 的 007 之后。迁移 009 给批次表加 `revises`：这一批是不是更正、更正哪个作业，首次写入时记下，之后不能改；之前写的批次为空，仍是普通批次，行和回执都不动。`schemaVersion` 为 9。备份清单计入这两张表。
- 附译只在显式请求时返回：读接口加 `translations=1`（其他值 400）。Worker 只在页面的显示类读取上替调用方加；固定器读取不带，所以附译不进入快照哈希。`POST/PUT /recipes`、候选审核等写入响应不带附译，回执逐字节原样重放。
- 带 `translations=1` 的读接口：`GET /recipes`（每项 `translations.title`）、`GET /recipes/:id`、`GET /recipes/:id/revisions/:v`、`GET /favorites/items`（`candidateSummary.translations.title`）、`GET /favorites/candidates/:id`、`GET /ingredients/:id`、`GET /ingredients/:id/revisions/:v`。形状 `{title?, description?: {en?|uk?: {text, origin:'machine'}}, ingredients?: {<行ID>: {<字段>: …}}, steps?: {<步骤ID>: {text: …}}, record?: {name: …}}`，`record` 只出现在标准食材上。只列文档本身缺的语言、且指纹与当前源文相同的机器译文。菜谱修订只借本修订、同一谱系更早的修订和所存自的候选，从不借更新的版本；标准食材只用确切版本自己的译文；行内名称以外的字段从其他修订借用时，还要求那一版该行的名称源文相同。同一落点有多条时取最近的修订，再取最后写入的一行（SQLite 的写入顺序，同一毫秒写入的两行也不会乱序）；写入只会在被替换的文字之上追加更高的修订，所以同一落点最后写入的就是最高修订。读取、搜索和写入判断都用这一个顺序。没有时不带这个键。
- 搜索：`GET /recipes?q=` 匹配标题和食材名的各语言原文，以及页面实际显示的那条机器译文（文档缺该语言、指纹仍相同、按上面的优先级选出）。人工值会遮住机器词，以最新更正为准。`GET /favorites/items?q=` 匹配最新候选的标题译文，带 `scope` 时匹配全部已译字段。`scope=visible` 只匹配受限视图看得到的字段：菜名、说明、行名、预处理、用量原话、厨房备注和尺寸、步骤，以及这些字段的译文；不含 `rawText`、未说清和来源证据。Worker 把采购的 `scope=recipe` 改成 `visible`。各语言都按 Unicode 折叠大小写。
- `GET /translations/inventory?scope=missing|all&revision=<菜谱ID@版本>&ingredient=<标准食材ID@版本>`（每种最多 200 个）：当前可见的最新候选、未归档菜谱的当前版、标准食材的当前版，加上点名的历史版本（`pinned: true`）。历史版本按确切修订读取，不从当前版补；知识库里没有的点名修订列在 `missing: [{kind, id, version}]`，其余对象照常列出。每个字段含 `target`、`field`、`source`、`context`（行名）、`sourceHash` 和每种语言的 `document | machine | missing | not_needed`。
- `POST /translations`：需 `X-KB-Client: agent`（否则 403 `AGENT_CLIENT_REQUIRED`）和 `Idempotency-Key`。请求 `{job:{id,batch,generator,revises?}, entries:[{subject:{kind:'candidate'|'recipe'|'ingredient',id,version}, target:{kind:'dish'|'ingredient'|'step'|'record',id}, field, lang, sourceHash, text}]}`，每批 1–500 条；标准食材只接受 `record` 目标的 `name`，任何对象都不接受 `rawText`。逐条返回 `written`、`unchanged`（附 `by`）、`stale`、`protected`、`not_needed`、`rejected`（附 `reasons`）、`conflict`（附 `by`）、`filled`（附 `by: {job, batch}`）、`superseded`（附 `by`）、`not_in_batch`、`missing_subject`、`missing_target`。同一批次换生成方式返回 409 `BATCH_GENERATOR_MISMATCH`，同一批次前后是否为更正、更正哪个作业不一致返回 409 `BATCH_REVISES_MISMATCH`，已停用批次返回 409 `BATCH_DISABLED`。
  - **补缺只补写入时仍缺的位置。** 逐条判断顺序：同键回执原样重放 → 源文 `stale` → 文档自有 `protected` → 核对 `rejected` → 本作业在该落点已有有效行时 `unchanged` 或 `conflict`，`by` 是本作业里持有那行的批次（有本批自己的行时取它）→ 读者此刻在该落点已看到机器译文（直接写给这一修订，或从更早修订、所存自的候选借来）时 `filled`，不写，`by` 是显示那条译文的作业和批次 → 否则 `written`。按写入时判断，不按收集时，所以收集后才补好的位置不会被迟到的答案改掉。本批次自己先写下的行（同一批分几次提交）不算别的批次。撤回让位置重新缺译后，新批次照常按各修订补上。
  - **明确更正**：`job.revises` 写原作业，自己的作业编号必须是 `<原作业>.r<n>`（否则 400）；原作业下要有同一批次编号，而且那一批本身不是更正（否则 409 `REVISED_BATCH_NOT_FOUND`）。`revises` 参与请求内容校验，并在批次首次写入时记下。名字、请求键和后缀本身都不构成更正。更正按每个落点和语言判断：
    - 原批在这个确切落点没有写过行（包括只是借给后一版的）：`not_in_batch`；
    - 在用的是别的批次的文字（另一作业、只是名字像更正的普通批次、借来的别批译文）：`filled`；
    - 在用的是同一原批编号更大的更正：`superseded`，迟到的低编号更正不会盖过新的；
    - 在用的是原批本身或编号更小的更正，或者原批已停用、这里确实缺译：`written`，只追加新行。
    - 不带 `revises` 的写入一律按补缺处理。
- `POST /translations/batches/:job/:batch/disable {reason}`：需 agent 客户端。停用后该批译文不再显示、不参与搜索，行仍保留备查。本机作业把英、乌写成 `<批次>.en`、`<批次>.uk` 两个批次，可以分别撤回。

