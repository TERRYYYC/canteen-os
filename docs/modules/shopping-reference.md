---
feature_ids: [procurement]
topics: [shopping-list, dictation, schema, worker, skill]
doc_kind: module-contract
created: 2026-12-14
---

# 本单参考量（口述与手填）

依据 [ADR-0013 §4](../adr/0013-kitchen-data-and-weekly-cooking.md)、第 6 节「整行口述」（固定版本 `7951233240bc641845d35b2761e9fb4232b9a938`）和主帖的[口述样例](../../../verification/2026-12-14/kitchen/dictation.md)。这是 07 的增量合同；公共入口 `current-contract.md` 由整合实现人统一收束，这里不改它。执行 Skill 见 [skills/spoken-shopping-reference](../../skills/spoken-shopping-reference/SKILL.md)。

一个参考量只属于**一份已保存清单的一行**，是师傅这次口述或填写的确定数值。它和原方、备料净料、预计采购、购买判断各自独立：不能靠它设置已买、改菜谱或替代系统估算；整单和分段的供应商复制都不带它。原话、录音、时间和录入方式都不保存。

## 数据

`ShoppingItem.reference?`，定义在 `schemas/shopping-list.schema.json#/$defs/ShoppingReference`，类型 `ShoppingReference`：

| 字段 | 含义 |
|---|---|
| `revision` | 这一行参考量的第几次写入，从 1 起每次加一 |
| `requestId` | 最后写下它的那次确认的幂等键；`^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$`。重试是否答已保存，看清单一级的 `referenceReceipts`，不看这一格 |
| `quantity?` | 确定数值，单位限于 `g kg ml l pcs pack tbsp tsp pinch`；不带表示这一行已清除 |

身份是 `listId + 完整基准（sourceRevision 与 selection）+ ingredientRef + snapshotRefs（v2）`。换基准或行被拆并后不沿用；同基准下改购买判断保留。v1 清单没有这个字段时照旧重开，v1 的行身份是 `ingredientRef` 单独一个。没有参考量的清单不带这个字段，读写和改动前一样。

`reconcileShoppingList` 在基准变化时丢掉保留行上的参考量，并在 `referencesCleared` 里逐行报告（`ingredientRef`、`snapshotRefs`、`quantity`）；输入不被修改。

`ShoppingList.referenceReceipts?`，定义在 `#/$defs/ShoppingReferenceReceipt`，类型 `ShoppingReferenceReceipt`：最近若干次确认各自原样带了什么，旧的在前，最多 100 条。每条是 `requestId`、`previewDigest`、`expectedBlobSha` 和 `changes`（每行只有确认带的四个字段，成员快照排好序）。

- 行上只留最后写下它的那次请求，所以回执属于清单，不属于行。同一行再编辑、清除或换基准之后，重试之前那次请求仍按这里记录的内容回答。
- 只由参考量确认写入，和它各行的改动同一次提交落盘。换基准时值不沿用，回执跟着清单走。
- 整份清单保存接口不从文档里收回执：文档不带就保留已存的，带了但和已存的不同是 `400 invalid_selection`，路径 `/referenceReceipts`；新建清单不能带。
- 没有确认过参考量的清单不带这个字段，读写和改动前一样。

## 模板（`shopping-reference-draft/1`）

`GET /shopping-list/:id/reference-template` → `{ok, commit, template}`。权限沿用清单：`chef`、`buyer`、`admin`。只读。

```json
{
  "format": "shopping-reference-draft/1", "listId": "<编号>", "shoppingListVersion": "1|2",
  "expectedBlobSha": "<现在保存的 blob>", "basis": {"sourceRevision": "<40 位>", "selection": []},
  "requestId": null,
  "items": [{ "row": 4, "dish": "<菜名>", "label": "<食材名>", "original": "<原方，只读，没录写 未录>",
              "ingredientRef": "<行标识>", "snapshotRefs": ["<成员快照>"], "operation": "keep", "quantity": null }]
}
```

`row`、`dish`、`label`、`original` 只是阅读辅助，永远不参与身份。可填的只有 `operation`（`keep|set|clear`）和 `quantity`（`set` 时必填）。CSV 导出九列：`原单序号, 菜谱, 食材, 本次参考数值, 单位, 操作, 原方（只读）, 清单行标识（只读）, 快照（只读）`，由 core 的 `referenceTemplateCsv` / `mergeReferenceCsv` 生成和合并，按行标识加快照对回去。模板是独立的输入草稿，禁止交给整份清单的保存接口。

## 预览（`shopping-reference-preview/1`）

`POST /shopping-list/:id/reference/preview`，请求 `{template, transcript?}`，`transcript` 最多 4000 字。→ `{ok, commit, preview, previewDigest}`。只读，不产生任何写入。

- 服务端从**现在保存的清单**重切一张表，客户端的模板只提供三个填列。模板的 `listId`、`shoppingListVersion`、`expectedBlobSha`、`basis` 必须和保存的一致，否则 `409 stale_template`；填过的行在保存的清单里找不到同一个行标识和快照集合，`409 row_changed`。
- `preview.ready` 为真当且仅当至少有一行改动且每一行都是 `ready`。`previewDigest` 是 `sha256(referencePreviewBinding(preview))`：清单、版本、blob、基准和所有 `ready` 行（行标识、排序后的快照、操作、数量、原值）的规范文本。绑定文本还盖住整份裁决：`ready` 本身和每一行的标识与状态。确认端按「整份就绪、逐行都是 `ready`」重建，所以有待补行的预览不能只确认其中就绪的部分。
- `changes[]`：`ingredientRef`（同名待选时为空串）、`snapshotRefs?`、`operation`、`quantity?`（确定且规范单位时才有）、`origin`（`dictation` 口述、`manual` 手填；只在预览里说明，不发送不保存）、`status`（`ready|needs-input|rejected`）、`reasons[]`、`before`（这一行现在保存的参考量或 `null`）、`row`、`dish`、`label`、`suggestion?`（要换算的单位给出的建议值）、`amount?`（听到了数值但还不能保存）、`candidates?`（同名多行）、`uses?`（口述的范围只盖住这一行的一部分时，展开这一行的全部来源）、`quote`（听到的那句）。
- `notes[]`：说了但不构成参考量改动的话，`{code, quote, ingredientRef?}`。

| 原因码 | 状态 | 含义 |
|---|---|---|
| `ambiguous-row` | needs-input | 清单里有两行都叫这个名字，列出候选请师傅选 |
| `unknown-ingredient` | needs-input | 清单里没有这一项 |
| `missing-unit` | needs-input | 「羊腩 3」缺单位，不默认公斤 |
| `unit-unconfirmed` | needs-input | 斤、两、勺、块这类要换算，给出 `suggestion`，确认后才采用 |
| `scope-mismatch` | needs-input | 说的日期、星期或餐次不在这份清单里，或不在这一行所用的餐次里（「周二」放不到这份清单上，要确认；其中的「二」不是数量） |
| `row-scope-wider` | needs-input | 这一行还用于别的餐次，而口述只说了其中一餐；参考量是整行一个数，不分摊，要确认作用整行 |
| `duplicate-target` | needs-input | 两个可保存的答案指向同一行，问留哪个，不后写覆盖 |
| `invalid-quantity` | rejected | 负数、百分比、零、没有数字 |
| `vague-amount` | rejected | 「适量」不是确定数值 |

| 记下的话 | 含义 |
|---|---|
| `keep` | 「萝卜先不改」：这一项不改，并撤回这次草稿里对它的请求 |
| `cancel` | 「这个不要改了」「算了」：取消未确认的修改，不动已存值 |
| `unchanged` | 和已保存的值相同 |
| `recipe-quantity` | 「每份净料 80 克」是菜谱用量 |
| `original-recipe` | 「片子里是 5 斤」是原方信息 |
| `purchase-status` | 「已经买了」是购买状态，另走采购判断入口，不自动打勾 |
| `missing-target` | 有数值，但没说是哪一行 |

一行既被口述又**被手填**时：手填是师傅对这一行的回答，它了结口述里本来就保存不了的请求（缺单位、要换算、同名、范围不合）；口述本身能保存的内容不会被手填覆盖，两个可保存的答案仍是 `duplicate-target`。手填本身不合法（数值或单位不对）时什么都不了结。

**跨餐合并行**（ADR-0013 第 6 节「整行口述」）。参考量作用于当前清单的一整行。一行合并了多餐（`referenceUses` 从清单保存时所依据的资料版本读出这一行在哪些日期、餐次、菜里用到），而口述只指其中一餐时：

- 预览把这一行拦下（`row-scope-wider`），并展开来源：`uses[]`，每项 `{date, mealType, dish, covered}`，`covered` 表示这一餐在口述里说到了；按日期、早午晚、菜名排好。设定的数值留在 `quantity`（要换算的单位留在 `suggestion`）。一餐都没对上时是 `scope-mismatch`，来源照样展开。
- **严禁自动分摊**：拦下的行不进 `ready`，确认没有可发的行；没有任何路径把一个数拆到某一餐。
- **确认作用整行**就是师傅把听到的那个数作为这一行的手填值：页面给「按整行采用（本次参考 3 千克）」（清除时「按整行清除」，要换算时写明是建议值），Skill 命令给 `--whole-row <行号>`。手填行连同原话再交服务端裁决，得到一条 `ready` 的手填改动，保存的正是听到的数；上面的「被手填」规则负责了结被拦下的口述。
- **另选范围更窄的已存单**：预览和页面都这样提示。只改其中一餐，换一份范围更窄的已存清单再口述，不在合并行上拆。
- 清除遵守同一条规则：「清除午餐羊腩本次参考量」在合并行上同样先停下，否则会把晚餐那部分一起去掉。
- 口述把这一行的每一餐都说了（「这次午餐和晚餐…」），或没有说餐次（「羊腩参考三公斤」），这一行就按整行处理，不展开来源。
- `uses` 只是说明：不进绑定文本、不进摘要，确认的行永远只有四个字段。来源里的菜名是服务端的阅读列，目前只有中文（随 06 的附译接入）。

## 确认（唯一的写入）

`POST /shopping-list/:id/reference`，请求头 `If-Match: <expectedBlobSha>`，可选 `Idempotency-Key: <requestId>`（给了就必须等于 `requestId`）。权限同清单。

```json
{
  "listId": "<编号>", "shoppingListVersion": "2", "expectedBlobSha": "<切表时的 blob>",
  "basis": {"sourceRevision": "<40 位>", "selection": []},
  "requestId": "<幂等键>", "previewDigest": "<预览给的 sha256>",
  "changes": [{"ingredientRef": "<行标识>", "snapshotRefs": ["<成员快照>"], "operation": "set", "quantity": {"value": 3, "unit": "kg"}}]
}
```

`changes` 只发有改动的行，每行只有这四个字段（`clear` 不带 `quantity`，v1 没有 `snapshotRefs`）；多出任何字段都是 `400 invalid_selection`。→ `{ok, commit, blobSha, unchanged, replayed, warnings}`，重放时另有响应头 `Idempotency-Replayed: true`。

判定顺序，每一步都在写入之前，并且在提交时对着同一个 head 再来一遍：

1. 形状：未知字段、版本、`expectedBlobSha`、`requestId`、`previewDigest`、基准、行 → `400 invalid_selection`（带路径）。
2. 锁和键：`If-Match` 必须等于 `expectedBlobSha`；`If-None-Match` 拒绝。
3. 读保存的清单；找不到 → `404 not_found`。
4. **请求键先于一切对清单的判断**：清单的 `referenceReceipts` 里有同一个 `requestId`，且预览摘要、`expectedBlobSha` 和各行都和记录的逐项相同 → 直接答 `replayed`，不再看基准、锁和这一行现在的样子，不写第二次。这一步在换基准和判断当前 blob 之前，所以同一行再编辑、清除或换基准之后重试，答的仍是已保存。
5. 同一个键配了别的摘要、别的 blob、别的值、别的操作或别的行 → `409 request_mismatch`。行上还留着这个键、清单里却没有它的回执（旧数据或已被挤出的记录）→ 同样拒绝，不当成新请求。
6. 新请求：版本和完整基准不同 → `409 stale_template`；行不在清单里、成员快照不一致、数量不合法或同一行提交两次 → `400`（带路径）。
7. 保存的 blob 不等于 `expectedBlobSha` → `409 conflict`（别人先保存了）。
8. 摘要：用保存的清单和这些行重建绑定文本（按整份就绪、逐行都是 `ready`），不等于 `previewDigest` → `400`「确认的行和预览不一致」。有待补行的预览只确认它就绪的行，也落在这里。
9. 某一行保存后和现在完全一样 → `400`「这一行没有要保存的变化」。
10. 应用、校验整份清单、`commitSingleFile` 条件写。各行和这次的回执在同一次提交里落盘。并发撞上时重读一次：如果此时它自己已经落盘，答 `replayed`；否则 `409 conflict`。

写入是单个文件的一把锁，和购买判断、整份清单保存共用。提交说明 `data(shopping-list): 更新本次参考量 <编号>`，审计日志记角色和端点，不记请求体。

## 整份清单保存接口（`POST /shopping-list/:id`）对参考量的规矩

- 新建清单：任何一行带 `reference` 都拒绝，`400 invalid_selection`，路径 `/items/<i>/reference`；带 `referenceReceipts` 同样拒绝，路径 `/referenceReceipts`。
- 同基准：省略 `reference` 表示保留已存的；带了但和已存的不同 → 拒绝。所以改购买判断不会冲掉参考量，也没法借这个接口写参考量。`referenceReceipts` 是同一条规矩。
- 换基准：带过来的参考量如果正是新旧清单唯一的差别 → `409 reference_stale`，逐行给路径，提示重新口述或填写；页面的做法是先丢掉再保存，并点名这些行。保存下来的清单带着原来的回执。

## 采购页

已保存清单的「参考量」列先显示这一行的参考量和一个「清除本次参考量」按钮（手机卡片显示在卡片下方）。页面有一个折叠面板「口述或填写本次参考量」：

- 口述文本只在页面内存里，不进浏览器存储；确认成功后清空。手填一行走面板里的四个格（哪一行、数值、单位、操作）。
- 预览和确认都发给服务端，页面不打包解析器。预览逐行显示裁决；待补的行给「改用手填」「按建议填写」或候选行按钮。
- 一行合并了多餐而只说了其中一餐：这一行下面列出它的来源（哪一餐是说到的、哪几餐没说到），说明参考量不分摊，并给「按整行采用」（清除时「按整行清除」）；同时提示只改其中一餐要换一份范围更窄的已存清单再口述。点了「按整行采用」就是把手填格填上听到的那个数，重新预览。
- 确认只在清单**已保存、没有未保存修改、没有进行中的操作**时可用。清单再次保存后 blob 变了，旧预览作废（原话留着），重新预览。
- 预览只对应它被请求时的那份草稿（面板给草稿记修订号）：改了话或改了手填行，旧预览不能再确认，迟到的旧应答不显示；草稿清空时预览一起清掉。
- 替换已存的值时，预览的这一行写明改前和改后，如「本次参考 5 千克（原为 3 千克）」。
- 发出确认后没有回答：面板说结果未知，「重试」原样重发那一次发出的请求，不看现在的话。确认在途或结果未知时改话不影响这份请求，请求编号和预览都留着，「取消」不可用。被拒（409 等）时显示服务的说明，重读保存的清单，原话留着。
- 服务已答保存、页面却没能重新读取清单：面板照实说已保存，并给「重新读取清单」；读回之前不能再确认。这不按冲突处理，已保存的请求不发第二次。
- 整单复制（给厨房的完整记录）为每个有参考量的行多一行「本次参考 …」；给供应商的整单和分段复制不含参考量。
- 四个冲突码在 `CONTRACT_ERRORS` 里有三语提示：`stale_template`、`row_changed`、`request_mismatch`、`reference_stale`。
- 体积（相对起点 `8c60621`，同一台机器同一次构建，gzip）：首屏入口 `index.js` 30123 → 30126 字节，没有变；采购页一路约 +9.6 KB（面板与接线 `purchase.js` 7.7、接口层 `team-meals.js` 0.8、公共冲突提示 `kit.js` 0.4、样式 0.3、行内文案与数量词 0.4）。

## 验证

| 层 | 测试 | 覆盖 |
|---|---|---|
| core | `packages/core/test/shopping-reference.test.mjs`（13） | 模板与 CSV、两句演练、七种分流、范围、跨餐合并行展开来源与整行确认（设定和清除）、绑定、换基准不带走、条件应用、回执跟着清单走（同一行再编辑、清除、换基准之后重试；同键换摘要或 blob 拒绝；条数上限） |
| Worker | `packages/worker/test/shopping-reference.test.mjs`（15） | 三条路由、确认前零写入、重放先于锁、并发冲突、拆并行、跨餐合并行从资料版本读出来源并拦下、整份入口的拒绝与保留、回执：同一行再编辑、清除、换基准之后重试，同键换摘要或 blob 拒绝，整份保存接口不收回执、新建不能带、v1、权限 |
| 页面 | `packages/web/test/team-meals-pages-reference.test.mjs`（17） | 回显、口述到确认、手填、换算建议、同名、跨餐合并行展开来源与按整行采用/清除、清除、取消、过期与冲突、未保存时禁用、丢失应答重试、预览只对应请求时的草稿（清空后不能确认；迟到的旧应答不显示）、确认在途时改话并丢失应答后重试原请求、保存后读回失败保留结果并可重新读取、替换已存值显示改前改后、三语、四列、换基准点名、复制不夹带 |
| Skill | `skills/spoken-shopping-reference/scripts/reference.test.mjs`（10） | 真实 Worker 经真实 HTTP 加命令行：导出、主帖原话、四字段确认、重放、撤销、跨餐合并行与 `--whole-row`、分流、CSV 与 JSON 手填、过期锁、改过的预览、同键异值、钥匙不外露 |

夹具全是编出来的厨房（三道菜；羊腩带一条批注；蒜在两道菜里各一行，姜一行；有的原方笼统，有的未录），不含任何真实清单、菜谱、版本、标识或原方。真实数据只在隔离副本上跑，不进代码仓库。

## 隔离副本上的真实操作

验收快照里只有一份已存清单（12 月 14 日午餐 46 行，v2），菜单也只有这一餐。在它的隔离副本上（只拷仓库、发布目录和发布清单，原图不读不拷；钥匙是当场生成的随机值）用真实 Worker、真实 HTTP 和上面的命令行跑了 24 步，每一步自己给出通过条件，抛异常或前置步骤没过都算没过：

- 导出的录入表与架构师的 `lunch-46.json` 逐字段相同，CSV 逐字节相同。
- 主帖原话「十二月十四日午餐，古法羊腩煲的羊腩，这次参考三公斤。萝卜先不改。」：预览 1 项改动加记下「萝卜先不改」，其他 45 项不动；确认发的第 4 行与样例的最小变更逐字段相同。
- 样例里另外 7 种说法（`羊腩 3`、`姜来两块`、`每份净料 80 克`、`片子里是 5 斤`、`羊腩改成两包，已经买了`、`…这个不要改了`、还没保存时的 `清除羊腩本次参考量`）都按样例处理。
- 导出和 9 次预览之后仓库 HEAD 没变。确认是 1 个提交，只动清单文件：第 4 行得到参考量（第 1 次写入），其余 45 行、购买判断和基准逐字节不变。
- 重开读回；同一份预览文件再确认答「之前已经保存过，没有重复写入」；同一个请求编号配别的值 409 `request_mismatch`（换 admin、再来一次都一样），没有钥匙 401。
- 同基准下别人改购买判断，参考量、请求编号和修订号都不变。锁被别人先保存占了：409 `conflict`，HEAD 不再变。
- 确认发出后应答丢失：服务端其实已落盘（第 2 次写入），命令行说结果未知；用同一份预览文件重试，答已保存过，修订号和 HEAD 都不再变。两个确认同时到只有 1 个提交，一份保存、一份重放。
- 「清掉刚才羊腩的本次参考量」预览、确认、停掉服务再启动后读回相同；之后的「这个不要改了」只取消未提交的预览；手填架构师那张 CSV 的第 4 行（2500 g）预览为手填并保存。最后 7 个提交都只动清单文件，动过的只有 2 行购买判断和 1 行参考量。
- 跨餐合并行：验收菜单没有晚餐，所以在副本里给周菜单加了一次演练提交（同一道菜再排一顿晚餐），另存了一份午餐加晚餐的清单。只说「这次午餐羊腩参考三公斤」时这一行被拦下并展开来源（午餐是说到的、晚餐没说到），不分摊，HEAD 不变；不说餐次就按整行就绪；`--whole-row` 对不是待确认的行退出 2；确认整行后保存的是听到的 3 千克。「清除午餐羊腩本次参考量」同样先拦下，确认整行后清除。
- 跑完之后，验收快照的提交号和全部文件的修改时间与跑之前相同；运行的端口上没有残留监听。副本、日志和预览文件留在仓库之外。

## 没有验证的

- 麦克风、方言与噪音识别，云端转写：不在范围内，也没有接。
- 桌面版原生窗口里的实际操作（Mac 原生窗口、窄屏）：页面只有组件级测试（真实渲染器和真实接口对象，三条路由由真实 core 函数应答），没有在浏览器或桌面版里对着隔离副本操作过。由整体验收另做。
- v1 清单和换基准（`reference_stale`、`referencesCleared`）：只有测试覆盖，验收快照里没有 v1 清单，副本上也没有改过清单范围。
- 预览、模板和来源里的阅读列（菜名、食材名、原方）由服务端给出，目前只有中文；三语名称随 06 的附译接入。
- 仓库自带的脚本测试里有 6 条失败（图片解码的原生工具没装），起点提交上就一样，和本模块无关。
