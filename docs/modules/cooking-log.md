---
feature_ids: [team-meals]
topics: [cooking-log, menu-plan, kitchen, export]
doc_kind: module-contract
created: 2026-12-14
---

# 实做记录：按周勾选、次数榜与明细导出

> **English summary.** A private kitchen record of "we cooked that dish at that meal". One cell is local date × meal type × stable recipe identity; the default is *unconfirmed* and nothing is stored until a chef or admin marks it. Writes state the target (`done` / `undone`) together with the menu revision the click was based on, so repeated clicks, retries, reloads and republication count once. A record keeps every fixed reference it was confirmed with (each version of the dish in that meal) and the menu commit it was based on; undo changes only status, time and revision. Counts are always recomputed from the records; undo takes effect at once. Lunch and dinner count separately, a new version of a recipe is the same dish, a swapped dish does not inherit the record. Exports are per-occurrence details as JSON and spreadsheet CSV with formula-injection guards. Records live only in the Mac's own local repository: the hosted Worker closes the three endpoints for every role without reading any repository, and the hosted build shows no entry. Only chefs and admins can read, mark or export. The page sends one write at a time, never replays a click made on a menu that has since changed, and replays a record conflict only when the target cell itself is untouched since the click. Reads and writes share the same limits (500 record files, 256 KiB each); a write that would cross them commits nothing. The unpublished-changes list leaves cooking records out. Prep checkmarks, planning, purchasing and publishing never write here. The app shows counts only: no trends, ratings or business analysis.

- 关联决策：[ADR-0013 §5「从建议到实做」](../adr/0013-kitchen-data-and-weekly-cooking.md) 及接线增补 §6「09 同餐计次」
- schema：`schemas/cooking-log.schema.json`（`types.ts` 的 `CookingLog` / `CookingRecord` / `CookingRef` / `CookingStatus` 由对照脚本保证一致）
- 代码骨架：`packages/core/src/cooking-log.ts`（纯函数）· `packages/worker/src/endpoints/cooking-log.ts`（三个端点）· `packages/web/src/api/cooking-log.ts` · `packages/web/src/pages/admin/cooking-log.ts` · `packages/web/src/pages/cooking-log-link.ts`
- 这是增量合同。公共 [current-contract.md](../current-contract.md) 的收束由整合实现人完成，本页不改它。条件写的写法沿用采购清单的约定（新建 `If-None-Match: *`，更新 `If-Match`）。

---

## 1. 存储

一份计划一个文件：`data/cooking-logs/<planId>.json`，`planId` 与 `data/menu-plans/<planId>.json` 同名。本模块只读原计划，只写这一个目录；一次写入只改一个文件，提交标题为 `data(cooking-log): 新增|更新 <planId>`。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| cookingLogVersion | `"1"` | ✅ | |
| planId | Id | ✅ | 必须等于文件名 |
| records[] | CookingRecord | ✅ 可为空 | 空数组即这份计划还没有任何确认。按日期、餐次、稳定标识排序，顺序是数据的一部分 |

**CookingRecord（一格最多一条）**

| 字段 | 类型 | 说明 |
|---|---|---|
| date | ISO 日期（必须是真实存在的日期） | 计划里的本地日期 |
| mealType | breakfast / lunch / dinner | 午、晚分别计次 |
| recipeKey | `recipe:<recipeId>` 或 `dish:<dishRef>` | 跨版本不变的稳定身份。知识库菜按 recipeId，新版仍是同一道；缺身份的旧菜各用各的引用，不与别的菜合并 |
| refs[] | CookingRef，至少一个 | 确认时这一餐里指向同一道菜的各个固定引用，只计一次：份数不同的同一文件是一个，同一菜谱的几个版本各留一个。`dishRef` 是菜谱文件（`kb-<recipeId 去横线>-v<版本>` 或旧菜 id），`recipeVersion` 是它的版本，旧菜为 null。**撤销不改它** |
| planRevision | 40 位提交号 | 确认时读到的计划提交。**撤销不改它** |
| status | `done` / `undone` | done＝那一次做过；undone＝撤销了之前的确认。没有记录就是未确认，不另设状态值 |
| updatedAt | 毫秒精度的 ISO 时刻 | 这一格最近一次改动的时间 |
| revision | 正整数 | 这一格自己的修订号，每次改动加一 |

记录里没有菜名、份数、凭据、来源或个人说明。菜名在读取时按固定引用从固定版本的菜谱带出来，只用于显示。`cookingLogError` 补上 JSON Schema 表达不了的四件事：`kb-` 文件名、recipeKey 与版本互相对得上，旧菜不带版本且只有一个引用，同一格不重复。

撤销只改 `status`、`updatedAt`、`revision`：这一格是照哪一版计划、哪些固定引用确认的，记在确认的那一刻，之后菜单换版本、换菜都不改写它。所以导出里每一行都带着当时的依据，撤销过的那一行也带着。

读取和写入共用一组上限：500 个记录文件、单个文件 256 KiB（每条记录在文件里约 430 字节，一份计划约 610 格）。读的时候，别的计划的文件坏了或超限不进榜单，按 `skipped` 如实报数；本次请求自己那份坏了或超限直接报错（422 或 413 `too_large`），不在坏数据上继续写；文件多于 500 个时读也拒绝（413），不悄悄少算。写的时候，会让这份文件超过 256 KiB、或让文件数超过 500 的保存不提交（413 `too_large`，路径 `/status`）。接受一次确认之前还要多量一次：这份记录把所有已确认的格全部撤销之后也得在 256 KiB 之内——撤销会让每条记录长两个字节、修订号可能加长。这样量过，接受了的确认就始终撤销得了。所以贴近上限时最后大约 3 格勾不了（413），已确认的照常能撤销，其余计划不受影响。只有不经端点、被直接放到上限的文件才会连撤销也 413。

## 2. 计次规则

1. **一格** ＝ 日期 ＋ 餐次 ＋ 稳定身份。同一餐里同一道菜的重复行并成一格：份数不同的同一文件只算一个固定引用，同一菜谱的几个版本各留一个引用，都在格子的 `refs` 里。确认记下的是这一餐当时的全部引用。
2. **按目标状态写。** 已是目标状态就零写入，时间与修订都不动。所以连点、重试、刷新、重新发布都只计一次。
3. **撤销**把状态写成 undone，记录保留，次数立即按记录重算；固定引用和计划提交仍是原来那次确认的。撤销一个从没确认过的格也是零写入，不留记录。
4. **换版本身份不变，换菜不继承。** 计划里把 A 换成 B 之后，A 的实做仍在历史里：这一版的格子不再有它，它出现在「已不在这版菜单里」一栏，仍计次，仍可撤销。
5. **读不到菜谱或读不到身份的菜不能确认**，格子只供查看（页面显示「菜谱资料读不到，暂时不能确认」）。
6. **备料勾选、排菜、采购、发布都不经过这里。** 备料勾住在采购清单里，计划行的份数只是计划量，两者都不累计。

## 3. Worker 接口

三个端点只授权 `chef` 与 `admin`，而且只在本机仓库绑定（`LOCAL_REPOSITORY`，即这台 Mac 自己的私有存储）下开放。两道门都在 `auth.ts` 的 `isAllowed` 里，在任何仓库读取之前就拒绝：

- 托管部署没有这个绑定，写目标是公开仓库：对任何角色（包括管理员）都是 403 `forbidden`，匿名 401，一次仓库都不读。记录不会写进公开的 Git。
- 它们**不在**本机团队绑定的放宽名单（`LOCAL_TEAM`）里：本机采购账户（buyer）共享排菜和发布，但不能勾选、读取或导出。

本机会话能力里的 `canRecordCooking` 取自同一个函数，入口、页面守卫和权限矩阵不会各说各话。

| 方法与路径 | 权限 | 作用 |
|---|---|---|
| `GET /cooking-logs/:planId[?revision=<提交>]` | chef / admin | 一份计划在某一版下的格子、记录和次数榜 |
| `POST /cooking-logs/:planId` | chef / admin | 把一格写成目标状态 |
| `GET /cooking-logs` | chef / admin | 所有计划的逐次明细与次数榜（导出的数据源） |

### 3.1 读视图 `GET /cooking-logs/:planId`

`revision` 省略时读当前保存的计划；给了就读那一版（用于菜单回看）。除 `revision` 外的查询参数、重复的 `revision` 都是 400 `invalid_selection`。

| 字段 | 说明 |
|---|---|
| commit / revision | 当前提交 / 格子所依据的菜单版本 |
| planBlobSha | 这一版里计划文件的指纹。勾选时原样带回 |
| plan | `{ id, name, weeks }`，`weeks` 是计划排到的各个周一 |
| slots[] | 这一版的全部格子：`date, mealType, dishRef, recipeKey, recipeVersion, name, mealIndex, refs[]`。`refs[]` 是这一格在计划里的各行（`dishRef` 与它的 `recipeVersion`）。`recipeKey` 为 null 表示只能看 |
| log | `{ blobSha, records }`。`blobSha` 是记录文件的修订，还没确认过为 null |
| leaderboard[] | `{ recipeKey, count, name }`，跨计划累计 |
| offMenu[] | `{ record, planBlobSha }`：仍为 done 但已不在这版格子里的记录。`planBlobSha` 是它那一版计划的指纹，那一版读不到时为 null（列出，但不能从这里撤销） |
| skipped | 读不出来的别的计划的记录文件数 |

### 3.2 写入 `POST /cooking-logs/:planId`

请求体（多出的键、缺的键都拒绝）：

```json
{ "date": "2026-12-14", "mealType": "lunch", "dishRef": "kb-00000000000040008000000000000001-v1",
  "status": "done", "planRevision": "<40 位提交>", "planBlobSha": "<40 位指纹>" }
```

`planRevision` 与 `planBlobSha` 是勾选时看到的那一版计划，必带。请求头是记录文件自己的保存条件：第一次 `If-None-Match: *`，之后 `If-Match: <log.blobSha>`。

核对顺序，任一不过即拒绝、零写入：

1. 请求体形状 → 400（字段级：缺 `planRevision`、`planBlobSha` 是 `required`，格式不对是 `pattern`；多出的键是 `additionalProperties`）。
2. 保存条件：缺头 428，格式不对 400，与当前记录文件对不上 409 `conflict`。
3. **所依据的计划**：`planRevision` 必须仍在历史可达范围内（否则 422 `revision_unavailable`，路径 `/planRevision`），且那一版的计划文件指纹必须等于 `planBlobSha`（否则 409 `conflict`，路径 `/planBlobSha`）。
4. **只落在当前菜单上**：新确认（done）还要求当前保存的计划仍是这一份。计划后来改过的迟到勾选一律 409 `/planBlobSha`。撤销（undone）不受此限，只受记录自身的修订控制。
5. 这一格必须在那一版计划里（400 `invalid_selection`，路径指出是 `/date`、`/mealType` 还是 `/dishRef`），且读得到菜谱、建得出稳定身份（422 `unresolved_reference`）。确认记下的是这一格当时的各个固定引用（`refs`），不只是被点到的那一行。
6. **写入上限**：这次保存会让这份记录文件超过 256 KiB，或让记录文件多于 500 个，就不提交（413 `too_large`，路径 `/status`）。已在目标状态的零写入不受影响。确认（`done`）还多核一条：这份记录把所有已确认的格全部撤销之后也得在 256 KiB 之内，否则同样不提交——接受了的确认始终撤销得了。

并发落后时换了提交：对着新提交重读一遍全部记录，再把上限和第 3、4 步核一次，核不上同样拒绝。引用级冲突重试一次。

响应：`{ ok, commit, blobSha, unchanged, warnings, record, records, leaderboard, planBlobSha }`。`unchanged: true` 表示已是目标状态、没有写入；此时 `record` 可能是 null（撤销一个没确认过的格）。`planBlobSha` 是这次写入所依据的提交上计划文件的指纹——写入不动计划，所以它也是提交之后的指纹；页面拿它和自己画着的那一版比，不同就是别人改了菜单。

回执只由提交之前读到的内容和这次提交的结果组成，不在提交之后再读一遍全库：`records` 是这份计划刚写完的记录；`leaderboard` 里别的计划的记录是提交之前读到的，菜名读不到就是 null，一次已经落盘的保存不因为取名失败而报错。回执不带 `revision`、`log`、`offMenu`：「已不在这版菜单里」取决于页面画的是哪一版菜单，由页面按回执里的记录自己算。

### 3.3 导出源 `GET /cooking-logs`

返回 `{ ok, format: "canteenos-cooking-log", version: 1, generatedAt, commit, records, leaderboard, skipped }`。每行是一条记录加 `planId` 和读得到时的三语 `name`。榜单由这些行重算得到，所以导出可以独立复算：次数 ＝ 明细里 status 为 done 的行按 recipeKey 计数。

## 4. 页面

**地址**：`#/admin/cooking-log[/<周一>]?plan=<计划>[&revision=<菜单版本>]`。无效的计划标识、版本或周一日期不进地址；地址不对就不发请求。入口在菜单页「菜单版本」折叠块里，带着正在看的那一版菜单的版本号；访客和采购账户没有入口，会话结束时原地移除。

**谁能到**：Worker 的权限矩阵是最终一道；入口和页面守卫看的是 `canRecordCooking()`，它要同时满足三条：本机构建（`VITE_LOCAL_MODE`）、有厨房会话、本机服务能力里的「能记实做」标志（`/local/capabilities` 的 `canRecordCooking`，即 `GET /cooking-logs` 对当前会话是否放行）。不看厨房权限：本机采购账户共享排菜和发布，`canManageKitchen` 为真，但不继承实做记录。服务没给这个标志时按不能处理。托管构建没有私有存储，Worker 对谁都关闭，所以菜单页没有入口，直接输地址也只看到一句说明，一次请求都不发。

**看到什么**：一周七张日卡片，按早、午、晚分组，一格一个复选框。没记录的格是「未确认」，撤销过的格标「已撤销」。周次可上下一周切换，没排菜的一周如实说明。表下是次数榜，以及已不在这版菜单里的记录（每条带「撤销」）。

**怎么写**：

- 点一下是「那一次做过」，再点是撤销。保存中这一格不能再点，也不多发请求；保存期间整页更新被拦下——页面卸载之后、写入仍在途时也拦。
- 同一时间只有一笔未落定的写入：连着点几格，后点的排队，等前一笔落定再发，带的是前一笔之后的记录修订。所以较早的回应盖不掉新状态。排队的一笔轮到时，仍按**点的时候**看到的那一版菜单发出，不跟着页面换菜单。发出之前先核这一格：排队期间前一笔的重读可能已经让页面知道这一格被别人动过——已是目标状态就是完成，不发；从点的时候起被别人改过就不发，如实显示并请师傅看过再点。
- 排队中的写入、它们的结果和这份计划的最新视图记在**会话**里，不记在页面上；页面只是它的一个视图。换周、浏览器后退、换语言都会卸载页面，排队中的写入照常发完，正画着这份计划的页面（包括师傅重开的那一页）跟着更新：存好了的格子显示勾上，没存下的当场说明。读取在途时有写入落定或重读过，读回来的可能比已经知道的旧，不采用、重读。换了会话（退出、重新登录）就是另一份：旧会话的点击不再发，原因也不再提。
- 没存下的原因**按格子**记着，每条带「餐次 · 日期」。同一格重新存好才去掉；师傅看过之后离开，下一次打开这份计划不再提。落定的时候没有页面在画这份计划，原因留到下一次打开时说明，带「离开这一页时有 n 下没有存下」。
- 保存还没落定时，这一页里的应用内跳转（换周、返回菜单）先不走：点了先记下地址，状态栏说明在等保存，等**这批操作逐笔有了结论**再决定去不去。都存好了才前往；这批里有没存下的就留在这一页，状态栏正说明是哪一格、为什么。更早已看过、还没纠正的失败不拦路。等的时候出现过要师傅留意的说明（例如撤销历史记录后画的已是较早的一版），也留在这一页。
- 结果不确定时（409、断线、5xx）**先重读比较**，不做无锁重试：那一格已是目标状态就当完成。
- **菜单已改**（409 `/planBlobSha`）不重发：页面按最新菜单重画并说明那一下没有记下，师傅看过新菜单重新点，才带最新坐标；这道菜已被换走就说明没有记下。页面不替师傅确认他没看过的菜单。正在看较早的一版时不重读，提示回到最新版再勾。撤销历史记录不受当前菜单限制，照常保存。
- **记录冲突**（409，不带 `/planBlobSha`）：重读后只有这一格**从点的时候起**没被别人动过（冲突来自别的格），才带新修订重发一次；这一格被改过就显示最新状态并提示，不重发，免得旧的一次点击盖掉对方更新的改动。重发再失败就按重读到的样子显示并说明原因。
- 明确的拒绝（400、401、403、404、413、422、428）不重读、不重试，只显示原因。413 `too_large` 是保存会让记录越过上限、或这次确认之后给撤销留不出位置（Worker 零提交），页面如实说，不用共用文案里「照片太大」的那条。后台回的文档读不懂时如实说读不懂，不说成「连不上后台」。
- 保存成功后页面仍是最新版（格子依据跟着提交前进），不会误报「较早的一版」；回执里的计划指纹和页面画着的不同，才说明现在看的是较早的一版。
- 「已不在这版菜单里」由页面按它正画着的这一版菜单和回执里的记录自己算：撤销一条历史记录之后，另一条还列着、还计次。

**导出**：顶栏两个按钮。JSON 就是导出源返回的那份文档（去掉 `skipped`）；CSV 由页面用 core 的同一个函数从同一份明细生成，二者同源。文件名 `cooking-log-<本地日期>.<json|csv>`。导出被拒就说明原因，不下载。

界面文案中、英、乌三语，内容语言与界面语言分开。

## 5. 导出格式

- **JSON**：`format`、`version`、`generatedAt`、`commit`、`records[]`（每条含 `refs[]`）、`leaderboard[]`。
- **CSV**：UTF-8 BOM（表格软件按 UTF-8 读中文）、固定表头、CRLF 换行、RFC 4180 引号。一格一行，和 JSON 的记录一一对应。列：`planId,date,mealType,recipeKey,refs,planRevision,status,updatedAt,revision,name`。`refs` 一格放这一格的各个固定引用，写成 `<菜谱文件>@<版本>`，多个用分号隔开，旧菜没有版本就只写文件名。菜名一格放不下三语，按中文、英文、乌克兰语的顺序取第一个有的。
- **防公式注入**：以 `=`、`+`、`-`、`@`、制表或换行开头的值，以及以空格、制表、换行开头、后面跟着这四个字符之一的值，前面加一个单引号。原值不裁不改：前导的空白和控制符都留着。
- 不带凭据、来源链接或个人说明。

## 6. 验证

先以失败样例核原问题，再实现到绿。基线取自分支起点 `8c60621`。

| 套件 | 起点基线 | 现在 | 本模块新增 |
|---|---|---|---|
| core | 120 | 139 / 139 | 19 |
| worker | 362 | 399 / 399 | 37 |
| web | 1131 通过 / 1 跳过 | 1166 通过 / 0 失败 / 1 跳过 | 35 |
| schemas / 校验器 / types↔schema | 59 / 一致 / 73·59·0 | 59 / 一致 / 74·60·0 | `CookingRef` 一个定义、一个类型 |
| scripts | 245 通过 / 6 失败 / 1 跳过 | 不变 | — |

scripts 的 6 条失败在起点就有，与本模块无关：这个工作树里没有准备仓库自带的那套固定版本图像工具包（`scripts/build-data.test.mjs` 2 条、`scripts/verify-team-image.test.mjs` 4 条），本分支从起点起没有改这些文件。

复核第一轮提出的七项，每项都先在首轮提交 `1db2e23` 上以失败样例核原问题，再实现到绿：worker 新增的 6 条在那上面全部失败（托管端点回 200 而不是 403；越界的保存被提交，随后的请求回 422 或 502；`/changes` 列出实做记录）；web 三份用例在那上面的页面代码上 29 条里 12 条失败。此后自己复查又补了三条（排队的一笔按点击时的菜单发出、记录冲突按点击时的修订核对、读取被上限拒绝时的文案），同样先在补之前的页面上失败。

复核第二轮提出三项行为问题和一处交付说明更正，同样先在 `8de8c98` 上以失败用例核原问题，再实现到绿：worker 新增的边界用例在那上面复现了复核里的反例（确认回 200、文件正好 262,144 字节、随即撤销回 413）；web 新增的三条在那上面的页面代码上全部失败（排队中的撤销被硬发、换周不等保存、卸载后排队的那一笔被丢）。既有用例「409 后先重读比较」的 (e) 一项按新行为改了预期：排队中的撤销现在在发出之前就核出来，一次都不发。交付说明更正的是「内置发布不推送」（第 9 节第一条），依据是 `scripts/mac-local/` 下没有推送或配置远端的代码。

复核第三轮提出两项行为问题，同样先在 `bf2b26c` 上以失败用例核原问题，再实现到绿：web 新增的三条在那上面的页面代码上分别复现了复核里的三幕——午餐被拒、晚餐存好之后仍自动换了周；旧请求在重开之后才存好，重开的视图仍未勾；卸载后第二笔落定、第三笔在途时，整页更新把关报 `clear`。两项的根因是同一个：一笔操作的结果只记在页面实例里，换周放行看的又只是一个「有提示」的布尔量。现在排队中的写入、它们的结果和这份计划的最新视图记在会话里（按计划、按会话），页面只是它的一个视图，整页更新的票据也由它领。既有用例有两处按新行为改了预期：被拒的两格只重新勾好一格时，另一格的提示保留（原来任何一次成功的保存都会清掉全部提示）；「回到这份计划」改用不换会话的重开来模拟（夹具里 `open()` 会清令牌再放回，会话版本随之改变，那相当于退出重登）。

worker 用例覆盖：同餐两行同菜按一次；午晚分别算；换版本身份不变；换菜后可撤销历史；撤销重算、沿用原确认依据；备料勾选不计数；采购与匿名一律 403；本机团队绑定不放宽；托管默认配置下三个端点对任何角色关闭、零仓库调用；迟到的旧勾选被拒、计划没变不算迟到；并发同格只记一次；引用重试时计划已被改掉；计划文件被删除；同餐两个版本都留在记录里；读取和写入共用上限（单个文件、文件数），越界零提交，贴着上限的既有记录仍可读；接受了的确认始终撤销得了（确认后正好到上限的那次被拒，留够位置的那次之后撤销成功、次数重算）；回执不依赖提交之后的读取；`/changes` 不列实做记录、不占截断窗口，别的待发布项照常；导出可核算与公式注入。web 用例覆盖：默认未确认、连点只发一个请求、连点排队（含排队的一笔按点击时的菜单发出、记录冲突按点击时的修订核对）、出队后先核这一格（被别人改过不发、已是目标状态直接结束）、两格保存时换周按这批操作逐笔的结果放行（一笔没存下就留下并说明是哪一格；更早已看过的失败不拦路）、页面卸载后排队中的照常发完、离页后的结果送到重开的同一份计划（旧请求在重开之前或之后返回：存好了的跟着勾上，没存下的当场或重开时按格子说明）、卸载后写入在途时整页更新仍被拦、409 与断线后先重读、菜单冲突不重发而重新点击才记、迟到勾选的两种结局、保存后仍是最新版、回执里的旧列表不采信、旧版视图里撤销历史、撤销一条历史后另一条仍在、入口与权限（含采购账户有厨房权限而无入口、服务无标志时不放行、托管构建没有入口）、413 与读不懂的回执各有如实的文案、三语、导出同源。

## 7. 隔离副本实测

代码测试之外，按本机真实链路另做了一轮：真实 Worker 构建、真实本机仓库适配器、`vite build` 产物、本机 Chrome。记录、截图、复现脚本和判定在主仓根的 `verification/2026-12-14/kitchen/09-cooking-log/`（先看其中的 `README.md`），不进代码仓库。

- **被测代码与数据**：被测代码是没有未提交改动的提交，实测记录写明提交号。数据是桌面验收快照 `Acceptance-e5c40d4` 的菜单仓库副本，起点提交 `a9efc23`。分母：3 份计划、7 道菜、95 个食材、1 张清单、0 份实做记录。全程只读快照（实测前后校验值、提交数、对象数相同），写入只进隔离目录（独立端口 35891 / 35892，副本不带远端）。接口实测给副本加了 19 个提交，页面实测又加了 18 个；上限那一段用的夹具（三份夹具计划、两份记录文件、填充到 501 个的记录文件）在脚本结束时都从副本退掉。
- **不连知识库。** 实测脚本把发往本机知识库端口（4390–4392）的请求在发出之前拦下，浏览器一侧也拦。接口实测没有带出任何知识库请求；页面实测里菜单页的「原片参考」预览带出 3 次，都在发出前被拦下，Worker 回 502，页面按没有参考图显示。实测记录列出每一次。
- **接口 45 项、页面 37 项全部通过，17 张截图。** 要点：同一格两处同时勾只多一个提交；7 格同时勾各记一次共 7 个提交；换版本后记录仍在原格；换菜后原实做可按自己的坐标撤销、迟到勾选一律 409；快照里那张 46 行清单全部勾着「核对」，没有被计成任何一格，经真实端点取消再勾回一项后实做不变；本机发布成功而公开投影里没有任何实做记录；页面导出的 JSON 与 CSV 和 Worker 给的文档一致。复核提出的几处各有一项：托管默认配置（真实构建的 Worker、没有本机仓库绑定）下三个端点对任何角色关闭，把全局 fetch 换成「拒绝并计数」的那段时间里一次调用都没有；撤销只改状态、时间和修订；同餐两个版本都留在记录里，CSV 一格一行；撤销一条历史之后另一条仍列出、仍计次；采购账户的 `/changes` 里没有任何实做记录的提交或路径，列出的待发布项和 git 历史逐条对得上；贴着上限的记录文件（262,144 字节）读得出来也在导出里，再勾一格、撤销一格都是 413 零提交，超过上限的那份读不出来（413、记进 `skipped`），正好 500 个文件时读正常而第 501 个不提交，501 个之后读也如实拒绝。页面上：连着点两格时第二笔在第一笔的回应之后才发出；菜单改了之后按旧画面点的勾选不记、不重发，师傅重新点过才记；撤销一条历史记录后另一条没有被带走；托管构建里菜单页没有入口，直接输地址只看到一句说明，一次请求都不发。第三轮复核的两项各有真实 Chrome 里的一项：确认在途时经应用内跳转离开、在旧请求返回之前重开，重开的页面显示保存中、不能再用点，存好之后跟着勾上，全程只发了一个请求；离开之后菜单被别人改了、那一下被拒，重开时如实未确认并说明离开时有一下没存下、是哪一格；确认在途、撤销排队时点「下一周」而菜单被改，留在原页、说明没存下的是哪一格，重新勾好之后提示清掉，再点才前往。
- **实测发现并已修的问题**（单测原先没有覆盖到）：首轮三处——本机采购账户看得到入口（现在按「能记实做」标志把关）；保存一次后页面误报「较早的一版」并走错重读分支（现在保存成功后格子依据跟着提交前进）；桌面宽度下页面被压成 366 像素宽（现在铺满到 1080）。复核后自己复查又发现两处，各补了用例、先红后绿——前一笔因「菜单已改」重读之后，排队中的后一笔会带着新菜单的坐标发出（现在始终按点的时候看到的菜单发出）；记录冲突时按发送时的修订核对（现在按点的时候的修订）。
- 复现：`sh run-all.sh <隔离目录>`。每一轮先清掉上一轮的结果文件；有未通过项、结果文件缺失、快照或代码在实测前后不一致、代码带未提交改动时，脚本以非零退出；接口实测没有通过或没有跑完时页面实测不跑。判定汇总在 `run/verdict.json`。

## 8. 接线与共享文件

本模块自己的文件之外，为了接进现有应用改了下面几处，都是新增几行，没有整文件覆盖：

| 文件 | 改动 |
|---|---|
| `packages/worker/src/index.ts`、`auth.ts` | 三个路由和仅 chef / admin 的权限项；不进 `LOCAL_TEAM`。`isAllowed` 多一道门：这三个端点只在本机仓库绑定（`LOCAL_REPOSITORY`）下放行，托管部署对任何角色关闭 |
| `packages/worker/src/endpoints/read.ts` | `/changes` 在截断之前排除实做记录的提交，文件路径里也不算 `data/cooking-logs/`（两处各一条过滤） |
| `packages/worker/src/validate.ts`、`worker/scripts/gen-validators.mjs` | `cooking-log` 校验器 |
| `scripts/validate-schemas.mjs`、`scripts/check-types-vs-schema.mjs` | 登记新 schema 与类型 |
| `packages/core/src/types.ts`、`index.ts` | 类型与纯函数导出 |
| `packages/web/src/pages/admin.ts`、`shell.ts` | 路由 `cooking-log[/<周一>]`、动态加载、页面标题 |
| `packages/web/src/pages/published-meals.ts` | 菜单页的入口（一处） |
| `packages/web/src/admin/local-access.ts`、`scripts/mac-local/worker-server.mjs`（含其测试） | 能力接口多一项 `canRecordCooking` |

## 9. 边界与限制

- **实做记录只留在本机的业务仓库里，内置发布不推送。** Mac 的「发布」走无远端的本机菜单仓（`local/canteen`）：只在本机投影上构建并切换发布记录（`scripts/mac-local/local-repository.mjs`），`scripts/mac-local/` 下没有任何推送或配置远端的代码。实做记录的提交留在这个本机仓库的历史里，日常发布不会把它带到任何远端。公开站点只构建食材、菜品和计划三类资料，本目录不进公开产物。只有有人手工把整个业务仓库推到远端时，实做历史才会跟着出去——那是仓库层面的手工操作，不是「发布」，说明和交接里都不要把它写成日常发布行为。托管部署没有这条路：三个端点在没有本机仓库绑定时对任何角色关闭。
  复核第二轮更正了这一条：此前写成「本机发布会把记录推到远端」，与内置发布的实现不符。
- **`GET /changes` 不列出实做记录。** 这个端点对采购账户可读；实做记录的提交在截断之前就被排除，路径里也不算 `data/cooking-logs/`，所以采购账户看不到它们的路径、时间、角色或提交标题，窗口也不被它们占。菜单、清单这些待发布项照常列出。CI 的机翻回写提交仍占窗口（原有的排除只跳过显示），与本模块无关。
- **贴近上限的一份计划不能再确认新的一格，已确认的仍能撤销**（第 1 节）：接受确认之前要给所有已确认格的撤销留出位置，最后大约 3 格回 413。只有被人直接放到上限的记录文件（不是走端点写出来的）才会连撤销也 413。记录文件多于 500 个时三个端点都回 413，要管理员处理。
- **记录的形状在这个分支里改过一次**（`dishRef` / `recipeVersion` 两个字段并成 `refs[]`），`cookingLogVersion` 仍是 `"1"`。这个分支还没有合入，没有任何已存的记录文件是旧形状（验收快照里 0 份实做记录），所以不需要迁移。合入之后形状再变，要升版本并写迁移。
- **尚未做的**：桌面版安装、日常库升级、真实 Mac 原生窗口里的点验。隔离实测用的是无头 Chrome。
- 实做记录的提交不进公开产物，也不进未发布清单；只留在本机业务仓库的历史里，内置发布不推送（见第一条）。
- 只在已保存的计划上确认实做。计划文件被删除后，这份计划的单页打不开（404），已存的记录仍在，可在导出里看到。
- 应用内只显示次数。没有趋势、评分或经营分析，也不为此预留数据。
