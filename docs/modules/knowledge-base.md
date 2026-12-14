---
feature_ids: [team-meals, knowledge-base]
topics: [sqlite, recipes, materialization, compatibility]
doc_kind: module-contract-index
created: 2026-10-05
---

# 菜谱知识库：日常写入与固定发布资料

**当前真源：** 日常来源捕获、候选、Recipe 及不可变修订由独立 SQLite 知识库维护；Git 中的 `data/` 保存排进菜单时固定下来的版本及其依赖，以及旧资料。日常编辑不需要 Git commit。菜谱的来源确认和厨房核定在 app 外进行，CanteenOS 不要求、不显示（[ADR-0011](../adr/0011-recipe-review-outside-app.md)）。现行边界见 [当前工作合同](../current-contract.md)、[ADR-0009](../adr/0009-sqlite-knowledge-base.md) 和叠加候选的 [ADR-0010](../adr/0010-knowledge-source-access.md)。

**English.** SQLite owns everyday recipe/candidate edits, immutable revisions and source evidence. Git owns explicitly frozen publication dependencies and legacy records. Source review and kitchen approval happen outside the app (ADR-0011): any saved, unarchived revision can be frozen and planned. Editing a recipe does not silently update an old published menu.

知识库源码、迁移、API 合同、测试和视频工具现位于本仓 [services/knowledge-base/](../../services/knowledge-base/README.md)，使用独立 npm 锁和 Node 24.18+。服务进程和日常 SQLite 数据库仍独立于 CanteenOS 的 Git 发布资料；PR #120/#121 提供接入和固定桥。源码纳入本仓不代表已经部署或迁入真实候选；发行仍核对配套版本与 manifest，具体边界见当前工作合同。

## 当前使用合同与待完成通路

- 菜谱身份和版本独立；同名菜不自动合并。来源原文、媒体 hash、原方与厨房修订可追溯。候选可以直接保存为菜谱；来源确认和厨房核定在 app 外（ADR-0011）。
- 排进菜单以 `recipeId + version` 和完整依赖快照为核心：任何已保存、未归档的版本都能固定，固定时读取它引用的标准食材和技法的当时版本并算快照哈希（ADR-0011）。收藏来源、手工新建和旧导入走同一条路。
- 标准食材需显式映射，稳定身份与依赖快照版本分开；采购规格、必要换算、净料率和厨房技法/准备时机/切配规格需填写合法。当前转换存在身份/规格断点，由 [#125](https://github.com/TERRYYYC/canteen-os/issues/125) 跟踪；同名字符串不能代替材料身份。
- 份数、用量、时间缺失继续未知；已录食材和调料全部进入人工采购判断。旧 readiness 的“能算”不能变成“能人工排菜”的门槛。
- 已发布菜单固定旧 Recipe 版本和依赖；新 KB 修订不原地改变旧菜单。已有采购清单保留自己的 basis 和人工状态，来源变化由用户复核。
- Recipe 列表、明细、历史、来源正文及原片参考图按 ADR-0010 的候选权限仅师傅/管理员可读；采购/帮厨使用已发布投影。参考图与公开菜照分开，使用权未确认不公开。

### 厨房改版的接入约定（待联验）

按 [ADR-0013](../adr/0013-kitchen-data-and-weekly-cooking.md) 保留本菜称谓和标准食材名。名称只用于显示和检索，采购归并依赖获准的身份映射。

| 使用位置 | 该用哪个名称 | 版本依据 |
|---|---|---|
| 菜谱、候选及编辑器 | 保留本菜行的称谓和人工译文。绑定标准食材不改写行名 | 菜谱修订或候选摘要、所属行 ID、字段及源文指纹 |
| 备料和采购，已绑定 | 主名称用固定的标准食材名，不额外显示本菜别名 | 由 `ingredientRef` 读取固定记录。标准名附译使用 `canonicalIngredientId + canonicalIngredientVersion` 对应的 `record.name` 和源文指纹 |
| 备料和采购，未绑定 | 用该行固定的名称，保留独立来源 | 按固定菜谱版本和用料行定位。旧快照按第 6 节的快照、字段路径与源文核对 |

备料按原行保留用途、原方、数量、切法和提前时间，两行共用标准名也分别附译。采购按既有规则归并，保留所有来源和各自的固定食材版本。列表标题沿用清单已选的固定记录，不从最新标准库挑一个新名字。缺同版译文时按既有缺译规则显示，不能从另一版本、别名或同名行借译。公开和受限角色只读取获准字段。

本次不为显示别名扩展 `dish-v3` 或 `ingredient-v3`。附译不改变固定内容、勾选键、清单基准或供应商数量。标准食材的当前目录供发现，历史名称按指定修订读取。发布包绑定原快照和确切译文包版本。

**从待整理直接排菜（05、04、08）**

1. 05 在同一转存事务保存来源版 `recipeVersion` 和本次整理后可用的 `effectiveRecipeVersion`。未产生新修订时两者相同。相同请求先重放成功回执，首次转存才核对当前候选 ID 和摘要。后续编辑不改变这份回执。
2. 05 在原有授权范围内让 Worker 的候选详情 GET 和转存 POST 返回这两个版本。Mac 本机已获准转存的采购账号也要拿到候选选择所需的 `digest` 和成功回执。只在现有字段白名单中补充所需值，保留 06 的逐字段附译过滤。禁止增加路由权限或透传来源、审核备注和批次。
3. 04 单条和批量打开本次有效版。08 排菜在生成选择键前确定有效版，用它发送 `POST /knowledge-materializations/recipes/:id` 的 `recipeVersion`，并按同一菜谱和版本核实返回或失联后读回的 `dishRef`。旧候选固定入口省略版本时同样选有效版。用户显式选定的历史版保持原选择。只有旧回执缺少新字段时才沿用来源版，字段非法应报错，不追最新。

**同版再次固定（08）**　两条入口共用同一规则。按菜谱 ID 和版本定位固定菜品，在同一个 Git 提交核对格式、来源、版本和依赖。已有快照按首次固定的标准食材 ID、修订和技法引用还原，核实原菜谱、完整依赖哈希、文件内容及图片。食材投影只含部分字段，核验原始哈希要读对应历史修订。附译不进入哈希。仅有共享食材文件不能证明菜品已固定。

完整一致才返回原 `dishRef`、原 `snapshotHash` 和 `unchanged: true`，不产生写入。无法证实原依赖或内容冲突时拒绝，不用最新依赖补齐。首次固定、可按原版还原的缺件修补及并发重试都须按写入所依据的提交重新检查归档、用量来源、未知项和师傅规则。已归档仅能重放完整历史，不能据此纳入新排菜。采用新规格或新标准名须另存菜谱修订。

**历史首次补译（06）**　授权作业同时枚举固定菜品及已存清单。按清单的 `basis.sourceRevision` 和餐次读取当时的菜品与各行 `snapshotRefs`，旧格式用 `ingredientRef`。归并行逐个检查来源。已绑定的标准名按上表定位，未绑定行按 `dishRef`、`snapshotHash`、原行 `knowledgeIngredientId`、字段和源文指纹定位。无行 ID 时按同一快照内的字段路径与位置核对。当前目录缺项也应发现旧任务。缺译保留该行自己的原文，缺快照报告缺项。不得回写旧快照、清单或已发布包。

**联合验例**

- 两道菜分别用「姜片」和「姜丝」，经授权都指向同一版生姜。中、英、乌三种语言下，菜谱保留各自行名，备料显示同一标准名和各自的切法，采购按身份归并。切法未录时不从行名推断。另加一行未绑定的同名食材，验证它不会被合并。
- 旧菜单和清单中有两行「生姜」，一行绑定生姜 v1，一行未绑定。标准名改为「鲜姜」v2，当前菜谱删去未绑定行，之后才首次补译。应发现两个旧任务。分别撤去其中一份译文，英、乌两种语言都只能回到各自原文，旧发布包不变。
- 转存原文为 v1，同事务整理为 v2，丢失首次响应，另行编辑到 v3 后重试。用师傅和已获准的 Mac 采购账号核对 GET、POST 均保留 v1 和 v2，实际固定请求为 `{"recipeVersion":2}`，返回及保存的菜单均引用该菜 v2，保留绑定和切法。另验无整理、旧回执、显式选 v1 和未获准角色。
- 菜谱 v2 首次固定生姜 v1，生姜改名升版后，两条入口重试菜谱 v2 均应成功且 Git 提交不变。菜谱另存 v3 后首次固定才取鲜姜 v2。再验同版图片变动、原依赖无法核实、归档后缺件和并发写入时归档，均不得覆盖或冒充重放成功。

### 食材绑定的纠正与增量整理（05，待联验）

**看名称。** 菜谱行保留「酱油（龙牌）」等原称谓。备料和采购按上表显示固定的标准名，未绑定行仍显示自己的名称。保留各自的用途和切法。无需在固定格式里增加第二个名称。

**纠正一行。** 05 负责绑定状态和纠错。折叠行也要看得出是否绑定、绑定了什么。沿用「食材与调料 → 详情 → 对应的标准食材」换绑或选「不绑定」，明确未采纳的建议不参与合并。06 沿用同一处的英、乌显示规则。不要另做一套逐行分类操作。

- 区分尚无判断、已有建议、已绑定和人工明确不绑定。师傅或管理员明确改绑或解除后，保存为菜谱新修订，保留操作者和依据。显式解除不能只靠空 `ingredientId` 表示。按菜谱谱系、稳定行 ID 和修订追溯人工选择，重开、改切法、重排、重跑和迟到结果都不能覆盖。只有明确改选或恢复自动匹配才解除人工保护。其他菜、同名行和旧清单不受影响。
- 新映射影响采购时，按 ADR-0013 第 6 节先列作用行和合并前后差异，再由师傅或管理员整批采纳。一次人工纠错默认只改本行。AI 可自动补用途和菜类，只有已授权、唯一且无冲突的映射才自动复用。候选结果、建议、已采纳绑定分开计数。
- 服务端同时核对权限、修订和行归属。普通菜谱保存、转存与作业写入均不能绕过映射授权。保留 Mac 采购已有的正常编辑和转存能力，不因编辑其他字段丢掉已有绑定。只读角色不增加写权限。

**处理增量。** 导入、转存、编辑后自动发现缺项。日常导入不自动调用外部模型、不自动计费。一次明确启动的作业批量处理缺项，不必逐菜操作。启动前说明处理范围、发给模型的字段（含标准目录和别名）和费用边界。已有可用结果优先复用，冲突重试的等待、中断与失败也计入整轮状态。再次运行能接续未完成批次。

**联验。** 在隔离副本用两道菜的同一标准食材验证。整批采纳前各自列出，采纳后新单合并。只解除一行，改切法后重开，重放旧批次并再扫缺项，新单应拆开，旧单及勾选保持原样。另验过期提交、无权改绑、同库同请求键重放不重复建档或升版。用已存回答模拟冲突重试中断和恢复，全程无需新增模型调用。

### 整批采纳与版本核对（05、08、10，待联验）

**师傅先看影响，再确认一批。** 05 把整批采纳放在整理入口，师傅和管理员可以按组查看标准名、规则、涉及的菜和行。分开说明候选在转存时生效、已存菜谱生成新修订。合并前后只示意这些行今后如何归并，保留既有菜单、采购单、勾选和未知用量。名称冲突、身份不明及疑似同义词分列，不能靠同名自动合并。采购账号不得读取或提交采纳建议。

- 显示可选、冲突、已选和剩余组数，提供范围明确的批量勾选。每次确认 1 至 200 组，超过上限可继续分批。不能静默截断或替人确认下一批。成功后显示实际采纳、跳过及原因，重新读取余项。一次采纳可能让同一道菜的其他组换版。
- 服务端为每个建议组核对作用范围。组摘要须涵盖标准身份与名称、逐行的主体（候选 ID 和摘要，或菜谱 ID 和版本）、行 ID、依据指纹及实际采用的规则版本与批次。规则和依据取自同一条有来源约束的结果。按稳定顺序计算。首次提交在同一事务重新检查所选组，换版、转存、规则变化、人工排除或改名冲突时整批拒绝，返回变动组，刷新后重新确认。未选且无关的变化不阻塞。鉴权后同键同内容优先重放原回执，同键异内容拒绝。
- 联验同一菜谱 v1 的生姜和黄瓜各有一组。先采纳生姜得到 v2，再用 v1 预览采纳黄瓜，应返回 `409 PREVIEW_CHANGED` 且不产生 v3。刷新并确认后才生成 v3。另验规则单独从 R1 改为 R2、候选转成已存、同批混入一个过期组、超过 200 组和成功后断线重试。

**用途和周菜单资格。** 初次导入的空用途由 AI 补。师傅明确改回「未分类」是人工选择，保存、重开及重跑均保留。记录用途来源，和标准食材的绑定决定分开。只有明确来自 AI 且判断依据变化的用途才重新列入待判，保留人工值和来源不明的已有值。自动发现缺项沿用上面的计费边界。

整菜判断按行 ID 读取动物配料证据时，判断依据必须绑定每个 ID 与该行内容的对应关系。旧判断无法验证对应关系时留缺口。人工标荤的配菜中，黄瓜为主料、虾皮仅调味，交换两行 ID 后即使文字和顺序不变，旧判断也不能使新版占荤位。05 提供可重放的合成原文和判断批次，08 用同一输出核对只读预检和实际分槽，另验旧版仍不占荤位、牛肉主料仍可占荤位。见[周菜单资格](weekly-menu-eligibility.md)。

**候选转存摘要另行校验。** 10 整合时同步收紧首次转存的 `approve` 校验，覆盖 04 单条和多选、05 私有收件箱、08 直接排菜及 Mac 已获准的采购入口。各端传所选候选的 `digest`。缺失、格式不符或已换版时禁止首次写入，提示刷新重选，不能自动改用最新摘要提交。保留原有搁置权限与已成功的同请求重放，核对来源版和有效版均未漂移。与 06 一起验证受限角色只收到获准字段。

当前工程、部署和真实厨房使用分别验收，整体入口为 [#128](https://github.com/TERRYYYC/canteen-os/issues/128)。下面保留第一轮 Git v2 模型与流程以供旧数据/数值引擎兼容；旧“PR 即审核”“Git 历史即 Recipe 版本”“目录即日常知识库”不再是 SQLite 日常工作规则。schema 具体字段始终以仓库 `schemas/` 为准。

---

## 1. Git v2 历史模型与兼容参考

### Ingredient（食材/调料）——`data/ingredients/<id>.json`

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| schemaVersion | `"2"` | ✅ | 实体 schema 版本（v2 收窄后升 2） |
| name | I18nString | ✅ | 三语名；种子数据来自 Wikidata（场景 A，uk 抽样覆盖 83.3%） |
| image | ImageRef | | `{src, license, author?, sourceUrl?}`（`common.schema.json#/$defs/ImageRef`，v0.1 统一）——CC BY-SA 裁决的落实，`license` 必填；Commons 来源须填 `sourceUrl` |
| externalId | `Q\d+` | | Wikidata QID |
| baseUnit | `g\|ml\|pcs` | ✅ | 聚合基准单位：按重量 / 按体积 / 按个数 |
| pcsToGram | number >0 | | 一个多少克（pcs↔g 唯一换算依据；无独立量纲实体） |
| yield | 0–1 | | 净料率单一数字，**仅按重量/体积食材**；pcs 食材不得设置。初始值参考 USDA/乌表（场景 D），实测回填 |
| purchase | object | | `{supplier(字符串), packSize, packUnit, minPacks?, lastPrice?}`；缺失 = 不能算采购 |
| trackStock | bool | ✅ | 仅耐放品为 true |
| onHand | number ≥0 | | 现有量（baseUnit 计），仅 trackStock=true 时有意义 |

### Technique（中餐技法词表）——`data/techniques.json`（单文件合集）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | Id | ✅ | 词表内唯一，被 `techniqueRef` 引用 |
| kind | enum | ✅ | `cut`（刀法与成形）/ `heat`（加热烹调法）/ `pretreat`（预处理与着衣） |
| name | I18nString | ✅ | 中文权威（《中式烹调师国家职业技能标准》骨架）；英文三源互证（DB51/T 2502 · 深圳译写规范 · en.wiki） |
| image | ImageRef | | 刀工示意图（计划自绘 SVG，场景 B：开放图集没找到）；schema 仍经 `Image` 兼容别名引用，结构同 ImageRef |
| note | I18nString | | 一句话定义/操作要点（自写） |

首批 32 个高频条目已入库（滚刀块、丝、丁、片、焯水、上浆、爆炒等），按场景 B 四层骨架（刀法 16/成形 22/预处理 18/加热 24）逐步补到约 80 项。**本词表是视频解析 skill 的输出闭集**：解析输出的 `techniqueRef` 只能是表内 id。

### Dish（菜品）——`data/dishes/<id>.json`

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| schemaVersion | `"2"` | | 建议带；缺省兼容 |
| name | I18nString | ✅ | **唯一必填**——一道菜只有名字也能导入 |
| description | I18nString | | 一句话简介（v0.1 新增，可选）；菜单页抽屉展示 |
| image | ImageRef | | 成品图 `{src, license, author?, sourceUrl?}` |
| baseServings | int ≥1 | | 配方基准份数；推荐按每份记 1（ADR-0012），旧资料如演示菜 50 继续有效 |
| components[] | object | | `ingredientRef + qty{value,unit} + prep?{techniqueRef, size?, timing?, note?, image?(ImageRef)} + confidence?`；`prep.timing` ∈ `day-before \| morning \| before-service`（v0.1 新增，可选），备料单按它分组，缺省归「早上」 |
| steps[] | object | | `text(I18nString) + techniqueRef? + image?(ImageRef) + clip?{videoUrl,start,end}` |
| provenance | object | | `{source: manual\|video\|example, videoUrl?}`；视频来源必填 videoUrl；`example`（v0.1 新增）= 设计稿/演示示例菜，构建时排除、不得当真实数据发布 |
| status | enum | | `draft`（缺省）/ `active` / `archived`；只有 active 参与菜单与采购推导 |

## 2. 旧数值引擎的 readiness 关卡

数据不拒绝不完整；按用途设关卡（research-brief-v2 §0），引擎侧 `readiness(dish)` 计算（见 [procurement.md](procurement.md) 与 `packages/core`）：

| 关卡 | 含义 | 判据 |
|---|---|---|
| 能教（teach） | 能出备料单教帮厨 | 所有 component 带 `prep.techniqueRef`，steps 非空 |
| 能排（plan） | 能排进菜单算份数 | `baseServings` 与全部 `components[].qty` 齐备 |
| 能采（buy） | 能算采购 | 所有 `ingredientRef` 指向的食材都有 `purchase` |

这些判据描述旧数值引擎能否计算，不是当前人工排菜/采购的必填门槛。缺量、适量和缺规格仍须保留在人工清单，具体合同见上方当前入口。

## 3. 历史 Git 状态与编辑流程（2026-09-07）

- 状态机收窄为 `draft → active → archived`：**git PR 即人工确认队列**——视频导入的菜一律 `draft`，师傅审 PR、合并即 `active`；无独立 review 状态、无 `version` 字段（git 历史即版本）。
- 编辑入口（2026-09-07 更新）：**v0.3 起师傅用 `/admin` 后台**（排菜单、新食材、手动加菜、发布/回退），后台通过云函数把 JSON 提交进 `data/`（ADR-0007，只准写 `data/**`）；Terry 与 agent 仍可直接改 JSON 提 PR；`python3 scripts/local-validate.py` 与 CI 双闸兜底（schema 校验 + 跨文件引用检查）。视频导入的草稿第一轮仍走命令行 + PR。设计稿：`docs/design/backoffice-v1.html`。
- 同步：线上 = git pull；线下/无网 = 拷贝整个 `data/` 文件夹。**不用 Git LFS**（与拷贝文件夹同步互斥，场景 G 已知坑 #1）；图片源头压缩 + 单图硬上限。

## 4. 历史 JSON 视频导入契约

视频解析 skill **直接输出 `data/dishes/<dish>.json`（status=draft）+ `images/<dish>/` 目录**（契约见 [skills/video-recipe-ingest/SKILL.md](../../skills/video-recipe-ingest/SKILL.md)）：

- 每个配料"被切的几秒"截帧 → `component.prep.image`；每个步骤带 `clip{videoUrl,start,end}`；
- 置信度留在 `components[].confidence`（<0.85 的字段在 PR 描述里列出，人工确认）；
- 技法输出必须是 techniques.json 闭集内的 `techniqueRef`；
- 解析引擎 Gemini 主 / Qwen 备（ADR-0006 裁决），格式与引擎解耦。

## 5. 边界情况

| 情况 | 处理 |
|---|---|
| 菜只有名字 | 合法入库（draft）；readiness 三关卡全红，显示为待办 |
| component 引用不存在的食材 | 本地校验/CI 直接报错（跨文件引用检查）；导入时先补食材或改映射 |
| techniqueRef 不在词表 | 校验报错；解析 skill 必须先扩词表（走 PR）再引用 |
| 食材缺 purchase | readiness「能采」不过；采购引擎归入「未指定供应商」单并告警（procurement.md §4） |
| pcs 食材设了 yield | 校验报错（pcs 不套 yield） |
| 供应商改名 | 改 `ingredient.purchase.supplier` 字符串即可；历史 PO 快照不受影响（这正是字符串化的目的） |
| 图片许可 | image 必须带 `license`（ImageRef；Commons 等外部图另填 `sourceUrl`，自摄/截帧 `own` 可省略）；CC BY-SA 图展示时按许可署名（ADR-0006） |
| 多语言名称缺失 | I18nString anyOf 保证至少一语言；展示走 fallback 链（见 i18n.md）；翻译状态查 translations.lock.json |

## 6. 第一轮开放问题（历史，不直接成为本轮任务）

1. 半成品/子菜谱（递归 BOM，如高汤）是否引入 components 的 `dishRef` 分量类型？当前只支持 ingredientRef。
2. 约 300 种食材的 Wikidata 种子拉取批次与师傅校对工作流（场景 A 脚本即改 QID 清单可复跑）。
3. 词表从 32 补到约 80 项的节奏；刀工 SVG 图集谁来画。
4. 顾客菜单需要的过敏原信息落在哪个字段（EU 14 类，v2 模型暂未收录）——阶段 1 出菜单前定。
