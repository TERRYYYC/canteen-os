---
feature_ids: [team-meals, knowledge-base]
topics: [menu-plan, weekly-suggestions, recipe-classification]
doc_kind: module-contract
created: 2026-12-14
---

# 一周建议：三菜一汤或四菜一汤，全周不重样（08）

依据 [ADR-0013](../adr/0013-kitchen-data-and-weekly-cooking.md) §5 第一条。本文件是 08 的增量合同，不改 [当前工作合同](../current-contract.md) 的其余部分；整合时再并入。

**English.** On the plan page the cook picks days, meals and three or four dishes plus a soup. A preview draws saved recipes so that no dish appears twice in the plan, keeps rows already planned and the cook's locks, and names every missing place by day, meal and kind. The preview writes nothing. Adopting fixes each chosen recipe version with the existing materialization call and adds all rows to the unsaved draft in one change; saving and publishing are unchanged.

## 师傅怎么用

1. 在「排菜」打开计划，点次要操作行的「一周建议」。默认选中计划日期里的周一至周五、午餐、三菜一汤、荤菜至少 1、素菜至少 1，其余不限。可改日期、餐次（早午晚）、模板和两个最少数。
2. 点「生成建议」。页面读取全部已存菜谱，按日和餐次列出每个位置：荤菜、素菜、不限、汤。已排的菜标「已排」，建议标「建议」，缺口写「缺素菜」「缺汤」「缺一道菜（荤素不限）」。上方一行写建议几道、保留已排几道、缺几处和方案编号，下面按类别写短缺。
3. 「锁定」留住一道菜；「换一道」只重抽这一处，被换掉的菜本次预览不再出现，可「恢复」；「换一版」重抽全部未锁定的；在「用方案编号重排」填以前的编号可得到同一周（同样的菜谱和计划）。
4. 「采用到草稿」先把还没排进菜单的菜谱固定当前版本（与「加一道菜」同一调用），全部成功后一次加进草稿。页面提示「已把 N 道菜加进草稿，计划还没保存」。之后照常保存、发布。「取消」关闭预览，计划不变。

## 规则

| 项 | 规则 |
|---|---|
| 候选来源 | `GET /knowledge/recipes` 全量分页（每页 100，跟随 `nextCursor` 到底；游标重复或超过 200 页即报错，不按半份资料生成）。只用已存、未归档的当前版本；收藏候选不出现，也不转存 |
| 稳定身份 | `recipe:<recipeId>`。计划里的知识库菜由固定菜的 provenance 或 `kb-<id>-v<n>` 推出，多个版本算同一道；其他菜用 `dish:<dishRef>` |
| 不重样 | 整个计划已有的菜（任何日期、任何版本）都不再建议；新建议之间也不重复 |
| 菜类 | ADR-0013 §2.3：course 为 soup 进汤位；main/side 进菜位，其中 composition 为 meat 可进荤菜位、vegetable 可进素菜位，其余（mixed、other、未填）只进不限位。staple、dessert、other 不进这两种模板。没有 course 的菜谱不建议，单列「还没有菜类」，不按菜名猜 |
| 已排的行 | 一律保留，从不删改。有菜类的按类别占位；没有菜类的先占不限位并注明「不算作荤、素或汤」；放不下的标「另有」照常保留。计划里原有的重复只提示 |
| 匹配 | 位置为左、菜谱为右的二分匹配。先排汤、荤、素这些必需位，再排不限位，用增广路回溯，填满的位置数最多，不限位不会抢走必需位要的菜。同一类不够时按日期先后排，空出的位置列为缺口 |
| 随机 | 方案编号作种子：候选先按身份排序，再对全部候选洗牌后滤掉不可用的。同编号、同菜谱和同计划结果相同，与知识库返回顺序无关；锁定或排除一道菜不打乱其余的顺序 |
| 锁定 | 锁定项先放。已在计划里排过（`lock-repeat`）、锁了两次、菜谱已不可用（不在库、无菜类、非菜非汤、已换掉）或该餐没有空位，都列出原因，不放、不挪、不重复 |
| 计划在预览中变化 | 保留仍放得下的建议，只重抽冲突处；采用时草稿已变则不写入，按新草稿重排后请师傅再看 |

## 采用与写入边界

- 预览只读：生成、换一版、换一道、锁定、按编号重排、取消都不发写请求。
- 采用逐个固定：目录里已有该版本的直接用；否则走计划页 `materializationAttempt` + 幂等键 + 结果未知时用原请求核实、冲突时回读仓库，与「加一道菜」共用同一份状态。一道被拒（如「没说清」条目未分类）时其余照常固定，草稿不动，列出原因，「换掉这些菜」只重抽这几处；结果未知的可再点采用核实，不重复写。
- 全部成功后重新读目录，核对每道菜已在目录且草稿未变，再用一次草稿修改追加所有行（荤、素、不限在前，汤在后）。保存、发布仍是计划页原有的独立动作。
- 采用与「加一道菜」共用一条固定通道：一方在固定时另一方的按钮不可用，不会交错写入。采用途中页面被重新绘制（如切换语言）时，旧页面不再落改动，草稿不变；新页面提示「上次采用没有完成」，再点采用继续，已固定的版本不再写。
- 实做记录（09）从已保存的计划读，不从预览计次。

## 与 05 的接口（待对接）

分类合同用 ADR-0013 §2.3 的取值。读取位置在 `plan-weekly.ts` 的 `classificationOf()`，暂按 `/recipes` 列表每项的 `classification: {course, composition}` 读取；05 交付后按其确切提交改这一个函数并补对应夹具。05 交付前真实副本里的菜谱都没有菜类，因此不会有建议，只会列出缺口和「还没有菜类」。

## 实现位置

- 算法：`packages/core/src/weekly-suggestions.ts`（纯函数，无存储读写）。
- 预览：`packages/web/src/pages/admin/plan-weekly.ts`、`plan-weekly.css`，计划页首次打开时才加载，不进首屏。
- 接入：`plan.ts` 次要操作行的入口和 host 回调；`plan-form.ts` 的 `addRows`。

## 验证

- `packages/core/test/weekly-suggestions.test.mjs`：合成充足样本（`test/fixtures/weekly-synthetic.json`，41 道，菜名标「合成」）五顿 20 和 25 道、5 道不同汤；六道小库的缺口；同菜换版；稀缺优先；午晚不重复；锁定与各类冲突；换一道；已排保留；跨年周 2026-W53；编号重放。
- `packages/web/test/plan-weekly.test.mjs`：生产计划页加可控传输，分页全读、预览零写入、换一版与锁定、编号重放、取消、采用后保存并重开、固定被拒只换那一道、跨年周采用与保存、锁定项被草稿重复、六道小库的缺口、与「加一道菜」的固定互斥、采用中途重绘后继续且不重复写。测试固定日期，不随运行当天变化。
- 隔离副本的浏览器实测记录不进仓库，见本机项目索引。

## 待定

- 荤素搭配（mixed）目前只进不限位，不算荤菜。若厨房把小荤算荤，可改为 meat 位也接受 mixed。
- 主食、甜点不进模板；以后若要「配一份主食」，另加位置类型。
- 没有菜类的已排行先占不限位，属于容量处理而非分类；05 交付后这类行会变少。
