---
feature_ids: [team-meals, knowledge-base]
topics: [deployment, mac-local, publishing, operations]
doc_kind: runbook
created: 2026-10-20
---

# 在 Mac 上录入、排菜、发布（#196）

## 日常本机运行

在仓库根目录执行 `pnpm mac:start`。菜单保存和发布现在都在 Mac 完成。旧配置里的角色、知识库路径和端口可继续使用。新配置只需三项角色哈希、`KNOWLEDGE_BASE_URL`、`KB_MODE`、`WORKER_PORT`、`WEB_PORT` 和 `ALLOWED_ORIGIN`；由脚本启动知识库时再指定 `KB_DATA_DIR`。配置文件仍放仓外且权限为 600。本机模式忽略旧 GitHub、Pages 和 DeepL 配置。

默认工作菜单位于 `~/Library/Application Support/CanteenOS/menu-store/repository`，只在第一次启动时从本地 checkout 的 HEAD 初始化，无远端。每次保存写入本机版本，点发布后才生成新的菜单、备料和采购投影（本机当前发布目录为 `menu-store/current`，网页路径为 `/data/`）。重启沿用已有菜单和发布版本；备份时保留整个 `menu-store` 和原 SQLite 知识库。可用仓外绝对路径 `LOCAL_STORE_DIR` 指定独立菜单目录。

打开 Mac 桌面的「CanteenOS」即可进入「菜谱库」。在同一标签页用底部的「菜单、菜谱、备料、采购」切换，左上角的「更多工具」保留其他操作。原管理员链接继续有效。新开普通[本机菜单](http://127.0.0.1:5180/#/menu)链接不会继承登录，只能看到已发布的计划。

1. 在「菜谱库」输菜名或食材，一次查已入库和待整理的做法。点「待整理」行的菜名可以看食材和做法，想保留就点「存为菜谱」。在「待整理 → 管理个人收藏」还可搜作品文字、作者或作品编号。

   点「＋ 新建菜谱」、已入库的菜名或「存为菜谱」后，在表格上方选录入语言。可以先用「中文」填菜名、食材和步骤，再点「English」或「Українська」补译文，一起保存。灰字只供参考，不会自动翻译或写入。右上角切换界面语言不会改变正在填写的语言。
2. 在「菜单」上方选一周，就能看到团队保存的菜单。还没发布的周标为「计划中」。已发布的周有新改动时，团队看新版，普通访客仍看上次发布的版本。点菜单上的菜名看原配方和步骤。
3. 在「菜单 → 排菜」选择周和日期，用已录入的中文、英文或乌语菜名筛选后选择菜品，点日期下方的餐次可以调整。点「加一道菜」才会添加一行。从「待整理」添加还会把它存为菜谱并固定本次版本。份数未知时保留空白。
4. 点「保存计划」后，师傅和采购打开同一周就能看菜单、备料、建清单。已有的采购清单保留原来选定的餐次、版本和采购判断。若要更新访客看到的内容，点「去发布」核对全部改动，再点「发布」。只存菜谱不会自动把菜排进某一天。

5. 在「采购」里打开或新建清单，按表格逐行标记。「参考量」列标出原方、食堂配方或本次备料量。要买多少看「预计采购」列。显示「待定」时，点食材查看每道菜的原记录和缺项。复制给菜贩时只带上标记「待买」且还没买的项目，缺少完整估算的写「数量待定」。

### 从菜谱打开抖音原作品

在「菜谱库」点已入库的菜名，或展开「待整理」的一行，点「抖音原视频」或「抖音原图文」即可在新标签页打开作品。原页面保留当前输入。手写菜谱可在「来源资料 → 来源网址」填入标准作品网址，点「添加这份资料」再保存菜谱。

在「备料」选中一道菜，展开「配方资料与来源」即可打开这版菜谱的原作品。历史版本、团队菜单和采购单里的菜品详情也按当时保存的版本找作品。新版更换或移除来源后，旧菜单仍用旧版。找不到对应记录、作品不唯一或网址无效时，页面不显示快捷入口。旧菜资料里的抖音片段只显示起止时间。

师傅、管理员和采购都能打开对应的抖音作品。想看下载到本机的原片，师傅和管理员可在「待整理 → 管理个人收藏」展开作品，点「播放本机原片」。访客菜单不读取知识库，也不会获得这项新增链接。抖音站内的登录和播放条件由平台决定。

本机 Worker 给采购的菜谱详情、修订和保存响应以及待整理列表的每一行只增加可选的只读字段 `douyinUrl`。它位于 `recipe` 或 `candidateSummary` 外，不写回菜谱。菜谱只取该修订引用的抖音来源，待整理只取该候选所属作品。手工登记的网址必须是完整的作品页。导入的收藏还要与已记下的作品类型和编号一致。仅接受 `https://www.douyin.com/video/<编号>` 或 `https://www.douyin.com/note/<编号>`，编号为 15 至 22 位数字，不带参数或片段。收藏原文、原片、参考图和来源记录仍受原权限保护。

### 采购账号

采购和师傅继续用原有入口，不用换账号。两人都能搜「白菜」找到同一批配方，存菜谱、排菜、发布、看备料及接着处理已存采购清单。个人收藏、原片和证据只向师傅和管理员开放。未设正式菜照时，师傅和管理员可以在菜谱库和团队菜单看到原片参考图。采购和访客看不到这些参考图。采集和回退仍由管理员操作。

采购修改菜谱时，改名、调序或补用量都会保留关联的「没说清」记录。删除食材或步骤后，新版只保留仍有对应行的记录和原本针对整道菜的记录。若一条记录同时指向食材和步骤，删掉其中一项后仍保留另一项的关联。删掉步骤的配图和视频片段转为参考资料。旧版保留完整原文和关联。

登录后，本机服务用 `GET /local/capabilities` 确认团队工作范围和个人收藏访问范围，用 `GET /local/plans` 返回同一工作版本的菜单目录。两项结果都不写入浏览器持久缓存。会话变化后清除目录。打开菜单、菜品或备料时重新核对保存版本，切回标签页也会检查更新。正在编辑的排菜或采购清单不会被后台刷新覆盖。

## 把抖音「吃的」导入收件箱

在「菜谱 → 收藏与草稿」，管理员点「解析『吃的』收藏夹」即可开始。页面显示进度和逐类数量，关闭网页仍可继续。导入新 CSV 后再点一次就会处理新增作品。终端入口在运行应用的同一工作副本：

```sh
pnpm mac:favorites --apply
```

收件箱可以搜索口播和字幕，点时间可重播对应原片。要用不同的本机语音模型复查仅有原文的视频，可执行 `pnpm mac:favorites --reread-sources --asr-model /本机/模型目录 --apply`。中断后重复同一命令会接续，已有菜谱和图文会保留。

命令读取 4391 知识库里的「吃的」目录。要添加新收藏，可带该收藏夹导出的 CSV，以及导出当时页面显示的作品数：

```sh
pnpm mac:favorites --csv ~/Downloads/吃的.csv --claimed-count 264 --apply
```

这里的 264 仅为示例，运行时填实际数。CSV 使用[现有收藏导入器](../../../services/knowledge-base/scripts/import-douyin-favorites.py)的列格式。相同作品按抖音作品 ID 去重。若网页显示总数和导出行数不同，仍可处理已获得的行，差额需要补录。

- 视频使用 F2 取完整原片，核对校验和，用本机 Whisper 转写、Vision 识字并按时间保留原文。Apple Intelligence 阅读材料后给出带引用的候选。证据不足的条目也能在收件箱查看原片和识别结果。团队成员可把草稿存为菜谱。
- 图文收藏逐页识字，连同作品正文进入收件箱。点「查看本机原图」可按页翻看缓存图片。读过原图的整理者可在对应缓存目录提供带原文引用的 `recipe.json`；导入器校验引用后创建候选。
- 在 `~/.config/canteenos/favorites.json` 配置 `cache`、`f2-python`、`f2-source`、`asr-python`、`asr-model` 五个本机路径，也可通过同名命令行参数提供。缓存放仓库外。视频解析使用项目原有 F2、ffmpeg、Whisper 运行环境，主 Python 需有 Pillow，本机 Swift 需支持 FoundationModels 的图片输入；模型与语音包需预先就绪。
- `--prepare-only` 下载并处理原片；省略 `--apply` 会校验结果。用 `--work-id 作品编号` 重试单条，或按原目录序号加 `--from-index 54 --to-index 80` 处理一段。
- 全批每处理一条就更新缓存里的 `folder-report.json`，记录候选、仅有证据、已处理及失败原因。整批中断后重跑会对照本机收件箱保留已完成条目，只处理失败、新增和缺少结果的作品。需要重新审读仅有原文的作品，可用单条命令。可在收件箱按菜名、作品文字、作者或抖音作品编号查找；尚无菜谱的作品也可打开原文。原片、识别材料和数据库都留在本机。

## 历史托管模式

仅显式指定 `--hosted` 才选择 GitHub 配置，`--rehearsal` 选择旧演练。以下为采用 GitHub 发布时的操作记录。

部署方式见 [#157](https://github.com/TERRYYYC/canteen-os/issues/157)：录入、排菜、发布都在 Terry 的 Mac 上做；大家扫二维码看 GitHub Pages；远端服务器只存备份。

```
网页 127.0.0.1:5180 ──► Worker 127.0.0.1:8787 ──► 知识库 127.0.0.1:4391
                                   │
                                   └──► GitHub（写 main、触发 build-deploy.yml）──► Pages ──► 大家扫码看
```

- 三样都在 Mac 上，只听本机（127.0.0.1）。手机、别的电脑连不上，这是故意的。
- 发布写进 GitHub 仓库的 main，Pages 自动更新。
- Mac 关了，Pages 上已经发布的照常能看；只是不能录入、发布。
- 线上 Pages 还是只读的（没配 `VITE_WORKER_URL`），这次不改。

标「**Terry 做**」的步骤要用 Terry 本人的 GitHub 账号，Claude 不经手。其余每一步都在本机实际跑过，记录在[演练记录](rehearsal-2026-10-20.md)。

## 为什么用 Node 跑 Worker，不用 `wrangler dev`

- 用的是同一份 Worker：`packages/worker` 编译出的 `dist/index.js`。仓库的 Worker 测试本来就在 Node 里跑它。
- 不加依赖：wrangler 不在仓库依赖里，要另装它和 workerd。Node 24.18 本来就为知识库装了。
- 不受 Cloudflare 免费版的限制（每次 50 个子请求、10 毫秒 CPU）。固定一道菜要写很多文件，这也是 #157 不放 Cloudflare 的原因。
- 能自己管住门：只绑 127.0.0.1、只认本机网页这一个来源、启动前检查配置。
- 网页先编译好，再由一个只发编译产物的小服务发出去，不起 Vite 开发服务器：开发服务器能经 `/@fs/` 读整个仓库目录（#199 审查）。

核对过的几点：

| 要求 | 结果 |
|---|---|
| 连本机知识库 | Worker 只认 `http://127.0.0.1:4390–4392`；本机用 4391（正式）、4392（演练）。配置不许写 4390：那是连远端的隧道 |
| 调 GitHub API、触发发布 | Node 自带的 fetch 直接连 api.github.com；发布照旧 dispatch `build-deploy.yml` |
| CORS | 本机来源 `http://127.0.0.1:5180` 只写在本机配置里。`wrangler.toml` 的 `ALLOWED_ORIGIN` 不变，线上不放宽 |
| 只听本机 | 知识库、Worker、网页都绑 127.0.0.1。Worker 还拒绝别的 Host 和别的来源 |

## 第一次怎么配

### 1. 装依赖

Node 要 24.18 或更新（`node --version`）。在仓库根目录：

```bash
pnpm install --frozen-lockfile
```

```bash
npm --prefix services/knowledge-base ci
```

### 2. 建 GitHub token（Terry 做）

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token。
2. Resource owner 选本人。Repository access 选 **Only select repositories**，只勾 `TERRYYYC/canteen-os`。
3. Repository permissions 只给两项：**Contents = Read and write**、**Actions = Read and write**。
   - 不给 Workflows。Metadata 只读是 GitHub 自动带的。
4. 有效期最长一年。到期日写进 [ops-checklist §1](../week-43/ops-checklist.md#1-pat有效期与轮换) 的登记表，日历提前 30 天提醒。
5. 复制 token（只显示一次）。不贴进对话、issue、截图。

### 3. 生成三把钥匙

照 [ops-checklist §2](../week-43/ops-checklist.md#2-令牌泄露改一个-secret--重发链接) 的命令，每个角色做一遍（chef、buyer、admin）：

```bash
set +x
role_token="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
printf %s "$role_token" | openssl dgst -sha256 -r | cut -d' ' -f1
```

- 第二行打出 64 位十六进制，填进配置里的 `TOKEN_HASH_<角色>`。
- 钥匙本身（`$role_token`，43 个字符）拼成链接 `http://127.0.0.1:5180/#/admin/t/<钥匙>`，存进密码管理器。
- 存好以后 `unset role_token`。
- 日常用管理员钥匙。只有管理员钥匙能「回到这版」。
- 师傅不开后台（#157）。采购员在线保存是第二步，buyer 钥匙现在不用发，但三个哈希都要填。

### 4. 填配置

配置放在**仓库外面**，只有自己能读：

```bash
mkdir -p ~/.config/canteenos
```

```bash
cp packages/worker/.dev.vars.example ~/.config/canteenos/mac-local.vars
```

```bash
chmod 600 ~/.config/canteenos/mac-local.vars
```

打开 `~/.config/canteenos/mac-local.vars`，填：

- `GITHUB_PAT`：第 2 步的 token。
- `TOKEN_HASH_CHEF` / `TOKEN_HASH_BUYER` / `TOKEN_HASH_ADMIN`：第 3 步的哈希。
- 知识库，两种选一种（见下面「接上 #195 的知识库」）：
  - 由脚本来起：`KB_MODE=start`，`KB_DATA_DIR=` 那份库的数据目录。
  - 知识库已经在跑：`KB_MODE=existing`，不填 `KB_DATA_DIR`。
- 其余照模板，不用改。

- 不要放进仓库里（包括 `packages/worker/.dev.vars`）：仓库里的文件可能被别的程序原样发出去。
- 配置在仓库里，或者别人也能读，脚本会拒绝启动。
- 想放别处也行，启动时加 `--config <文件>`，同样要在仓库外、`chmod 600`。

### 5. 检查

```bash
pnpm mac:check
```

全是 ✓ 才能启动。打 ✗ 的照提示改。提示里不会出现 token 或哈希。

## 接上 #195 的知识库

#195 把本机那份装着 49 道的库升级、备份。它交付后，按它的**本机交接说明**选一种：

- **交接说明里知识库已经在 4391 上跑**（比如另开了窗口）：`KB_MODE=existing`。脚本只检查它活着，不起、不停它。
- **要由脚本来起**：先停掉原来那个，再填 `KB_MODE=start`、`KB_DATA_DIR=<交接说明里的数据目录>`。数据库不在 `KB_DATA_DIR/knowledge.sqlite` 时再填 `KB_DB_PATH`。
  - 目录里没有数据库文件，脚本会拒绝启动，免得在空目录里新建一个空库。

同一份数据只能有一个知识库在跑。

## 每天怎么用

### 启动

```bash
pnpm mac:start
```

- 先编译 Worker 和网页（网页放临时目录，停的时候删掉），再依次起知识库、Worker、网页，最后打出「都起好了」。编译要十几秒。
- 打开 `http://127.0.0.1:5180/#/admin/t/<管理员钥匙>`。打开后地址栏里的钥匙会被抹掉。
- 地址只用 `127.0.0.1`，不用 `localhost`：来源对不上，Worker 会拒绝。
- 拉了新代码再启动后，页面顶上如果出现「有新版本，点此刷新」，点一下。

### 停

- 在启动的那个窗口按 **Ctrl+C**，看到「都停了」。关掉这个终端窗口也会一起停。
- 任何一个自己停了，另外两个也会停，窗口里会写是哪个。
- `KB_MODE=existing` 时，知识库不归脚本管，不会被停。

## 存为菜谱 → 补用量 → 排菜 → 发布

1. **存为菜谱**：后台首页 → 菜谱知识库 → 收藏收件箱 → 点那道菜 → 「存为菜谱」→「打开菜谱」。
2. **补每份用量**：每一行填「每份多少」、单位、出处。
   - 出处选「实称」或「指定」时，还要写谁、哪天。发布出去只写「chef」，名字留在知识库。
   - 点「保存菜谱」，版本号加 1（v1 → v2）。
   - 「视频里没说清」的条目要先分好类（#184），没分类的固定时会被拒。
3. **排进菜单**：菜谱页点「排进菜单」，看到「已固定菜谱版本 vN」→「继续选择菜单日期与份数」。
   - 如果「选择菜品」里没有刚固定的那一版，**刷新一次页面**（演练里每次都遇到，见 #200）。
   - 选菜、日期、餐次 →「加一道菜」→ 填份数 →「保存计划」，看到「已保存」。
4. **发布**：「去发布」→ 看「还没发布的改动」→「发布」。四步都打勾，写「上线了」。

保存和发布是两步：只保存不发布，大家看不到。

## 怎么确认 Pages 已经更新

打开（`?t=` 后面随便一串数字，**一定要带**，见 [ops-checklist §3.1](../week-43/ops-checklist.md#31-前台打不开--白屏代码或部署的问题)）：

```
https://terryyyc.github.io/canteen-os/data/build.json?t=20261020
```

- `commit` 的前 7 位，和发布页「发布记录」最上面那条一样。
  - 配了 DeepL 机翻时，Actions 会再加一个译文提交，`commit` 是那个译文提交。
- `plans` 里有这周的计划（比如 `week-2026-43`）。
- 还是旧的：等一两分钟再看；再看 GitHub 的 Actions 页面那次 Build & Deploy 是不是绿的。
- 手机上：扫码打开备料、菜单、采购，看到这周的菜（二维码核对见 #197）。

## 出错怎么回退（ADR-0007 §7）

**数据发错了**（份数、菜排错）：

1. 用管理员钥匙打开发布页 → 「发布记录」→ 在对的那一版点「回到这版」→「退回」。
2. 这会在 main 上新加一个 `revert(data)` 提交，只动 `data/`，不改历史，**不会自动上线**。
3. 再点一次「发布」，再按上一节确认 Pages。

师傅钥匙不能回退（403）。

**后台用不了**：在 GitHub 网页上把 `data/` 里那几个文件改回去，正常提交（[ops-checklist §3.2](../week-43/ops-checklist.md#32-数据不对回退-data)）。

**页面坏了（代码问题）**：走 git revert，不经过 Worker（[ops-checklist §3.1](../week-43/ops-checklist.md#31-前台打不开--白屏代码或部署的问题)）。

**常见提示**（完整对照见 [ops-checklist §3.3](../week-43/ops-checklist.md#33-后台报错对照表http-状态照-adr-0007-5)）：

| 看到 | 怎么办 |
|---|---|
| 「这个网页来源不能用本机 Worker」 | 地址用了 localhost 或端口不对，改用 `http://127.0.0.1:5180` |
| 「链接失效了，找 Terry 要新的」 | 钥匙和配置里的哈希对不上：重新打开钥匙链接，或核对哈希 |
| 「GitHub 那边出问题了…」（502） | 先看 PAT 是不是到期、权限对不对（ops-checklist §1） |
| 「菜谱知识库尚未连接」/ 读不到知识库 | 知识库没在跑：看启动窗口，`pnpm mac:check` |
| 「发布功能暂时关着」 | 配置里 `PUBLISH_MODE=off`（测试分支时就是这样） |
| 网页一直转圈 | 看启动窗口，Worker 还在不在；不在就 Ctrl+C 后重新 `pnpm mac:start` |
| 「配置文件不能放在仓库里面」/「别人也能读」 | 照第 4 步挪到 `~/.config/canteenos/mac-local.vars`，`chmod 600` |

**钥匙泄露**：照 ops-checklist §2 生成新钥匙，改 `mac-local.vars` 里对应的哈希，Ctrl+C 后重新启动。旧链接马上失效。

**换 PAT**：照 ops-checklist §1 建新 token，改 `mac-local.vars` 里的 `GITHUB_PAT`，重新启动（不用碰 Cloudflare）。

**token 可能被看到了**（配置文件曾经放进仓库、被发到别处、截了图）：当作泄露，照上面换 PAT 和钥匙。

## 第一次真实发布（Terry 做）

开发期间没有往 main 写过任何数据。第一次往真仓库写，按这个顺序：

1. #195 交付后，照上面「接上 #195 的知识库」改好配置，`pnpm mac:check` 全 ✓。
2. **先只试写入（可选，推荐）**：
   - 在 GitHub 上从 main 建一个测试分支，比如 `mac-worker-trial`（Worker 不会自己建分支）。
   - 配置改成 `GITHUB_BRANCH=mac-worker-trial`、`PUBLISH_MODE=off`。脚本不允许测试分支配别的发布方式：在测试分支上发布，`build-deploy.yml` 会把它发到正式 Pages。
   - 启动，把一道已保存的菜「排进菜单」，再存一个计划。到 GitHub 上看这个分支多了 `data(knowledge)`、`data(plan)` 两个提交，尾部有 `X-CanteenOS-Role`。
   - Worker 的提交只动 `data/`、都带 `[skip ci]`；ci、build-deploy 只认 main 和 PR，所以测试分支上不会跑任何 workflow。不要从它开 PR。
   - 用完删掉：GitHub 仓库 → Branches → 删 `mac-worker-trial`，或者 `git push origin --delete mac-worker-trial`。
   - 这一步只证明 token 能写；发布要到下一步才第一次真跑。
3. **正式**：配置改回 `GITHUB_BRANCH=main`、`PUBLISH_MODE=dispatch`，重新启动。排真实的一周，发布，按「怎么确认 Pages 已经更新」核对。
4. 在 #196 记结果，只写：保存的提交、计划 id、Actions run、Pages 上 `build.json` 的 `commit`。不写 token、钥匙、本机路径。

## 演练（不碰真实仓库）

用假 GitHub 和临时空知识库（4392）再走一遍。`<演练目录>` 放在仓库外面。

```bash
mkdir -p <演练目录>/kb <演练目录>/tmp
```

```bash
TMPDIR=<演练目录>/tmp node scripts/mac-local/rehearsal-github.mjs --port 4480
```

另开一个窗口。复制模板成 `<演练目录>/rehearsal.vars`，`chmod 600`，钥匙另生成一套，再改这几项：

```
GITHUB_PAT=rehearsal
GITHUB_API_BASE=http://127.0.0.1:4480
PAGES_BASE_URL=http://127.0.0.1:4480/canteen/
KNOWLEDGE_BASE_URL=http://127.0.0.1:4392
KB_DATA_DIR=<演练目录>/kb
```

```bash
node scripts/mac-local/start.mjs --config <演练目录>/rehearsal.vars
```

```bash
node scripts/mac-local/rehearsal-seed.mjs
```

然后照上面的步骤走。看结果用 `http://127.0.0.1:4480/canteen/data/build.json?t=1`。假 GitHub 一停，演练的数据就没了。

## 文件

| 文件 | 做什么 |
|---|---|
| `packages/worker/.dev.vars.example` | 配置模板；真值放仓库外的 `~/.config/canteenos/mac-local.vars` |
| `scripts/mac-local/start.mjs` | 一键启动、检查、一起停（`pnpm mac:start` / `pnpm mac:check`） |
| `scripts/mac-local/worker-server.mjs` | 用 Node 跑 Worker，只听本机 |
| `scripts/mac-local/web-server.mjs` | 只发网页编译产物的小服务，只听本机 |
| `scripts/mac-local/config.mjs` | 读配置、逐项检查 |
| `scripts/mac-local/rehearsal-github.mjs` | 演练用的假 GitHub + 假 Pages |
| `scripts/mac-local/rehearsal-seed.mjs` | 往演练知识库（只认 4392）放一道造的菜 |
| `scripts/mac-local.test.mjs` | 这些脚本的测试 |
