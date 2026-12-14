---
feature_ids: [team-meals, knowledge-base]
topics: [localization, recipe-content, translation, publishing]
doc_kind: module-contract
created: 2026-12-14
---

# 菜谱内容的英乌译文（厨房改版 06）

依据 [ADR-0013](../adr/0013-kitchen-data-and-weekly-cooking.md) §1–3。界面切到 English 或 Українська 后，菜名、食材、处理说明、步骤和原方用量原话都按该语言显示；没有译文的地方照原文显示并标出。译文只是附属记录：菜谱修订、候选、固定菜谱文件、快照哈希、备料勾选键和已建采购单都不因译文改变。

## 存在哪里

| 对象 | 位置 | 说明 |
|---|---|---|
| 机器译文 | 知识库 `content_translations`（迁移 007，只增不改） | 一行一个「对象 + 修订或候选摘要 + 行或步骤 ID + 字段 + 源文指纹 + 语言」，带作业、批次和生成方式 |
| 批次 | `content_translation_batches` | 可整批停用（`disabled_at` 只能写一次），行保留备查 |
| 同版只读译文包 | 菜单仓库 `data/translations/<dishRef>.json`（[schema](../../schemas/translation-pack.schema.json)） | 绑定固定菜谱的 `snapshotHash`，每条带所译中文 |

字段：`title` `description`，食材行的 `name` `preparation` `amount`（旧格式 `amount.raw` 或格式 3 `originalAmount`）`kitchenNote` `size`，步骤 `text`。源文是中文；不含汉字的文字（如「1.5 g」）不需要翻译。用量和处理说明的指纹包含所属食材名，食材改名后相关译文失效。

## 读取规则

1. 文档自己的英乌值优先（人填的，或来源不明的非空值），机器译文永不覆盖它。
2. 其次是指纹与当前源文相同的机器译文。修订只向本修订、同一菜谱更早的修订和它所存自的候选借用，从不借更新的版本。
3. 都没有时按原链回退，页面在英乌界面给该段文字加 `lang="zh-Hans"`、虚下划线和「尚未翻译」提示。

知识库读接口把机器译文放在文档旁边的 `translations` 字段里，没有译文时不带这个键（旧修订响应逐字节不变）。编辑器只把它当灰字提示，人点「采用 AI 译文」后才写进新修订。

## 接口

知识库（只听本机）：

- `GET /api/v1/recipes`、`/recipes/:id`、`/recipes/:id/revisions/:v`、`/favorites/items`（`candidateSummary.translations`）、`/favorites/candidates/:id` 及保存响应带 `translations`。
- 搜索：菜谱库按标题和食材名，待整理按标题（带 `scope` 时按全部已译字段）也匹配机器译文；乌语大小写不敏感。
- `GET /api/v1/translations/inventory?scope=missing|all&revision=<id>@<v>`：本机作业用的字段盘点，只含业务文字，不含来源、媒体、原话和审核记录。
- `POST /api/v1/translations`：只接受 `X-KB-Client: agent` 与 `Idempotency-Key`。逐条判定 `written / unchanged / stale / protected / not_needed / rejected / conflict / missing_*`。同一请求键同内容原样重放，异内容 409。同一作业只把未停用批次里的译文算作已有答案：已停用的批次不再接受写入（409），可在新批次重新作答。
- `POST /api/v1/translations/batches/:job/:batch/disable {reason}`：整批停用。

Worker：

- 团队白名单投影按已知结构放行 `translations`（只放字符串译文和 `origin: machine`）。
- `GET /translation-packs?revision=<sha>&dish=<dishRef>…`（师傅、采购、管理员）：按每道固定菜谱自己的菜谱 ID 和版本，从知识库现算译文包，只保留中文与固定文件相同的条目。团队的菜单、备料、采购和旧采购单都用它，不写任何东西。
- `GET /translation-packs/status`：哪些固定菜谱的译文包与已存的不同。
- `POST /translation-packs {}`（师傅、管理员，本机采购同排菜权限）：一次提交写入变化的译文包，固定菜谱文件不动；写入后作为普通改动出现在发布页的待发布列表。

发布：`build-data.mjs --target team-meals` 从同一提交读取译文包，逐条核对后只把计划里菜品的吻合条目写进 `team-meals/<计划>.json` 的 `translations`；不吻合的条目报 `translation-mismatch` 警告，坏包报 `translation-invalid`，都不阻止发布。访客页只读这份发布资料，不访问知识库。

## 页面

菜单、菜品详情、备料（「要准备的」清单与详情卡）、采购表与「来源与数量参考」、复制给菜贩和复制完整记录、菜谱库、待整理及其展开、排菜（已排固定菜的名称与选菜）都按同一规则显示。原方用量原话按「菜品 + 行序号」取同版译文；数值比较仍用记录的中文，所以「80克」译成「80 g」后与结构化数值相同就只显示一次。发布页有「英乌译文」一栏，显示有几道固定菜谱有新译文，并可写入。

## 本机作业

```sh
node services/knowledge-base/scripts/translate-content.mjs collect --kb http://127.0.0.1:4391 --job-dir <仓外目录> [--job <编号>] [--batch-size 80] [--revision <菜谱ID@版本> …]
# AI 按 batches/NNNN.request.json 写 batches/NNNN.response.json，或：
node services/knowledge-base/scripts/translate-content.mjs translate --job-dir <目录> --command "<读请求、写响应的本机程序>"
node services/knowledge-base/scripts/translate-content.mjs apply  --kb http://127.0.0.1:4391 --job-dir <目录>
node services/knowledge-base/scripts/translate-content.mjs report --kb http://127.0.0.1:4391 --job-dir <目录>
```

`collect` 按「字段 + 原文 + 上下文」合并相同文字，请求文件只有业务文字、翻译规则和每个单元仍缺的语言（`need`）；每批的写回位置另存 `NNNN.units.json`，之后再盘点不改变它。`apply` 先本地核对数字、小数、区间、比例、百分号、公制单位、否定和不确定性，再经知识库写入；知识库再核一次并拒绝过期源文和人工已填的字段。被拒的条目下次 `collect` 重新出题，只问仍缺的语言。已应用批次的响应若被修改，作为修订作业 `<作业>.r<n>` 只写变化的文字，页面读取较新的一条，旧行保留。每一步都可重跑，已完成的批次不重复写。作业目录必须在仓库外。`report` 写 `coverage.json` 与 `coverage.md`，按对象类型、格式、字段和语言列出原有译文、机器译文、缺译与无需翻译的数量。

## 验证

```sh
npm --prefix services/knowledge-base test        # 含 tests/api/content-translations、tests/ops/translate-content
npm --prefix packages/core test                  # 含 translation-pack
npm --prefix packages/worker test                # 含 translation-packs
pnpm -C packages/web test                        # 含 recipe-locales（发布→读取→备料清单）
npm --prefix packages/core run check:types        # types.ts 与 schemas/ 一致（含 translation-pack）
```

## 已知限制

- 新导入、新存或编辑过的菜谱要再跑一次作业才有机器译文；页面在此之前标出缺译。
- 标准食材（05）的三语名称由标准食材修订提供；绑定了标准食材的行不借用行名译文。
- 「视频里没说清」的原话（`unknowns[].text`）只给师傅和管理员看，本次不译。
- 技法词表沿用 Git `data/techniques.json` 的三语名称。
- 访客页看到新译文需要先写入译文包并发布。
