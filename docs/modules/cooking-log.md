---
feature_ids: [team-meals]
topics: [cooking-log, menu-plan, kitchen, export]
doc_kind: module-contract
created: 2026-12-14
---

# 实做记录：按周勾选、次数榜与明细导出

> **English summary.** A private kitchen record of "we cooked that dish at that meal". One cell is local date × meal type × stable recipe identity; the default is *unconfirmed* and nothing is stored until a chef or admin marks it. Writes state the target (`done` / `undone`) together with the menu revision the click was based on, so repeated clicks, retries, reloads and republication count once. Counts are always recomputed from the records; undo takes effect at once. Lunch and dinner count separately, a new version of a recipe is the same dish, a swapped dish does not inherit the record. Exports are per-occurrence details as JSON and spreadsheet CSV with formula-injection guards. Only chefs and admins can read, mark or export. Prep checkmarks, planning, purchasing and publishing never write here. The app shows counts only: no trends, ratings or business analysis.

- 关联决策：[ADR-0013 §5「从建议到实做」](../adr/0013-kitchen-data-and-weekly-cooking.md) 及接线增补 §6「09 同餐计次」
- schema：`schemas/cooking-log.schema.json`（`types.ts` 的 `CookingLog` / `CookingRecord` / `CookingStatus` 由对照脚本保证一致）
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
| dishRef | Id | 确认时计划指向的菜谱文件（`kb-<recipeId 去横线>-v<版本>` 或旧菜 id） |
| recipeVersion | 正整数 或 null | 确认时的菜谱版本；旧菜为 null |
| planRevision | 40 位提交号 | 确认时读到的计划提交 |
| status | `done` / `undone` | done＝那一次做过；undone＝撤销了之前的确认。没有记录就是未确认，不另设状态值 |
| updatedAt | 毫秒精度的 ISO 时刻 | 这一格最近一次改动的时间 |
| revision | 正整数 | 这一格自己的修订号，每次改动加一 |

记录里没有菜名、份数、凭据、来源或个人说明。菜名在读取时从固定版本的菜谱带出来，只用于显示。`cookingLogError` 补上 JSON Schema 表达不了的三件事：`kb-` 文件名、recipeKey 与版本互相对得上，旧菜不带版本，同一格不重复。

单次读取上限：500 个记录文件、单个文件 256 KiB。别的计划的文件坏了不进榜单，按 `skipped` 如实报数；本次请求自己那份坏了直接报错，不在坏数据上继续写。

## 2. 计次规则

1. **一格** ＝ 日期 ＋ 餐次 ＋ 稳定身份。同一餐里同一道菜的重复行并成一格：份数不同的同一文件只算一个固定引用，同一菜谱的几个版本各留一个引用，都在格子的 `refs` 里。
2. **按目标状态写。** 已是目标状态就零写入，时间与修订都不动。所以连点、重试、刷新、重新发布都只计一次。
3. **撤销**把状态写成 undone，记录保留，次数立即按记录重算。撤销一个从没确认过的格也是零写入，不留记录。
4. **换版本身份不变，换菜不继承。** 计划里把 A 换成 B 之后，A 的实做仍在历史里：这一版的格子不再有它，它出现在「已不在这版菜单里」一栏，仍计次，仍可撤销。
5. **读不到菜谱或读不到身份的菜不能确认**，格子只供查看（页面显示「菜谱资料读不到，暂时不能确认」）。
6. **备料勾选、排菜、采购、发布都不经过这里。** 备料勾住在采购清单里，计划行的份数只是计划量，两者都不累计。

## 3. Worker 接口

三个端点都只授权 `chef` 与 `admin`，且在任何仓库读取之前就拒绝。它们**不在**本机团队绑定的放宽名单（`LOCAL_TEAM`）里：采购账户（buyer）不能勾选、读取或导出。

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
| slots[] | 这一版的全部格子：`date, mealType, dishRef, recipeKey, recipeVersion, name, mealIndex, refs[]`。`recipeKey` 为 null 表示只能看 |
| log | `{ blobSha, records }`。`blobSha` 是记录文件的修订，还没确认过为 null |
| leaderboard[] | `{ recipeKey, count, name }`，跨计划累计 |
| offMenu[] | `{ record, planBlobSha }`：仍为 done 但已不在这版格子里的记录。`planBlobSha` 是它那一版计划的指纹，那一版读不到时为 null（列出，但不能从这里撤销） |
| skipped | 读不出来的别的计划的记录文件数 |

### 3.2 写入 `POST /cooking-logs/:planId`

请求体（多出的键、缺的键都拒绝）：

```json
{ "date": "2026-12-14", "mealType": "lunch", "dishRef": "kb-009eb0435f324720a1aeba796bf496eb-v1",
  "status": "done", "planRevision": "<40 位提交>", "planBlobSha": "<40 位指纹>" }
```

`planRevision` 与 `planBlobSha` 是勾选时看到的那一版计划，必带。请求头是记录文件自己的保存条件：第一次 `If-None-Match: *`，之后 `If-Match: <log.blobSha>`。

核对顺序，任一不过即拒绝、零写入：

1. 请求体形状 → 400（字段级：缺 `planRevision`、`planBlobSha` 是 `required`，格式不对是 `pattern`；多出的键是 `additionalProperties`）。
2. 保存条件：缺头 428，格式不对 400，与当前记录文件对不上 409 `conflict`。
3. **所依据的计划**：`planRevision` 必须仍在历史可达范围内（否则 422 `revision_unavailable`，路径 `/planRevision`），且那一版的计划文件指纹必须等于 `planBlobSha`（否则 409 `conflict`，路径 `/planBlobSha`）。
4. **只落在当前菜单上**：新确认（done）还要求当前保存的计划仍是这一份。计划后来改过的迟到勾选一律 409 `/planBlobSha`。撤销（undone）不受此限，只受记录自身的修订控制。
5. 这一格必须在那一版计划里（400 `invalid_selection`，路径指出是 `/date`、`/mealType` 还是 `/dishRef`），且读得到菜谱、建得出稳定身份（422 `unresolved_reference`）。

并发落后时换了提交：对着新提交把第 3、4 步再核一次，核不上同样拒绝。引用级冲突重试一次。

响应：`{ ok, commit, blobSha, unchanged, warnings, revision, record, log, records, leaderboard, offMenu }`。`unchanged: true` 表示已是目标状态、没有写入；此时 `record` 可能是 null（撤销一个没确认过的格）。

### 3.3 导出源 `GET /cooking-logs`

返回 `{ ok, format: "canteenos-cooking-log", version: 1, generatedAt, commit, records, leaderboard, skipped }`。每行是一条记录加 `planId` 和读得到时的三语 `name`。榜单由这些行重算得到，所以导出可以独立复算：次数 ＝ 明细里 status 为 done 的行按 recipeKey 计数。

## 4. 页面

**地址**：`#/admin/cooking-log[/<周一>]?plan=<计划>[&revision=<菜单版本>]`。无效的计划标识、版本或周一日期不进地址；地址不对就不发请求。入口在菜单页「菜单版本」折叠块里，带着正在看的那一版菜单的版本号；访客和采购账户没有入口，会话结束时原地移除。

**谁能到**：Worker 的权限矩阵是最终一道；入口和页面守卫看的是本机服务能力里的「能记实做」标志（`/local/capabilities` 的 `canRecordCooking`，即 `GET /cooking-logs` 对当前会话是否放行）。不看厨房权限：本机采购账户共享排菜和发布，`canManageKitchen` 为真，但不继承实做记录。服务没给这个标志时按不能处理。不是师傅或管理员就一次请求都不发。托管模式（非本机）下服务不分角色，入口与其它后台入口一样对持令牌者可见，由 Worker 拒绝。

**看到什么**：一周七张日卡片，按早、午、晚分组，一格一个复选框。没记录的格是「未确认」，撤销过的格标「已撤销」。周次可上下一周切换，没排菜的一周如实说明。表下是次数榜，以及已不在这版菜单里的记录（每条带「撤销」）。

**怎么写**：

- 点一下是「那一次做过」，再点是撤销。保存中这一格不能再点，也不多发请求；保存期间整页更新被拦下。
- 结果不确定时（409、断线、5xx）**先重读比较**，不做无锁重试：那一格已是目标状态就当完成；没到才带重读到的条件重放一次；再失败就按重读到的样子显示并说明原因。
- 菜单已改（409 `/planBlobSha`）：这道菜还在最新菜单里，就按最新坐标重放一次；已被换走，就按最新菜单重画并说明没有记下。
- 正在看较早的一版菜单时不重放：提示回到最新版再勾。撤销历史记录例外，它用的是记录自己那一版的坐标。
- 明确的拒绝（400、401、403、404、422、428）不重读、不重试，只显示原因。后台回的文档读不懂时如实说读不懂，不说成「连不上后台」。
- 保存成功后页面仍是最新版（格子依据跟着提交前进），不会误报「较早的一版」。

**导出**：顶栏两个按钮。JSON 就是导出源返回的那份文档（去掉 `skipped`）；CSV 由页面用 core 的同一个函数从同一份明细生成，二者同源。文件名 `cooking-log-<本地日期>.<json|csv>`。导出被拒就说明原因，不下载。

界面文案中、英、乌三语，内容语言与界面语言分开。

## 5. 导出格式

- **JSON**：`format`、`version`、`generatedAt`、`commit`、`records[]`、`leaderboard[]`。
- **CSV**：UTF-8 BOM（表格软件按 UTF-8 读中文）、固定表头、CRLF 换行、RFC 4180 引号。列：`planId,date,mealType,recipeKey,dishRef,recipeVersion,planRevision,status,updatedAt,revision,name`。菜名一格放不下三语，按中文、英文、乌克兰语的顺序取第一个有的。
- **防公式注入**：以 `=`、`+`、`-`、`@` 或制表、换行开头的值前面加一个单引号。
- 不带凭据、来源链接或个人说明。

## 6. 验证

先以失败样例核原问题，再实现到绿。基线取自分支起点 `8c60621`。

| 套件 | 起点基线 | 现在 | 本模块新增 |
|---|---|---|---|
| core | 120 | 137 / 137 | 17 |
| worker | 362 | 392 / 392 | 30 |
| web | 1131 通过 / 1 跳过 | 1156 通过 / 0 失败 / 1 跳过 | 25 |
| schemas / 校验器 / types↔schema | 59 / 一致 / 73·59·0 | 不变 | — |
| scripts | 245 通过 / 6 失败 / 1 跳过 | 不变 | — |

scripts 的 6 条失败在起点就有，原因是本机缺 libwebp 工具，与本模块无关。

worker 用例覆盖：同餐两行同菜按一次；午晚分别算；换版本身份不变；换菜后可撤销历史；撤销重算；备料勾选不计数；采购与匿名一律 403；本机团队绑定不放宽；迟到的旧勾选被拒、计划没变不算迟到；并发同格只记一次；引用重试时计划已被改掉；计划文件被删除；导出可核算与公式注入。web 用例覆盖：默认未确认、连点只发一个请求、409 与断线后先重读、迟到勾选的两种结局、保存后仍是最新版、旧版视图里撤销历史、入口与权限（含采购账户有厨房权限而无入口、服务无标志时不放行）、三语、导出同源。

## 7. 隔离副本实测

代码测试之外，按本机真实链路另做了一轮：真实 Worker 构建、真实本机仓库适配器、`vite build` 产物、本机 Chrome。记录、截图、复现脚本和判定在主仓根的 `verification/2026-12-14/kitchen/09-cooking-log/`（先看其中的 `README.md`），不进代码仓库。

- **被测代码与数据**：被测代码是没有未提交改动的提交，实测记录写明提交号。数据是桌面验收快照 `Acceptance-e5c40d4` 的菜单仓库副本，起点提交 `a9efc23`。分母：3 份计划、7 道菜、95 个食材、1 张清单、0 份实做记录。全程只读快照（实测前后校验值、提交数、对象数相同），写入只进隔离目录（独立端口 35891 / 35892，副本不带远端）。
- **不连知识库。** 实测脚本把发往本机知识库端口（4390–4392）的请求在发出之前拦下，浏览器一侧也拦。接口实测没有带出任何知识库请求；页面实测里菜单页的「原片参考」预览带出 3 次，都在发出前被拦下，Worker 回 502，页面按没有参考图显示。实测记录列出每一次。
- **接口 35 项、页面 27 项全部通过**，要点：同一格两处同时勾只多一个提交；7 格同时勾各记一次共 7 个提交；换版本后记录仍在原格；换菜后原实做可按自己的坐标撤销、迟到勾选一律 409；快照里那张 46 行清单全部勾着「核对」，没有被计成任何一格，经真实端点取消再勾回一项后实做不变；本机发布成功而公开投影里没有任何实做记录；页面导出的 JSON 与 CSV 和 Worker 给的文档一致。
- **实测发现并已修的问题**（单测没有覆盖到）：本机采购账户看得到入口（现在按「能记实做」标志把关）；保存一次后页面误报「较早的一版」并走错重读分支（现在保存成功后格子依据跟着提交前进）；桌面宽度下页面被压成 366 像素宽（现在铺满到 1080）。
- 复现：`sh run-all.sh <隔离目录>`。有未通过项、结果文件缺失、快照或代码在实测前后不一致、代码带未提交改动时，脚本以非零退出；判定汇总在 `run/verdict.json`。

## 8. 接线与共享文件

本模块自己的文件之外，为了接进现有应用改了下面几处，都是新增几行，没有整文件覆盖：

| 文件 | 改动 |
|---|---|
| `packages/worker/src/index.ts`、`auth.ts` | 三个路由和仅 chef / admin 的权限项；不进 `LOCAL_TEAM` |
| `packages/worker/src/validate.ts`、`worker/scripts/gen-validators.mjs` | `cooking-log` 校验器 |
| `scripts/validate-schemas.mjs`、`scripts/check-types-vs-schema.mjs` | 登记新 schema 与类型 |
| `packages/core/src/types.ts`、`index.ts` | 类型与纯函数导出 |
| `packages/web/src/pages/admin.ts`、`shell.ts` | 路由 `cooking-log[/<周一>]`、动态加载、页面标题 |
| `packages/web/src/pages/published-meals.ts` | 菜单页的入口（一处） |
| `packages/web/src/admin/local-access.ts`、`scripts/mac-local/worker-server.mjs`（含其测试） | 能力接口多一项 `canRecordCooking` |

## 9. 边界与限制

- **记录在本机 Git 历史里。** 它与菜单、清单在同一分支，为发布而推送时一并进入远端仓库的历史；能读到仓库的人能看到内容。公开站点只构建食材、菜品和计划三类资料，本目录不进公开产物。
- **`GET /changes` 会列出未发布提交的 `data/` 路径。** 该端点对采购账户可读，所以采购账户能看到 `data/cooking-logs/<planId>.json` 这个路径、改动时间和操作角色，读不到内容（隔离实测里采购账户看到 13 个未发布提交，其中 9 个带实做记录文件的路径）。`/changes` 属于公共入口，不在本模块改动范围；建议在整合时把 `data/cooking-logs/` 从未发布清单里过滤掉（一行）。
- **尚未做的**：桌面版安装、日常库升级、真实 Mac 原生窗口里的点验。隔离实测用的是无头 Chrome。
- 实做记录的提交会触发「有未发布改动」的观感：它们本来就不进公开产物，本机发布一次即清。
- 只在已保存的计划上确认实做。计划文件被删除后，这份计划的单页打不开（404），已存的记录仍在，可在导出里看到。
- 应用内只显示次数。没有趋势、评分或经营分析，也不为此预留数据。
