---
name: spoken-shopping-reference
description: >
  Use when: 师傅要为某一份已保存的采购清单口述或填写「这次」的参考量——设定、清除或撤销上一次——并先看预览再保存；或者要把一份清单导出成可填写的录入表。
  Not for: 改菜谱原方、备料净料、预计采购或购买状态；录音、云端转写；给供应商的订单文案；新建清单或改清单范围；把录入表交给整份清单的保存接口。
  Output: 带行标识的录入表（JSON 或 CSV）、只读的预览读回（范围、每一项的前后值、待补与歧义）、经 Worker 条件写入的确认回执，以及重开可核对的已存参考量。
---

# 口述 → 本单参考量

[ADR-0013 §4](../../../docs/adr/0013-kitchen-data-and-weekly-cooking.md) 的执行契约。一个参考量只属于一份清单的一行，是师傅这次说的或填的确定数值，和原方、备料、预计采购、购买判断各自独立。字段、路由和判定顺序见[本单参考量合同](../../../docs/modules/shopping-reference.md)；工作文件见 [references/contract.md](references/contract.md)。

## 0. 先确认边界

- 只对**已保存**的清单做。清单有未保存的修改时先让师傅保存，再回来口述。
- 参考量是**一整行**的一个数。一行合并了几餐，就问清楚再写：师傅确认整行才写，不替师傅分摊到某一餐。
- 只改参考量。「已经买了」「改成待买」是购买状态，走采购页原有的判断按钮；「每份净料 80 克」是菜谱用量；「片子里是 5 斤」是原方。预览会把这些念出来并说明不改，不要替师傅另找入口写进去。
- 不接录音和云端转写。拿到的是转写文本或师傅直接填的表；原话只用于这一次预览，不写进清单、日志、上传资料或给供应商的文案。预览文件里带着听到的句子，留在本机，不提交、不外发。
- 一份清单两个身份各写各的：不替 05 归并标准食材，不替 06 翻译。行标识、快照和基准原样使用。
- 令牌只放环境变量 `CANTEENOS_TOKEN`，是有权编辑这份清单的身份。不读浏览器、不读配置文件、不写进命令行和任何输出。服务地址用 `--api-base` 或 `CANTEENOS_API_BASE`；日常和验收用的服务、清单、数据一律不碰，只在指定的隔离副本上做。

## 1. 导出录入表

```bash
node skills/spoken-shopping-reference/scripts/reference.mjs template --list <清单编号> --out <工作目录>/录入表.json
node skills/spoken-shopping-reference/scripts/reference.mjs template --list <清单编号> --out <工作目录>/录入表.csv
```

- 表由服务端从**现在保存的清单**切出：`format`、`listId`、`shoppingListVersion`、`expectedBlobSha`、`basis`、`requestId:null`，每行有 `row`（阅读用的序号）、`dish`、`label`、`original`（原方，只读）、`ingredientRef`、`snapshotRefs`，以及三个可填的格：`operation` 和 `quantity`。
- CSV 的列是 `原单序号, 菜谱, 食材, 本次参考数值, 单位, 操作, 原方（只读）, 清单行标识（只读）, 快照（只读）`。只有「本次参考数值」「单位」「操作」三列可填。
- 这是输入草稿，不是清单。**禁止**把它交给 `POST /shopping-list/:id`。这一步只读。

## 2. 听写或填写

两条路都走到同一张表上，可以一起用：

- **口述**：把转写文本原样交给预览，例如「这次午餐羊腩参考三公斤」「清除羊腩本次参考量」。不改写、不替师傅补单位。
- **手填**：在录入表副本里只动三列。设定写数值、规范单位（`g kg ml l pcs pack tbsp tsp pinch`）和 `set`；清除写 `clear`，数值和单位留空；其余行保持 `keep`。空白不等于零。复制或排序不改变身份，匹配用清单编号、完整基准、行标识和快照集合。
- CSV 由 core 的 `mergeReferenceCsv` 按行标识和快照放回服务端新切的表；JSON 表同理（`mergeSheet`）。菜名、食材名、原方这些阅读列一律以服务端为准。行被拆分或合并、缺行、多行，都在这里停下并说明，不按行号或名字猜。
- 录入表导出时的范围必须还是清单现在的范围。清单在那之后扩大或缩小过，就停下并说明前后范围，重新导出；不悄悄换到新范围。同一范围下清单保存过不拦：行按标识还对得上，预览按现在的清单裁决。
- CSV 不带清单信息。导出 CSV 时同时写出同名 `.json` 原件，两者放在一起用；导入 CSV 时清单编号、范围和基准取自原件，没有原件或不是同一次导出的都停下。

## 3. 预览（只读）

```bash
node skills/spoken-shopping-reference/scripts/reference.mjs preview --list <清单编号> --transcript "<原话>" --out <工作目录>/预览.json
node skills/spoken-shopping-reference/scripts/reference.mjs preview --list <清单编号> --sheet <填好的录入表> --out <工作目录>/预览.json
node skills/spoken-shopping-reference/scripts/reference.mjs preview --list <清单编号> --transcript "<原话>" --whole-row <行号> --out <工作目录>/预览.json
```

- 服务端裁决，这里不判读任何一句话。命令把裁决念出来：范围、将保存的每一项（原值 → 新值）、待补的行和原因、只是记下的话，以及「只改这 N 项，其他 M 项不动」。
- `ready` 才可以确认。待补的常见原因：缺单位（「羊腩 3」不默认公斤）、同名多行（列出菜名请师傅选）、单位要换算（三斤 → 建议 1.5 千克，确认后才采用）、范围不在清单里、一行被说了两次。「适量」、负数、百分比不作确定数值。
- **一行合并了多餐，口述只说其中一餐**（同一食材午餐和晚餐都用到，师傅说「这次午餐…」）：预览把这一行的来源展开（哪一餐是说到的、哪几餐没说到）并停下，不分摊。把来源念给师傅听：
  - 师傅确认这个数作用于整行 → 加 `--whole-row <行号>` 重新预览。命令把听到的那个数作为这一行的手填值交回服务端裁决，保存的正是听到的数（要换算的单位则是师傅确认的建议值）。
  - 师傅只想改其中一餐 → 换一份范围更窄的已存清单再口述；不要把数拆开写到这一行上。
  - 清除遵守同一条规则：「清除午餐羊腩本次参考量」在合并行上同样先停下。
- 每次预览是一个内容，生成一个新的请求编号，和预览摘要一起存进预览文件。**到这一步为止零写入。** 念给师傅听，等师傅说可以。

## 4. 确认（唯一的写入）

```bash
node skills/spoken-shopping-reference/scripts/reference.mjs confirm --list <清单编号> --preview <工作目录>/预览.json --yes
```

- 只发预览里 `ready` 的行，每行只有 `ingredientRef`、`snapshotRefs`、`operation`、`quantity`；带着 `listId`、`shoppingListVersion`、`expectedBlobSha`、`basis`、`requestId`、`previewDigest`，锁是表切出时的那个 `expectedBlobSha`。
- 预览没就绪不加 `--yes`，命令会拒绝并列出还差什么。
- **重试沿用同一个预览文件**：请求编号不变，服务端先按原请求编号查证，已保存的答 `replayed`，不会写第二次，也不会把一次成功报成冲突。换了内容就重新预览，得到新的编号；同一个编号配别的内容会被拒（`request_mismatch`）。
- 被拒时命令说出差异并退出：`stale_template` 清单更新过、`row_changed` 行被拆并、`request_mismatch` 编号用过别的内容、`conflict` 锁被别人先保存占了、`reference_stale` 换了资料版本不沿用、401/403 没有权限。这些情况下**没有写入**。按提示重新导出模板、重做预览，不要改预览文件硬发。

## 5. 重开核对与撤销

```bash
node skills/spoken-shopping-reference/scripts/reference.mjs show --list <清单编号>
```

- `show` 只读，念出清单里现在保存着的参考量、是第几次写入，以及哪些行没有。
- 撤销就是一次清除：「清掉刚才羊腩的本次参考量」「清除羊腩本次参考量」，或把那一行填成 `clear`，走同样的预览和确认。修订号继续加一，清单里留下「已清除」和这次请求的编号；购买状态和其它行不动。
- 换了资料版本或清单范围后，参考量不沿用：采购页会点名这些行，师傅重新口述或填写。

## 完成证据

1. 导出的录入表：清单编号、切表时的 blob、行数；只读。
2. 预览读回的全文和预览文件：范围、每一项的前后值、待补项、展开的来源、「只改这 N 项，其他 M 项不动」；此时尚未写入。
3. 确认回执：提交号、保存后的 blob、`replayed` 与否；重试时同一个请求编号且没有第二次写入。
4. 重开核对（`show`）和撤销（清除的预览、确认、再核对）。
5. 没做和没验证的列明：麦克风、方言与噪音识别、云端转写、桌面版里的实际操作各自的状态，不拿命令行通过代替。
