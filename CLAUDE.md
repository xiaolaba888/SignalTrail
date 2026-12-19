# SignalTrail 开发约定

Chrome MV3 扩展，自动记录 Google 关键词与网站访问并还原发现路径。先读 [docs/architecture.md](docs/architecture.md)。

## 命令

- `npm test`：单元测试（vitest，只测 `src/lib`）
- `npm run typecheck`：类型检查
- `npm run e2e`：构建并在 Chromium 里跑真实采集场景（`e2e/`）。改动后台采集或关联规则后必须跑
- `npm run build`：构建到 `dist/`，在 `chrome://extensions` 加载

## 必须遵守

- 后台监听器在 `src/background/index.ts` 顶层同步注册；不要在内存里保存跨事件状态，用 `src/background/state.ts`（`chrome.storage.session`）。
- 关联置信度只有 confirmed / inferred / none。只有浏览器观测到的跳转才能标 confirmed，界面上推测必须标出来。
- 内容脚本（`src/content/*`）不要引用 `src/lib/url.ts` 或 `src/lib/tools.ts`（会带上约 270KB 的 tldts），需要规范化关键词时用 `src/lib/query.ts`。
- 研究工具页（sim.3ue / Similarweb）本身不算访问网站，不建档；新增工具在 `src/lib/tools.ts` 的 `TOOLS` 里加，并补 `tools.test.ts` 和 `e2e/tools.spec.ts`。
- 不读取其他扩展的数据，不抓网页正文。
- 关联规则、统计放在 `src/lib` 的纯函数里，并补测试。
- E2E 测试绝不能访问真实 google.com：为避免本机系统代理干扰，Chromium 必须带 `--no-proxy-server`，并保留 `beforeAll` 里的本地探针检查。

## 文档维护

改动后同步更新：

| 改了什么 | 更新哪里 |
|---|---|
| 数据结构 / IndexedDB 版本 | `docs/architecture.md` 数据模型一节；`DB_VERSION` + 迁移 |
| 采集或关联规则 | `docs/architecture.md` 对应章节 |
| 新功能完成 / 计划变化 | `docs/roadmap.md` 勾选或调整 |
| 发版 | `CHANGELOG.md` + `package.json` version |
| 新的竞品或开源项目结论 | `docs/research.md` |
| 安装、命令、目录变化 | `README.md` |
