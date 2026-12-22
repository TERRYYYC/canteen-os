---
feature_ids: [team-meals, knowledge-base]
topics: [localization, recipe-content, translation, publishing]
doc_kind: module-contract
created: 2026-12-14
---

# 菜谱内容的英乌译文（厨房改版 06）

离线核对和生成独立修订副本的操作见[切配分工与译文](kitchen-prep.md#译文和视频来源)。

依据 [ADR-0013](../adr/0013-kitchen-data-and-weekly-cooking.md) §1–3、§6，以及 10 号工作树《知识库模块》中的「厨房改版的接入约定」。界面切到 English 或 Українська 后，以下内容按该语言显示：菜名、食材、处理说明、步骤、原方用量原话，以及绑定行的标准名。没有译文的地方照原文显示，并标出来。

译文只是附属记录，以下内容都不因译文改变：菜谱修订、候选、标准食材修订、固定菜谱文件、快照哈希、备料勾选键、已建采购单、已发布包。

## 存在哪里

| 对象 | 位置 | 说明 |
|---|---|---|
| 机器译文 | 知识库 `content_translations`（迁移 008，接在 05 的 007 之后，只增不改） | 一行记一处：对象、目标、字段、语言、源文指纹，带作业、批次和生成方式 |
| 批次 | `content_translation_batches` | 可以整批停用（`disabled_at` 只能写一次），行保留备查。英、乌分开成批 |
| 同版只读译文包 | 菜单仓库 `data/translations/<dishRef>.json`（[schema](../../schemas/translation-pack.schema.json)） | 绑定固定菜谱的 `snapshotHash`、菜谱 ID 和版本，每条带所译原文 |

定位用 05 的共享定位器 `services/knowledge-base/apps/api/kitchen-locator.mjs`：

- **对象**：菜谱修订（ID + 版本）、候选（ID + 摘要）、标准食材修订（ID + 版本）。
- **目标**：整道菜、食材行（行 ID）、步骤（步骤 ID），或标准食材记录本身。
- **字段**：`title`、`description`、`name`、`preparation`、`original`（原方用量原话）、`kitchenPrep.note`、`kitchenPrep.size`、`text`。定位器里的 `rawText`（记录的原片句）属于来源证据，受限角色看不到，所以不盘点、不发给译者、不附译、不写入，也不参与搜索。
- **指纹**：`fieldFingerprint(源文)`。源文按 zh → en → uk 取第一个非空值。只有含汉字的源文才需要翻译。

## 读取规则

1. 文档自己的英乌值优先（人填的，或来源不明的非空值），机器译文永不覆盖。
2. 其次是指纹与当前源文相同的机器译文。
   - 能借用的范围：菜谱可以借本修订、同一谱系更早的修订和所存自的候选，不借更新的版本、别名或同名行。标准名只用确切版本自己的译文；某一版还没有译文时，显示记录的名称，不借更早版本的译文。
   - 行内名称以外的字段从别的修订借用时，还要求那一版这一行的名称没变。例如「两根」换到另一种食材，就不沿用旧译文。
   - 同一处有多条时，取最近的修订，再取最后写入的一行（按 SQLite 的写入顺序，同一毫秒也不乱）。更正只会追加在被替换的文字之上，所以同一处最后写入的就是最高修订；读取、搜索和写入判断用同一个顺序。
3. 都没有时显示原文，英乌页面给这段文字加 `lang="zh-Hans"`、虚下划线和「尚未翻译」提示。

附译只在显式请求时返回（`translations=1`）。Worker 为显示和生成译文包单独读取附译，调用方自己不能加这个参数。固定菜谱与食材的原始读取不带它，所以附译永远进不了快照哈希。写入响应不带附译，回执逐字节原样重放。编辑器只把附译当灰字提示。人点「采用 AI 译文」时再核对一次当前源文和行名，通过才写进新修订。同一标签页离开编辑器再回来时，未保存的输入保留，但要重新读到同一版本的附译后才显示提示，已撤回的提示不会再出现，也不能采用。

主厨或管理员首次排入带有菜谱切法的新版本时，系统尝试把这道菜已核对的同版附译另存为 `data/translations/<dishRef>.json`，与新固定文件一同提交。核对依据包括菜谱修订、标准食材修订、原文和快照。既有译文包、历史菜单和重复请求不受影响。缺译、读取超时或附译写入失败时仍保留原版。发布前可在「英乌译文」检查并单独写入译文包，访客只读已发布版本。

页面在英乌界面退回原文时都会标出缺译，包括菜单、备料（含备注）、采购行和详情、已存清单。复制给菜贩和复制完整记录是纯文本，在退回中文的条目后加「(not translated)」或「(не перекладено)」。

## 显示位置

| 页面 | 显示 | 译文来源 |
|---|---|---|
| 菜谱、候选、编辑器、历史版本 | 本菜行名 | 修订或候选的行译文 |
| 备料、采购，已绑定行 | 固定的标准名（`ingredientRef` 指向的记录），各行保留自己的用量、切法和用途 | 记录里 `canonicalIngredientId` + `canonicalIngredientVersion` 对应那一版的 `record.name` 译文 |
| 备料、采购，未绑定行 | 该行固定的名称 | 固定菜谱版本的行译文。有行 ID 按行 ID 取；旧快照没有行 ID 时，只在同一快照内按位置并核对原文 |

两行原文都叫「生姜」时，一行绑定、一行未绑定，也互不借译。采购照原规则归并：绑定行按身份归并，未绑定的同名行单列。

## 接口

知识库（只听本机），详见 [API 合同](../../services/knowledge-base/docs/API-CONTRACT.md#英乌附译adr-0013-36迁移-008)：

- 带 `translations=1` 的读取：`GET /recipes`、`/recipes/:id`、`/recipes/:id/revisions/:v`、`/favorites/items`、`/favorites/candidates/:id`、`/ingredients/:id`、`/ingredients/:id/revisions/:v`。
- 搜索：菜谱库按标题和食材名匹配；待整理按标题匹配，带 `scope` 时按全部已译字段匹配。匹配页面实际显示的那条译文：人工值会遮住机器词，以最新更正为准；各语言都不分大小写。
- `GET /translations/inventory?scope=…&revision=<ID@v>&ingredient=<ID@v>`：盘点当前可见对象，以及点名的历史修订。知识库里没有的修订逐项列在 `missing`，其余对象照常盘点。可见的候选是每条来源的最新一个：先按时间，同一毫秒建的两个按写入顺序；先取最新再判状态。这条规则与厨房目录、收藏列表共用一处定义（`candidate-order.mjs`），和 05 的选择一致，旧候选上的译文不会遮住新候选的缺项。
- `POST /translations`：只接受本机作业，即 `X-KB-Client: agent` 加 `Idempotency-Key`，逐条判定。
- `POST /translations/batches/:job/:batch/disable {reason}`：整批停用。

Worker：

- 采购等受限角色的菜谱响应，食材行和步骤逐字段放行，不含 `rawText`。用量出处 `qtySource` 按固定器的方式只写 chef，不显示具体姓名。保存时，`rawText` 和没改动的出处都从原修订补回。附译按已知形状放行。采购的候选搜索（`scope=recipe`）由 Worker 改成知识库的 `visible` 范围，只匹配采购能看到的字段及其译文。
- `GET /translation-packs?revision=<sha>&dish=<dishRef>…`（师傅、采购、管理员）：按每道固定菜谱自己的菜谱 ID 和版本、以及绑定行的标准食材确切修订，从知识库现算译文包。每条都按同一提交的固定菜谱和固定食材文件核对，所以不会带出固定文件里没有的内容，例如绑定行的本菜行名。
- `GET /translation-packs/status`：哪些固定菜谱的译文包与已存的不同。
- `GET /translation-packs/subjects`（师傅、管理员）：列出固定菜品和已存清单用到的菜谱修订与标准食材修订。已存清单按 `basis.sourceRevision` 和餐次读取当时的菜，包括以前的基准和各行的 `snapshotRefs`、旧格式的 `ingredientRef`。读不到的快照列为缺项，不用当前文件补。
- `POST /translation-packs {}`：一次提交写入变化的译文包，固定菜谱文件不动。

core 的 `matchingEntries` 要求译文包的 dishRef、快照、菜谱 ID 和版本都与菜品一致，否则一条也不用。

发布：`build-data.mjs --target team-meals` 从同一提交读取译文包，只把计划里菜品的吻合条目写进 `team-meals/<计划>.json`。`build.json` 的 `translationPacks` 记下每道菜所用译文包文件的 Git blob。旧发布保留自己的包，后来的译文和撤回都不改动它。访客页只读发布资料。

## 本机作业

```sh
node services/knowledge-base/scripts/translate-content.mjs collect --kb http://127.0.0.1:4391 --job-dir <仓外目录> \
  [--worker http://127.0.0.1:8787 --token-file <师傅或管理员令牌文件>] [--revision <菜谱ID@版本> …] [--ingredient <标准食材ID@版本> …] [--batch-size 80]
# AI 按 batches/NNNN.request.json 写 batches/NNNN.response.json，或：
node services/knowledge-base/scripts/translate-content.mjs translate --job-dir <目录> --command "<读请求、写响应的本机程序>"
node services/knowledge-base/scripts/translate-content.mjs apply  --kb http://127.0.0.1:4391 --job-dir <目录>
node services/knowledge-base/scripts/translate-content.mjs report --kb http://127.0.0.1:4391 --job-dir <目录>
```

- **`collect`**：加 `--worker` 时先向 Worker 要历史任务，并保存到 `discovery.json`。当前菜谱删掉的行、后来改名的标准食材，也都有自己的旧任务。知识库里没有的修订逐项记下，其余照常收集。接着按「字段 + 原文 + 行名」合并相同文字。标准食材自己的名称单独成为单元，请求里标 `target: "record"`，并且单独成批，不和菜谱行混在一批，所以默认批量下也能分开撤回。请求文件只有业务文字、翻译规则和仍缺的语言。
- **`apply`**：先在本地核对：
  - 数值与单位成对，区间作为一个整体单元；
  - 配比按完整、带符号的数值双向核对：原文的配比缺了，或者译文多出原文没有的配比，都会被拒。译文里的「to」「до」数字对按上下文判断：前后有配比词（ratio of、by weight、у співвідношенні、за вагою）就是配比，不管后面跟什么；前有 from、від 或后跟单位（cups、°C）就是区间；其余说不清的数字对，只在原文给出同一区间时按区间放行。原文区间按用量规则读取，包括分数（「1/2至3/4」可译成「0.5 to 0.75」）。「一比一」这类中文数字配比可以译成 1:1，也可以用文字表达；
  - 百分号、比例和公制单位；
  - 可核实的换算（斤、两）；
  - 否定和不确定性。

  通过后经知识库写入，知识库会再核一次。英、乌写成 `<批次>.en`、`<批次>.uk` 两个批次。

  知识库在写入那一刻再判断每个位置是否还缺译：页面此刻已经显示机器译文的位置（别的批次直接补好的，或从更早修订借来的），原样保留，回执记为 `filled` 并写明是哪个作业、哪个批次。所以收集之后才补好的位置，不会被迟到的答案改掉。apply 把这些条目记进 `batches/NNNN.applied.json` 的 `filled`，`report` 也逐条列出。同一批自己分几次提交时，先写下的行不算别的批次；撤回让位置重新缺译后，新批次照常按各修订补上。

  已应用的响应若被修改，作为修订作业 `<作业>.r<n>` 只写改了的文字，而且只写到这一批当初实际写入过的位置和语言。修订请求带 `revises: <作业>`，知识库在批次首次写入时记下这层关系，按每个位置判断：原批在这个确切位置没写过（包括只是借给后一版的），记为 `not_in_batch`；在用的是别的批次的文字，记为 `filled`；在用的是同一原批编号更大的修订，记为 `superseded`，所以迟到的低编号修订盖不过新的。只有在用的是原批或编号更小的修订、或原批已停用且这里确实缺译时，才追加新行。名字像修订的普通批次不算修订；迁移 009 之前写的批次一律按普通批次处理。
- **本批的位置**：apply 只把本批自己写下的位置记进 `placed`，修订也只发往这些位置。别的批次已显示的（`filled`）、同一作业别批已有同样或不同译文的（`unchanged`、`conflict`，回执的 `by` 写明是哪一批）、更新的修订已占的（`superseded`）、原批没写过的（`not_in_batch`），都原样保留，记进 `NNNN.applied.json` 的 `kept`，`report` 逐条列出。
- **续跑**：每一步都可以重跑。每次 apply 先写下记录（含所用的回答本身和写入后的 `placed`），再存已应用的回答，最后更新 `state.json`。中途停下时，下次 apply 对每一批都先按记录补完 `state.json`（回答文件被移走也照样补完；旧版写的记录里没有回答，就到已应用的回答和当前回答文件里找哈希相同的那份），不重发、不重算，记录不会被空统计覆盖；然后才拿当前回答和已应用的比较：相同就跳过，不同就作为下一次修订写入。比如停下后把回答放回旧版，旧词会作为新的修订写回，作业、回答和知识库重新一致。作业目录必须在仓库外。
- **`report`**：写 `coverage.json` 与 `coverage.md`，并列出读不到的快照和知识库里没有的修订。

## 验证

```sh
npm --prefix services/knowledge-base test        # 含 content-translations、translation-checks、translate-content
npm --prefix packages/core test                  # 含 translation-pack
npm --prefix packages/worker test                # 含 translation-packs、translation-boundaries
KB_SOURCE_ROOT=$PWD/services/knowledge-base node --test packages/worker/test/translation-boundaries.test.mjs   # 接真实知识库的固定哈希验例
pnpm -C packages/web test                        # 含 recipe-locales、recipe-locales-pages、knowledge-locale-hints
npm --prefix packages/core run check:types        # types.ts 与 schemas/ 一致
```

## 已知限制

- 新导入、新存或编辑过的内容，要再跑一次作业才有机器译文；在此之前页面会标出缺译。
- 撤回以批次为单位。标准名和菜谱行已经分批；同一批里的多道菜要分开撤回时，作业得用较小的批量。
- 同一标签页已有会话时，打开另一身份的链接不会换人；要等原会话结束（退出或链接失效）后才会换。会话一结束，页面会清掉译文和目录缓存。
- 标准食材目录页（05）的名称暂时不显示机器译文。备料和采购里的标准名已经按上表显示。
- 「视频里没说清」的原话（`unknowns[].text`）只给师傅和管理员看，本次不译。技法词表沿用 Git `data/techniques.json` 的三语名称。
- 访客页要看到新译文，需要先写入译文包再发布。
