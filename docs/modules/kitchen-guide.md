---
feature_ids: [team-meals, knowledge-base]
topics: [kitchen-guide, trilingual, prep, mac-local]
doc_kind: module
created: 2026-12-22
---

# 厨房图文速查

Mac 版底栏的「信息」面向主厨、帮厨和采购。打开就是刀工，也可以看蔬菜、肉类。点图看大图，中文、乌克兰语和英文始终同时显示，当前语言排在最前面。其他部署的日常导航不变。参见[页面合同](../design/team-meals-pages/D0-contract.md)与[刀工规则](../design/ingredient-catalog/recipe-cuts.md)。

## 在厨房里使用

1. 用任一种语言搜索。查「蒜」可以对照蒜头、蒜瓣、蒜薹和蒜苗。查「курячі ніжки」会同时列出鸡大腿和小腿。羊排、羊腩各有图卡。名称不确定时，和主厨确认部位。
2. 点开图卡，对照图示和三语用词。切片看厚度，切条看宽度，切段看长度。单位为毫米，具体尺寸看本餐帮厨单。图卡不决定份数、数量、处理阶段或分工。
3. 同一台 Mac 可以复制图卡链接。另一台设备无法直接打开这台 Mac 的本地地址，请用「保存图卡」发送 PNG。浏览器无法写剪贴板时会显示可复制的地址。「打印」打印当前分类或搜索结果。
4. 页面返回和浏览器返回均可回到近期搜索。搜索词只留在当前标签页的内存中，最多保留 16 个列表，刷新后清空。直接收到图卡链接时，返回相应分类。

## 素材与数据

| 内容 | 来源与用途 |
|---|---|
| 43 个刀工词条 | [刀工词表](../../packages/web/src/pages/cut-labels.ts)与主厨选择器和[帮厨单](../../packages/web/src/pages/prep-handoff.ts)共用，标识对应 [PrepAction](../../schemas/prep-board.schema.json)。28 种显示量哪一维，其他 15 种不显示尺寸。每种都有独立原创 SVG。 |
| 32 种蔬菜及香料、20 种肉类及部位 | [速查食材](../../packages/web/src/pages/guide-ingredients.ts)复用[食材词库](../../packages/core/src/kitchen-catalog-terms.ts)的译名，额外别名仅供搜索。四张 AI 生成的食材示意图按固定位置取图，布局见[图卡索引](../../packages/web/src/pages/guide-catalog.ts)。它们没有使用私人菜谱或视频画面。 |
| 对照实物 | 示意图不保证品种、分割规格或当地叫法。肉类详情可手动打开加拿大食品检验局的[猪肉](https://inspection.canada.ca/en/food-labels/labelling/industry/meat-and-poultry-products/meat-cuts/pork#domc)、[牛肉](https://inspection.canada.ca/en/food-labels/labelling/industry/meat-and-poultry-products/meat-cuts/beef#domc)、[羊肉](https://inspection.canada.ca/en/food-labels/labelling/industry/meat-and-poultry-products/meat-cuts/lamb#domc)或[禽肉](https://inspection.canada.ca/en/food-labels/labelling/industry/meat-and-poultry-products/meat-cuts/poultry#domc)英文示图。未内嵌外站图片。 |

图卡地址如 `#/guide/meat/lamb-ribs`。仅识别现有分类和固定词条，忽略计划和餐次参数。直接打开无需等待读取菜单，已有登录的设备会在后台确认导航权限。速查没有写接口，也不保存食材对应关系、修改菜谱或发出备料任务。退出信息页后按原有授权访问厨房业务。

## 导出独立版与验证

在装好仓库依赖后，从项目根目录执行下列命令。导出文件仅含通用图文和浏览器交互代码。离线时外部对照链接需要等恢复网络再打开。

```sh
node packages/web/scripts/export-kitchen-guide.mjs > kitchen-guide.html
pnpm -C packages/web typecheck
node --test packages/web/test/guide-*.test.mjs packages/web/test/kitchen-guide.test.mjs
```

请在浏览器里打开独立文件。系统的附件预览器可能禁用脚本，遇到这种情况可改用 PNG 或纸质版。离线导出文件按当时的词表生成，将来修改术语或替换示意图后需重新导出。

## 待厨房核实

请熟悉当地采购叫法的主厨和帮厨对照实物核实乌克兰语词条，尤其是羊的前后腿、羊腩和猪肉部位。同一食材在不同菜中可能用不同切法，只有主厨保存到特定菜谱的设置才作为后续备料参考。
