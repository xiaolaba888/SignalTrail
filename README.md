# SignalTrail 寻迹

> Follow every discovery. 追踪每一次发现。

一个纯本地运行的 Chrome 扩展：你照常上网做选词与竞品调研，它在后台自动记录**搜了哪些 Google / 工具关键词、看了或分析了哪些网站**，把两者串成完整的发现路径：

```
网站 B ──(推测)──▶ Google / Semrush / Similarweb: "AI talking avatar" ──(确认)──▶ 网站 C、D、E
```

看到有潜力的网站或关键词，一键收入**机会池**（标状态、写备注、打标签、导出 Markdown / CSV）。**所有数据 100% 存在你本机浏览器（IndexedDB），不上传任何服务器、不需要账号。**

## 快速安装（普通用户，无需装代码环境）

1. 前往本仓库右侧 **[Releases](https://github.com/xiaolaba888/SignalTrail/releases)** 页面，下载最新版的 `signaltrail-v*.zip` 并**解压**到一个不会被误删的文件夹。
2. 打开 Chrome 浏览器，地址栏输入 `chrome://extensions` 回车。
3. 打开右上角 **「开发者模式」** → 点击左上角 **「加载已解压的扩展程序」** → 选择刚刚解压出来的文件夹即可开始使用。

> 以后更新版本：下载新版 zip 覆盖解压到同一文件夹，在 `chrome://extensions` 里点一下扩展卡片上的「刷新」图标即可，**本地历史调研数据不会丢失**。

## 核心功能

| 模块 | 说明 |
|---|---|
| **概览（每日复盘）** | 当日统计卡 + 研究时长 + **今日涉及网站**（全部/新发现/工具分析）+ **调研线索（关键词 → 网站）**（合并 Google 搜索与研究工具）+ 一键切换「时间线」流水 |
| **关键词** | 全历史关键词档案、衍生词树状脉络（`种子词 → 衍生词 → 关联网站 → 反挖新词`）、一键复制 Markdown 专题喂给 AI |
| **网站** | 全历史网站档案、研究时长统计、「仅看调研相关 / 工具分析过 / 已分析未打开」筛选、一键清噪音与批量排除域名 |
| **机会池** | `待验证 / ★ 高潜候选 / 🚀 准备立项 / ✗ 已放弃` 漏斗流转、一句话备注与标签、一键复制 Markdown 表格或导出 CSV |
| **趋势** | 近 7/14/30 天与全部历史柱状图、按天/按周切换、周期环比进步结论、连续研究天数（Streak）与每日目标线 |
| **页内去重与快捷操作** | Google 结果页与 Semrush / Similarweb 表格自动标出「已看/已查/候选/放弃」；弹窗支持一键收藏、放弃、暂停记录 1 小时；看板支持 `/` 或 `Ctrl+Shift+K` 跨天全局搜索与「🎴 晒战绩」打卡卡片 |
| **多工具适配** | 支持 Google 搜索、Similarweb / `sim.3ue.co`、Semrush / `sem.3ue.co`、Google Trends、Ahrefs、Reddit 搜索、Toolify、Product Hunt、TAAFT |
| **隐私与备份** | 100% 本地存储，支持设置排除域名、推测时间窗口、JSON 全量导入/导出与 7 天未备份提醒 |

不做的事：不上传用户数据、不读取其他扩展的内部数据、不抓取网页正文。详见 [docs/architecture.md](docs/architecture.md)。

## 开发者本地构建

需要 Node 20+：

```bash
npm install
npm run build
```

构建产物在 `dist/`，在 Chrome 打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/` 目录。

开发时支持热更新：

```bash
npm run dev
```

常用命令：

| 命令 | 作用 |
|---|---|
| `npm test` | 运行单元测试（vitest，覆盖 `src/lib` 纯逻辑） |
| `npm run e2e` | 构建后用 Playwright 在 Chromium 跑完整端到端采集与看板测试（全离线本地假站点） |
| `npm run typecheck` | TypeScript 类型检查 |
| `node scripts/generate-icons.mjs` | 重新生成 `public/icons/` 下的扩展图标 |

## 目录结构

```
manifest.config.ts     扩展清单（crxjs 生成 manifest.json）
src/
  background/          Service Worker：采集导航事件、停留时长、处理收藏与状态消息
  content/serp.ts      Google 结果页的快捷收藏与去重高亮
  content/tool.ts      Semrush / Similarweb 表格行上下文与去重高亮
  popup/               点击扩展图标弹出的面板
  dashboard/           看板页面（概览 / 关键词 / 网站 / 机会池 / 趋势 / 全局搜索 / 晒战绩）
  options/             设置页（排除域名、每日目标、导入/导出 JSON、清空数据）
  lib/                 纯逻辑与存储：types、url、tools、linking、stats、db、export、shortcuts、shareCard
  ui/styles.css        共用样式（含深色模式）
e2e/                   端到端测试（Playwright + 本地 HTTPS 假站点）
public/icons/          扩展图标
scripts/               工具脚本（生成图标）
docs/                  架构、调研与路线图文档
CHANGELOG.md           版本更新日志
```

## 文档

- [架构与数据模型](docs/architecture.md)
- [竞品与开源项目调研](docs/research.md)
- [路线图](docs/roadmap.md)
- [更新日志](CHANGELOG.md)
