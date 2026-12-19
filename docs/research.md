# 竞品与开源项目调研

调研日期：2026-11-04。Star 数和更新时间来自 GitHub API；能力判断来自阅读源码，不是只看 README。

## 结论

**没有一个开源项目实现「Google 搜索词 → 点开的网站 → 新搜索词」这条链。** 读过源码的项目都不解析 Google 的 `q=`，也都不记录网站是从哪个搜索结果页点进来的。这是 SignalTrail 的核心，需要自己实现；其余部分按模块借鉴。

## 开源项目

| 项目 | Star | 协议 | 实际情况 | 借鉴 |
|---|---|---|---|---|
| [LocalWard/BrowseLog](https://github.com/LocalWard/BrowseLog) | 0 | MIT | `webNavigation.onCommitted` + `onHistoryStateUpdated` 采集，停留时长计算干净，有测试。不记录来源，`storage.local` 按天整块重写 | 事件注册方式、停留时长结算、过滤规则 |
| [jwt625/TabTreeTracker](https://github.com/jwt625/TabTreeTracker) | 17 | 不明确 | 只用 `openerTabId` 建树；状态放内存，Service Worker 休眠后父子关系断开；监听器异步注册（MV3 反模式） | 只借鉴「按标签保存来源」思路 |
| [joshuatownsend/chrome-history-explorer](https://github.com/joshuatownsend/chrome-history-explorer) | 3 | MIT | 离线读取历史数据库分析，不实时采集。研究段落 = 间隔 ≤30 分钟且 ≥3 个不同网址 | V2 研究段落切分规则和表结构 |
| [MaxB-Holberton/Rabbit-Hole-Browser-Extension](https://github.com/MaxB-Holberton/Rabbit-Hole-Browser-Extension) | 4 | 无协议文件 | 手动开始/结束，保存时整段读取 `chrome.history` | 只借鉴「空闲超时自动结束」思路，不复制代码 |
| [karlicoss/promnesia](https://github.com/karlicoss/promnesia) | 1.9k | MIT | 每条访问带来源和上下文，展示「在哪见过这个网页」 | URL 规范化去重；SERP 上标出已看过的结果（V2） |
| [dragonofmercy/Dragon-Better-History](https://github.com/dragonofmercy/Dragon-Better-History) | 105 | 待核实 | Vue + Vite + crxjs 多页面扩展，每日统计是纯函数 | 工程骨架、统计函数写法 |
| [Fannon/search-bookmarks-history-and-tabs](https://github.com/Fannon/search-bookmarks-history-and-tabs) | 338 | MIT | 弹窗 + 独立管理页，三级星标收藏 | 收藏交互 |
| [WorldBrain/Memex](https://github.com/WorldBrain/Memex) | 4.7k | — | 2024 年 7 月后基本停更，体量大，定位是标注分享 | 不适合 |
| [lengstrom/falcon](https://github.com/lengstrom/falcon) | 1.8k | GPL-3.0 | 全文历史搜索，2024 年后停更 | 方向不符 |
| [ActivityWatch](https://github.com/ActivityWatch/activitywatch) | 19.5k | MPL-2.0 | 时间追踪 | 方向不符 |
| [asciimoo/hister](https://github.com/asciimoo/hister) | 6.2k | AGPL-3.0 | 个人搜索引擎 | AGPL 协议，不复制代码 |
| [LifeArchiveProject/HistoryHub](https://github.com/LifeArchiveProject/HistoryHub) | 1.2k | MIT | 扩展 + 本地后端的多平台历史中心 | 以后做多设备同步时参考 |

「Saved Search」（据称开源的 Google 关键词收藏扩展）：在 GitHub 换了 5 种方式搜索都没找到，无法核实。

## Chrome 商店产品（未开源）

| 产品 | 定位 | 与 SignalTrail 的区别 |
|---|---|---|
| Research Notes | 保存 Google 搜索和结果，Topic、标签、备注 | 需要先点「Save searches」开启；偏人工整理 |
| RabbitHole / Research Trail Mapper | 研究过程可视化 | 需要手动开始会话 |
| QuickSearchPlus | 自动记录 Google、Scholar、PubMed 搜索词 | 功能面很宽（日历、AI），未验证能否关联到点开的网站 |

## 已落地到 V1 的设计决定

1. 用 `webNavigation.onCommitted` 采集（拿得到 transitionType），加 `onCreatedNavigationTarget` 抓新标签来源。
2. 运行时状态放 `chrome.storage.session`，不放内存（TabTreeTracker 的问题）。
3. 监听器顶层同步注册（TabTreeTracker 的问题）。
4. 数据放 IndexedDB，不在 `storage.local` 整块重写（BrowseLog / TabTreeTracker 的问题）。
5. 不要求手动开始记录（Research Notes / RabbitHole 的问题）。
