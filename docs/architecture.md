# 架构与数据模型

## 总体形态

单个 Chrome MV3 扩展，本地优先，没有服务器：

| 部分 | 位置 | 职责 |
|---|---|---|
| 后台 Service Worker | `src/background/` | 监听导航事件，写入访问记录、网站档案、关键词；处理收藏消息 |
| Google 结果页脚本 | `src/content/serp.ts` | 在 SERP 右下角放「收藏关键词」按钮（Shadow DOM 隔离） |
| 弹窗 | `src/popup/` | 当前网站 / 关键词的一键收藏，今日统计 |
| 看板 | `src/dashboard/` | 扩展内页面，直接读 IndexedDB |
| 设置页 | `src/options/` | 排除域名、推测窗口；导入备份、清空数据 |
| 研究工具页脚本 | `src/content/tool.ts` | sim.3ue / Similarweb 上，点击关键词列表某行的域名时读取同一行的关键词 |
| 存储 | IndexedDB `signaltrail` | 后台、弹窗、看板同源共用；内容脚本只能通过消息访问 |

**为什么看板放在扩展里而不是独立网站**：数据就在扩展的 IndexedDB，同源直接读，不需要服务器、登录和跨域。以后需要多设备同步再加后端。

## 数据模型（`src/lib/types.ts`）

| 对象 | 存储 | 键 | 说明 |
|---|---|---|---|
| Visit | `visits` | 自增 id | 一次顶层页面提交。原始事件，只会补写 title / dwellMs |
| Website | `websites` | 可注册域名 | 去重后的网站档案：首页 Title、首次/最近访问、访问次数 |
| Keyword | `keywords` | 规范化关键词 | 搜索次数、首次/最近时间、`fromDomain`（推测的发现来源） |
| Favorite | `favorites` | `site:域名` / `keyword:关键词` | 主动收藏，重复收藏只更新时间，不重复建档 |

索引：`visits` 有 `ts`、`domain`、`query`、`viaQuery`；档案类有 `firstSeen`、`lastSeen`。

**网站档案键**用 tldts 的可注册域名（`app.higgsfield.ai` → `higgsfield.ai`），并开启 private 后缀，`foo.vercel.app` 不会和别的 vercel 站合并。

## 研究工具（sim.3ue / Similarweb）

sim.3ue.co 是 Similarweb 的镜像站，和 `pro.similarweb.com` 用同一套 hash 路由（`#/路径?参数`）。适配器在 `src/lib/tools.ts`，新增工具在 `TOOLS` 里加一项并补测试。

| 页面 | 识别规则 | 记录 |
|---|---|---|
| 关键词页 | hash 参数 `keyword=` | 工具关键词（`toolKeyword`），关键词档案 `toolCount` +1，不加 Google `searchCount` |
| 网站分析页 | 路由含 `websiteanalysis` 且有 `key=` | 被分析网站（`toolDomain`），网站档案 `analyzedCount` +1；没打开过也建档，`visitCount` 为 0 |
| 其他页 | — | 一条工具访问 |

- 工具页本身**不算访问网站**，不建 `3ue.co` 档案，也不作为关键词的「来源网站」；分析过的网站才是。
- 同一标签里同一关键词换筛选、同一网站切换分析子页（概览 → 流量渠道），只算一次；回到刚才查过的关键词页也不重复计数。
- hash 变化由 `webNavigation.onReferenceFragmentUpdated` 触发；`normalizeUrl` 保留 `#/` 形式的路由，普通锚点 `#section` 仍去掉。

**关联规则**（`linking.ts`）：

| 路径 | 置信度 |
|---|---|
| 工具关键词页 → 点进网站分析（同标签） | 确认，关联到关键词 |
| 网站分析页 → 点「访问网站」打开被分析网站 | 确认，`viaTool` |
| 推测窗口内手动打开刚分析过的网站 | 推测，关联到分析时的关键词，`viaTool`（优先于「最近一次搜索」） |

**列表行关键词**：网址里只有种子词（`keyword=ai video generator`）。在关键词列表里点「sora ai video generator」那一行的 openai.com 时，`content/tool.ts` 在点击瞬间读出同一行的关键词，发 `tool-row-click` 消息给后台，后台按 10 秒有效期配对：

| 点了什么 | 结果 |
|---|---|
| 领先者域名（站内分析链接，`key=`） | 这次网站分析关联到那一行的关键词（确认）；消息晚于跳转到达时直接修正已记录的分析 |
| 领先者旁的外链图标（新标签打开网站本身） | 打开的网站关联到那一行的关键词（确认，`viaTool`） |
| 关键词本身（新标签打开关键词分析页） | 由网址识别为工具关键词；opener 是种子词页，所以记录衍生关系 |

以上三种都会把那一行的关键词的 `parentKey` 记为种子词。

**真实页面结构**（2026-11 用户提供的 sim.3ue 关键词生成器 HTML）：表格**按列渲染**，每列一个 div，单元格带 `data-table-row="N"` 和 `data-automation-column-key`（`keyword`、`leadingSite` …），没有 `<tr>`。所以取法是：被点单元格的行号 → 从该单元格向上逐层找最近的、含同一行号关键词单元格的祖先（真实页面里冻结的关键词列和领先者列同在 `.swReactTable-wrapper > .swReactTable-container` 下，表头是另一个 `.swReactTable-container.swReactTable-header`），取其 `.search-keyword` 文字；列键不是 `keyword` 时按含 `.search-keyword` 的同行单元格后备。内容脚本会在页面控制台输出 `[SignalTrail]` 日志（行点击 / 没读到行关键词 / 发送失败），用于在真实页面排查。注意：扩展刷新后，已打开页面里的旧内容脚本与扩展断开，必须刷新页面。域名优先从链接 `key=` 参数或外链 href 取。普通 `<tr>` 表格作为后备。Similarweb 改版时先看这几个属性是否还在。

**镜像站代理的 Google 搜索**：关键词表里的 Google 图标链接到 `sim.3ue.co/search?q=…`，按 Google 搜索记录（`GOOGLE_PROXY_HOSTS`），不算工具页。

## 设置与备份

- 设置存在 `chrome.storage.local` 的 `settings`，与 `DEFAULT_SETTINGS` 合并。后台每次事件都重新读取，改了立即生效。
- **导出**（看板「导出」与设置页「导出 JSON 备份」）：单个只读事务全量导出四个表为 JSON，带 `app`、`dbVersion` 及可迁移设置（排除域名、推测窗口、每日目标）。
- **导入**（看板「导入」默认幂等合并；设置页可选合并 / 替换，`importAll`）：拒绝 `app` 不对或版本更新的文件，四表在一个事务里完成。
  - 合并模式（幂等）：访问按 `ts|url` 去重并重映射 `sourceVisitId`，重复访问自动回填后补齐的标题与更大停留时长；网站和关键词取最早首次时间、最晚最近时间，次数取较大值并按合并后访问记录重算下限（含 `visitCount`/`analyzedCount`/`searchCount`/`toolCount`）；已有标题优先；收藏按较新 `ts` 合并状态/备注并取标签并集，避免旧备份覆盖新备注；排除域名取去重并集。
  - 替换模式：先清空再导入，需要确认。
- **清空全部数据**：清空四个表，保留设置。

**修改数据结构时**：提升 `src/lib/db.ts` 的 `DB_VERSION`，在 `upgrade` 里写迁移，并更新本文件。

## 采集流程（`src/background/index.ts`）

监听器全部在顶层同步注册（MV3 被唤醒时才不会漏事件）；事件进入一个串行队列，避免同一标签的 commit 和 title 更新互相覆盖。

| 事件 | 处理 |
|---|---|
| `webNavigation.onCommitted`（顶层框架） | 主流程：记录访问 / 搜索，判断关联 |
| `webNavigation.onHistoryStateUpdated` | 单页应用的 URL 变化，同上 |
| `webNavigation.onCreatedNavigationTarget` | 记下新标签是由哪个标签打开的（`openerTabId`） |
| `tabs.onUpdated`（title）/ `webNavigation.onCompleted` | Title 在 commit 后才就绪，补写到访问和网站档案 |
| `tabs.onRemoved` | 结束停留计时，清理标签状态 |

一次导航的处理：

1. 非 http(s) 页面 → 不记录；清空标签状态，但保留 opener（`window.open` 会先提交 `about:blank`）。
2. 排除名单里的域名 → 不记录，清空该标签状态（它不会成为后续页面的来源）。
3. Google `/url` 跳转页、Google 首页等非搜索页 → 忽略，标签状态不变：落地页仍能确认来源，上一个网站仍是后续搜索的来源。
4. 同一规范化 URL 5 秒内重复提交 → 视为一次。
5. 同一标签里同一关键词的 SERP 再次提交（Google 改写 `sei`/`ved` 参数、翻页、切到图片标签）→ 同一次搜索，不计数。
6. 单页应用在**同一路径**内改参数（`onHistoryStateUpdated`）→ 更新当前访问的 URL，不新增访问。
7. 给上一页补写停留时长（墙钟时间，后台标签也计时）。
8. 是 Google 结果页 → 记录关键词；`fromDomain` = 推测窗口内最近访问的网站（Google 自家子站不算）。后退或刷新回到本标签上一次的同词 SERP，复用那次访问，不增加搜索次数。
9. 否则 → 用 `decideLink` 判断来源和关键词，记录访问、更新网站档案。

时间戳用事件自带的 `timeStamp`，不用处理时的 `Date.now()`（Service Worker 冷启动时队列会积压）。

**新标签来源**：`onCreatedNavigationTarget` 记下 `openerTabId` 和时间，30 秒内有效。官方文档没有保证它一定先于新标签的 `onCommitted`；如果晚到、新页面已经记录，就按 opener 重新判断这一次访问的关联。`tabs.onReplaced`（预加载页面换入，标签 ID 改变）时，把状态搬到新 ID。

**预渲染**：Google 用 speculation rules 预渲染排名靠前的结果。预渲染页面的 frameId 不是 0，只处理 frameId 0，所以预渲染不会产生访问记录；用户真正打开时才记录（[Chrome 文档](https://developer.chrome.com/blog/extension-instantnav)）。

**运行时状态**放在 `chrome.storage.session`（每个标签一份 `TabState`，加一份全局 `GlobalState`）。它扛得住 Service Worker 休眠，浏览器关闭后清空。内存里不放任何状态，这是从竞品踩过的坑里总结的（见 research.md）。

## 关联规则（`src/lib/linking.ts`）

置信度只有三种，**推测不能当成确认展示**：

| 置信度 | 含义 |
|---|---|
| `confirmed` 确认 | 浏览器观测到的跳转：从 SERP 同标签点击、或从 SERP 打开新标签 |
| `inferred` 推测 | 按时间顺序推断（默认窗口 30 分钟） |
| `none` 未知 | 没有足够证据 |

判断顺序：

1. **新标签有 opener**：来源 = opener 当前页。opener 是 SERP → 确认。
2. **同标签跟随**（link、表单、重定向、刷新、前进后退）：来源 = 本标签上一页。上一页是 SERP → 确认。
3. 上一页本身是由关键词带来的：**同一网站内继续点击保持原置信度，跨到别的网站降为推测**。
4. 后退 / 前进回到页面：即使上一页是 SERP，也只算推测。
5. 地址栏输入、书签等没有可观测来源：推测窗口内有搜索 → 推测，否则未知。**之后即使发生重定向**（输入 `example.com` 被 301 到 `www.example.com`），也不算从上一页过来。

**已知边界**：

- 其他扩展（AI TDK 等）的面板内容读不到。在 TDK 里看到一个词再去搜，系统只能推测「搜索前在看网站 B」，恢复不了 TDK 里具体显示的词。
- 停留时长是墙钟时间，不区分标签是否在前台。
- 浏览器重启后 `storage.session` 清空，重启前打开的标签不再有来源。
- 浏览器退出时，最后一批页面的停留时长可能来不及写入。
- 单页应用换路径时，`document.title` 的更新可能早于或晚于 URL 变化，个别访问的标题可能对不上。

## 技术栈

| 部分 | 选择 | 理由 |
|---|---|---|
| 构建 | Vite + `@crxjs/vite-plugin` | 多入口扩展（后台、内容脚本、弹窗、看板）+ 热更新，参考 Dragon-Better-History |
| UI | React 19 + 手写 CSS 变量 | 无 UI 框架依赖，自动深色模式 |
| 存储 | IndexedDB（`idb` 封装） | 访问记录量大，需要索引查询；`chrome.storage` 整块重写不适合 |
| 域名解析 | `tldts` | 公共后缀列表；体积约 270KB，只在后台、弹窗和看板加载，内容脚本不引用 |
| 测试 | vitest | 覆盖 `src/lib` 纯逻辑 |

## 权限

| 权限 | 用途 |
|---|---|
| `webNavigation` | 导航事件、transition 类型、新标签来源 |
| `tabs` | 读取标签 URL 和 Title |
| `storage` | `storage.session` 运行时状态、`storage.local` 设置 |
| 内容脚本（Google 搜索页） | 收藏按钮；后台识别 SERP 不依赖这个列表 |

没有申请 `<all_urls>` 主机权限，也不向任何网页注入脚本（Google 搜索页除外）。
