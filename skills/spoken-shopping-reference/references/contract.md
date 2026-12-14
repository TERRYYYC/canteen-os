# 本单参考量 Skill 的工作文件与命令

服务端的字段、路由、判定顺序和错误码在[本单参考量合同](../../../docs/modules/shopping-reference.md)。这里只写 Skill 自己的东西：命令、工作文件、退出码和提交的样本。全是造出来的数据。

## 命令

| 步骤 | 命令 | 读 / 写 |
|---|---|---|
| 导出 | `template --list <编号> --out <录入表.json\|csv>` | 只读，`GET /shopping-list/:id/reference-template` |
| 预览 | `preview --list <编号> [--transcript "<原话>" \| --transcript-file <文件>] [--sheet <填好的录入表>] [--whole-row <行号>] [--row <行号>] --out <预览.json>` | 只读，`GET …/reference-template` 加 `POST …/reference/preview`（带 `--whole-row` 或 `--row` 时两次） |
| 确认 | `confirm --list <编号> --preview <预览.json> --yes` | 唯一的写入，`POST /shopping-list/:id/reference` |
| 读回 | `show --list <编号>` | 只读，模板加 `GET /source/shopping-list/:id` |

- `--api-base <地址>` 或环境变量 `CANTEENOS_API_BASE`；钥匙只从环境变量 `CANTEENOS_TOKEN` 读。
- 退出码：`0` 完成；`2` 用法不对、没有钥匙、没加 `--yes`，或 `--whole-row`、`--row` 没有对上各自的行；`3` 预览还有要补的行，没有可确认的内容；`4` 服务拒绝、录入表对不上或连不上。只有 `0` 可能伴随过写入（`confirm`）。
- 命令行不判读任何一句话，也不自己算摘要：裁决、摘要和保存都来自 Worker。它只做三件事：取服务端新切的表，把填好的三个格按行标识放回去，把预览里 `ready` 的行原样交给确认接口。
- `--row <行号>`（只和 `--transcript` 一起用）：口述里的名字有两行同名，服务端答 `ambiguous-row` 并列出候选。师傅说是哪一行后加它重新预览。命令把第一次预览里这个名字和选中的行号作为 `picks` 连同原话再交服务端，要求这个名字不再待选。它是选择，不是手填：选中的行仍按原话的日期和餐次裁决，跨了几餐的行会停下（`row-scope-wider`），那时再加 `--whole-row`。不是候选里的行就退出 `2`。
- `--whole-row <行号>`（只和 `--transcript` 一起用）：一行合并了多餐、口述只说其中一餐时，服务端把这一行拦下并展开来源（`row-scope-wider`）。师傅确认这个数作用于整行后加它重新预览。命令取第一次预览里那一行听到的数（或建议值），作为这一行的手填值连同原话再交服务端裁决，要求答回来正好是这一行、同一个操作、同一个数；预览文件里记 `wholeRow`。对不上被拦下的行就退出 `2`。
- 依赖 `packages/core/dist` 的 CSV 列名与合并规则，先 `pnpm -C packages/core build`；测试另需 `pnpm -C packages/worker build`。

## 录入表（输入草稿）

JSON 就是服务端导出的 `template` 原样（`format: shopping-reference-draft/1`）。CSV 的九列和 core 的 `REFERENCE_CSV_COLUMNS` 相同：

```
原单序号, 菜谱, 食材, 本次参考数值, 单位, 操作, 原方（只读）, 清单行标识（只读）, 快照（只读）
```

- 可填的只有「本次参考数值」「单位」「操作」：`set` 配正数和规范单位；`clear` 两格留空；`keep` 两格留空。空白不等于零。
- 身份是 `清单编号 + 完整基准 + 清单行标识 + 快照集合`。CSV 的快照有多条时用 `|` 连接。复制、排序、改菜名都不改变身份；阅读列以服务端为准。
- 导入先核范围：录入表里的完整基准必须等于清单当前基准，否则停下（`清单的范围变了`），不悄悄换过去。CSV 的清单编号和基准取自同名 `.json` 原件（导出 CSV 时一起写出）；没有原件、原件不是这份清单的、或和 CSV 不是同一次导出的，都停下。
- 对不上就停，不猜：列名不同、列数不同、某行不在清单里、清单的某行缺失、一行出现两次、一行都没填。清单在导出后保存过也停，范围没变、行都对得上也停：提示说出导出时和现在的保存版本、填过的行，不换成最新的清单去裁决（`录入表导出后清单保存过`）。
- 禁止把录入表交给 `POST /shopping-list/:id`（整份清单保存）。

## 预览文件（`shopping-reference-confirm-draft/1`）

```json
{
  "format": "shopping-reference-confirm-draft/1",
  "listId": "shop-2026-12-14-skill0001",
  "shoppingListVersion": "2",
  "expectedBlobSha": "<切表时清单的 blob>",
  "basis": { "sourceRevision": "<40 位>", "selection": [{ "date": "2026-12-14", "mealType": "lunch", "menuPlanRef": "menu-week-fixture" }] },
  "requestId": "ref-<UUID>",
  "previewDigest": "<服务端给的 sha256>",
  "preview": { "format": "shopping-reference-preview/1", "ready": true, "changes": [], "notes": [] },
  "readback": "<念给师傅听的全文>",
  "sheetUsed": "<用了哪份录入表，或 null>",
  "transcriptUsed": true,
  "wholeRow": { "row": 3, "label": "<食材名>", "ingredientRef": "<清单行标识>", "uses": [{ "date": "2026-12-14", "mealType": "lunch", "dish": "<菜名>", "covered": true }] }
}
```

- `requestId` 每次预览新生成，确认和它的重试沿用。`transcriptUsed` 只是是否用了原话，不存原话本身；`preview.changes[].quote` 和 `notes[].quote` 里有服务端听到的句子，所以预览文件只留在本机（权限 `0600`），不提交、不外发。
- `wholeRow` 只在用了 `--whole-row` 时有：记下师傅确认整行的那一行和它的来源，是回答的记录，不是清单里的字段，确认时不发送。
- 确认只取 `preview.changes` 里 `status === "ready"` 的行，每行映射成四个字段：`ingredientRef`、`snapshotRefs`（v2）、`operation`、`quantity`（仅 `set`）。`origin` 是预览的说明（`dictation` 口述、`manual` 手填），不发送、不保存。
- 改过的预览文件过不了摘要校验：`400 invalid_selection`「确认的行和预览不一致」。把已经保存过的 `requestId` 换到另一份内容上：`409 request_mismatch`。

## 提交的样本（`fixtures/`）

由真实 Worker 加真实命令行生成，全部是造出来的厨房（两道菜、八行；前四份一次午餐，最后一份同一道菜另有当晚晚餐）：

| 文件 | 内容 |
|---|---|
| `lunch-sheet.csv` | 导出的空白录入表，三个可填的格全空、全是 `keep` |
| `readback-main.txt` | 主帖那句「十二月十四日午餐，古法羊腩煲的羊腩，这次参考三公斤。萝卜先不改。」的读回 |
| `readback-missing-unit.txt` | 「羊腩 3」：待补单位，不默认公斤 |
| `readback-ginger.txt` | 「姜来两块」：同名两行先列菜名，单位要确认，建议是「2 个」而不是换成克 |
| `readback-scope-wider.txt` | 「这次午餐羊腩参考三公斤」而羊腩一行午晚都用：展开来源并停下，说明两种回答 |

改了命令行或文案后重生成并核对差异：

```bash
UPDATE_FIXTURES=1 node --test skills/spoken-shopping-reference/scripts/reference.test.mjs
```

样本里的 `基于已保存的 <blob>` 取决于夹具内容，夹具不变它就不变（两次生成逐字节相同）。
