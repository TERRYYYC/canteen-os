---
feature_ids: [team-meals, knowledge-base]
topics: [current-scope, authority, acceptance, real-recipes, design]
doc_kind: current-work-contract
created: 2026-10-05
---

# CanteenOS 当前工作合同

当前目标是小团队“每天吃什么、需要买什么”：知识库里保存的菜谱版本排入所选计划，保存并发布，再查看同版菜单、按原配方备料、核对采购并重开继续操作。菜谱的来源确认和厨房核定在 app 外进行，app 里不做、不显示（[ADR-0011](adr/0011-recipe-review-outside-app.md)）。份数是可选参考；客户订单、履约、实际供餐统计、顾客反馈、经营报告和库存流水不在本轮范围。

本入口依据后续已接受的小团队目标、[团队页面合同](design/team-meals-pages/D0-contract.md)、SQLite/来源权限决策和 [真实厨房闭环计划 #128](https://github.com/TERRYYYC/canteen-os/issues/128)。它统一现行范围和文档适用性，不替代 schema/API 合同，也不把历史决定改写为当时已经接受的新方案。

## Mac 日常运行（2026-12-12）

Mac 上的师傅、采购和管理员共用「菜单、菜谱、备料、采购」四个入口。使用原有登录链接就能搜菜谱草稿、存菜谱、排菜、看备料和处理同一份采购清单。保存计划后，团队从同一份本机版本查看和继续编辑。尚未保存的输入只在当前编辑器里。已建清单保留建立时的菜单版本和人工判断。发布仍需明确确认，普通访客链接只读已发布版本。

「吃的」收藏目录和菜谱候选仍归本机 SQLite。日常菜单采用本机 Git 版本保存固定依赖，点击发布时在 Mac 生成只读菜单、备料和采购资料。原片及证据缓存在仓外，厨师和管理员可以在收件箱读取已缓存原片。下文的 GitHub/Pages 部署记录保留其历史适用范围。本机启动、位置及入口见[操作说明](field-test/mac-local/README.md)。

## 从哪里开始

| 使用者/任务 | 当前入口 |
|---|---|
| 了解现状 | [项目摘要](project-summary.md)、实际 GitHub issue/PR 和对应 HEAD 的验证记录 |
| 开始实施 | [AGENTS](../AGENTS.md) → 本合同 → 本次 issue 全文 → 对应 schema/API/页面合同 |
| 调度与验收 | [#128 总计划](https://github.com/TERRYYYC/canteen-os/issues/128)、[工作模式的当前补充](operating-model.md) |
| 设计与页面 | [设计索引](design/README.md)、[D0 小团队页面合同](design/team-meals-pages/D0-contract.md) |
| 菜谱与固定依赖 | [知识库模块](modules/knowledge-base.md)、[ADR-0009](adr/0009-sqlite-knowledge-base.md)、[ADR-0010](adr/0010-knowledge-source-access.md)、[ADR-0011](adr/0011-recipe-review-outside-app.md) |
| 历史决策和排期 | [第一轮执行简报](execution-brief.md)、[给 Terry 的第一轮计划](plan-for-terry.md)、[v2 路线图](roadmap-v2.md)；用于追溯当时范围和兼容行为 |

本文件中的当前业务、视觉、状态和验收要求可在新的 clone 内独立阅读；D0 和历史调度文档里的本机绝对路径、外部工作树及未提交附件仅作来源追溯，不是执行本合同所需的隐含文件。具体字段/API 仍读取本仓受控 schema 与对应已核实合同；若旧附件与本文件的现行范围冲突，以现行范围为准。

GitHub 当前 issue 是任务队列；#128 维护这次闭环依赖和退出条件。`.github/backlog/round-1.json` 与 `backlog-waves.mjs` 保存第一轮计划，不能据其旧清单覆盖、重新生成或关闭后来实际存在的全部 issue。每次执行和完成声明仍须核对实时状态、精确 HEAD 与对应证据。

## 当前视觉来源与历史稿

绿色 [Reference v3 固定设计来源](https://github.com/TERRYYYC/canteen-os/tree/2f890d8f182d02e8ed4acb55a865e8aa086416dd/docs/design/reference-v3) 是当前小团队页面的视觉目标：绿色主色、浅背景、无衬线层级、紧凑日期/餐次、图文菜品行、明确主要动作和核心导航。具体应用范围及小团队差异以 D0 和本合同为准，份数可空、不补 1，不搬入原型工具栏、顾客或报告模块。

[四条线提案](design/four-lines/README.md)的第一批（备料「要准备的」清单、排菜不重样提示、采购按供应商分段、菜品页）按 D0 的「四条线第一批」实施，Terry 在 [#150](https://github.com/TERRYYYC/canteen-os/pull/150) 上确认后适用；在那之前仍是提案。提案的其余部分仍未签收。

[PR #91](https://github.com/TERRYYYC/canteen-os/pull/91) 的十画板全套仍是设计提案，没有整体签收或全部实现声明。`screens-v2.html` / `backoffice-v1.html` 保留历史视觉、行为和兼容资料；“2026-09-07 定稿”不覆盖后续小团队页面目标。知识库和收件箱的专用合同、验证稿仍需结合本轮实际页面验收，不能把其中旧 token 或提案状态扩成全站新签收。

## 数据和状态的各自真源

| 对象 | 真源与版本边界 | 使用要求 |
|---|---|---|
| 来源捕获、候选、日常 Recipe、不可变修订及媒体证据 | 独立 SQLite 知识库；同名菜保留独立身份，更新保留版本和原始证据 | 来源确认和厨房核定在 app 外进行，CanteenOS 不记录、不显示（ADR-0011）；候选可以直接保存为菜谱。CanteenOS Worker 提供受控网关，浏览器不直接访问数据库 |
| 菜单采用的 Recipe 与依赖 | 显式选择 `recipeId + version`，导出完整固定依赖并写入 Git | 任何已保存、未归档的版本都能固定（ADR-0011）；固定时读取这一版引用的标准食材和技法的当时版本并算快照哈希。日常 KB 编辑不修改旧菜单；要用新版本，在排菜时选它。标准材料身份、采购和厨房规格合同由 #124/#125 完成，不因文档列出目标而声明已实现 |
| 菜单计划与公开菜单/备料 | 保存和发布分开；公开投影绑定所选计划和真实发布 commit | 同版资料读取，不能用 KB 当前版本偷偷补旧版；当前/历史计划选择由 #123 贯通 |
| 已保存 ShoppingList | 工作清单自己的 `basis`、计划范围、来源版本和人工判断 | `check/buy/available/bought` 仅属于该清单；需求改变需显式复核；公共换版不自动迁移已有/已买判断，不写回配方、食材、库存或旧 PO |
| Git JSON、schema v2 与旧 PO | 固定发布资料、旧数据兼容及数值引擎回归；实际字段以 `schemas/` 为准 | 不把 `data/` 称为新的日常 SQLite 写入库；Git SHA、SQLite version 和 UUID 不能互相冒充 |

SQLite 知识库的源码现放在本仓 [services/knowledge-base/](../services/knowledge-base/README.md)，包含 API、迁移、合同、测试、独立依赖锁及视频证据工具。它仍是单独安装的 Node 24.18+ 服务和 SQLite 数据库；CanteenOS 的 #120/#121 接入网关、页面和固定桥，浏览器继续通过 Worker 的受控入口访问。公开 Git 仅托管软件源码，日常数据库、媒体、收藏、缓存与凭据仍在运行环境中。alpha.4 的独立私有源码包保留作历史发行记录；新发行仍需核对配套版本、manifest 与实际部署。本次源码位置变更不改变 SQLite/Git 真源分工，不代表已部署或已完成 [#182](https://github.com/TERRYYYC/canteen-os/issues/182)。

原方未知用量、份数、勺容量、净料率、时间继续未知，不默认填 1、0 或虚构“适量”。全部已录 `components[].ingredientRef` 食材和调料都进入人工采购清单，保留所有菜品来源；缺量/缺包装只关闭不成立的计算，不阻止人工排菜和采购判断。跨菜合并依赖厨师显式标准食材映射，不能只按同名字符串合并。

食堂用量按 [ADR-0012](adr/0012-canteen-quantities.md) 记：份数写 1，每行写一份的净料量，每个能算的用量都写明出处（师傅实称、师傅指定或师傅规则），原方的数只显示、不进计算。视频里没说清的地方随固定版本带上类别和位置，不带原话，页面写「……没说 · 问师傅」。

原方和厨房修订分别可追溯。原片文字、自由审核备注、媒体证据及原片参考图按 ADR-0010 的分支权限留给师傅/管理员；采购和帮厨使用已发布且固定版本的资料。公开菜照与参考图分开，使用权未核实不能为了完整页面自动公开。

## 错误文案

`errors[].code`、JSON Pointer `path` 和 HTTP 状态继续保持原契约语义。前端对已登记的 code 显示中英乌本地化文案；未登记的 code 原样保留 `message`，不把未知错误改写为成功或另一个错误。`required`、`type`、`enum` 的具体字段名或选项保留 message 中冒号后的值，翻译通用说明。鉴权清理、409 保留草稿、未知保存结果核实与发布状态均不因翻译改变。

这补充 ADR-0007 §5 和历史 v0.3 前后端契约的“原样显示”约定（#113），只改变呈现文案；历史 ADR 保持原文。未配置写入服务时，采购可读取所选已发布计划的验证投影，保存、判断与购买勾选保持禁用；它不是已保存工作单，也不继承任何工作单的 basis 或购买判断（#111）。

## 本次收口依赖（2026-10-05）

| 包 | 跟踪对象 | 退出条件概要 |
|---|---|---|
| W0 基线 | [#122](https://github.com/TERRYYYC/canteen-os/issues/122)、[#101](https://github.com/TERRYYYC/canteen-os/issues/101) | 对齐 main 修复并裁决缓存方案；Node20/22 图片、未来日期及同版 reader 回归，保留权限和用户未保存状态 |
| W1 所选计划 | [#123](https://github.com/TERRYYYC/canteen-os/issues/123) | 排菜、菜单、备料、采购新建入口延续同一所选计划；旧演示仍在时真实计划可达，已有工作单 basis 保留 |
| W2 正式采用 | [#124](https://github.com/TERRYYYC/canteen-os/issues/124) | 收藏、手工和旧导入均能按 recipeId+version 核定/采用；不退回收件箱绕路，旧版冻结、权限/冲突/未知结果可恢复 |
| W3 标准材料 | [#125](https://github.com/TERRYYYC/canteen-os/issues/125) | 稳定材料身份与快照版本分开，合法补采购/厨房规格；共享材料一项多来源，未知量仍可操作 |
| W4 发布与体验 | [#110](https://github.com/TERRYYYC/canteen-os/issues/110)、[#111](https://github.com/TERRYYYC/canteen-os/issues/111)、[#113](https://github.com/TERRYYYC/canteen-os/issues/113)、[#126](https://github.com/TERRYYYC/canteen-os/issues/126)、[#127](https://github.com/TERRYYYC/canteen-os/issues/127) | 同代升级/离线/回滚、无后台只读、三语错误、清楚的厨师主路径和一致文档入口；复用 #117/#118/#119 |
| W5 全流程 | [#128](https://github.com/TERRYYYC/canteen-os/issues/128) | 两条真实视频证据菜谱、一条手工菜谱；空业务和旧演示共存两场景；完整往返、固定版本/发布 SHA/请求/截图及非作者验收 |

这些是实施及验收要求，完成状态以实际 issue、合入对象和对应验证记录为准。保存和发布不能合并成一个“完成”状态。表中 W2「核定/采用」与 W5 的厨师批准，按 ADR-0011（2026-10-18）不再由 app 承担。

## 证据与当前交付边界

| 证据层 | 能证明什么 | 不能替代什么 |
|---|---|---|
| 示例和组件测试 | 指定 fixture、算法、接口与页面分支通过 | 真实菜谱来源完整、真实使用往返或厨师批准 |
| 隔离本机模型 | 实际 Worker/producer/web 和副本数据的请求、页面与持久化行为 | 模拟 GitHub/Actions/Pages 不等于实际平台发布；测试角色在副本的批准不是真实厨师确认 |
| 实际部署 | 对应应用 HEAD、依赖版本、真实工作流、客户端发布版、权限及升级/回滚结果 | 源码版本和绿色 CI 本身不证明已部署或厨房可用 |
| 厨房验收 | 真实厨房按发布资料备料、采购的实际结果 | 菜谱的来源确认和厨房核定在 app 外进行（ADR-0011），不由 app 或 agent 的操作来证明 |

2026-10-05 的收口从 `0.3.0-alpha.3` 集成候选开始；当前完整真实厨房闭环仍待验收；菜谱的外部复核不在本仓库记录。版本更新由发布负责人按实际交付同步包清单、显示版本和 CHANGELOG；本合同不把拟定版本或本机模型称作已部署版本。已有本机用户数据、未保存表单和历史发布资料保留；验收在单独环境/数据库副本进行。

工程验收复用已保存的真实媒体、hash 和分析缓存，不重复 AI 阅读同一原片。副本/测试代理的审核操作必须明示为工程测试，不能写入或宣称真实厨师审批。只有逐项满足 #128 的实际退出条件，才能声明这次闭环完成。
