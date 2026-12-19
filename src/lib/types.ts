/**
 * SignalTrail 数据模型。详见 docs/architecture.md。
 *
 * 原则：
 * - Visit 是不可变的原始事件（只会补 title / dwellMs），其余对象都可以从 Visit 重建。
 * - 关联关系必须带置信度：confirmed（浏览器观测到）/ inferred（时间推断）/ none。
 */

/** 关联置信度 */
export type LinkConfidence = 'confirmed' | 'inferred' | 'none'

/** 一次页面访问（顶层框架提交一次导航） */
export interface Visit {
  id?: number
  /** 原始 URL */
  url: string
  /** 规范化 URL（去跟踪参数；去掉普通 hash，保留 #/ 形式的单页应用路由），用于去重 */
  normUrl: string
  /** 网站档案键：可注册域名（app.foo.ai → foo.ai） */
  domain: string
  hostname: string
  title: string
  /** 访问开始时间 ms */
  ts: number
  /** 停留时长 ms（离开页面时补写，墙钟时间） */
  dwellMs?: number
  tabId: number
  /** chrome.webNavigation transitionType，如 link / typed / reload */
  transition: string
  transitionQualifiers: string[]
  /** 如果这是一次 Google 搜索，记录规范化后的关键词 */
  query?: string
  /** 来源访问（同标签上一页，或打开本标签的页面） */
  sourceVisitId?: number
  /** 把这次访问带过来的关键词（规范化） */
  viaQuery?: string
  /** viaQuery 的置信度 */
  viaConfidence: LinkConfidence
  /** 这条关联经由研究工具得出（工具 id，如 sim3ue）：在工具里分析过这个网站后才打开 */
  viaTool?: string
  /** 页面属于研究工具（工具 id）。工具页不计入「访问网站」，也不建网站档案 */
  tool?: string
  /** 在工具里查询的关键词（规范化） */
  toolKeyword?: string
  /** 在工具里分析的网站（档案键） */
  toolDomain?: string
}

/** 去重后的网站档案，一个可注册域名一份 */
export interface Website {
  domain: string
  /** 优先取首页（path 为 /）的 Title，否则取首次看到的 Title */
  title: string
  homepageTitle?: string
  /** 首次出现：访问或在工具里被分析，取更早者 */
  firstSeen: number
  lastSeen: number
  /** 实际打开次数（只在工具里分析过、没打开过的为 0） */
  visitCount: number
  /** 在研究工具里被分析的次数（同一标签内切换分析子页只算一次） */
  analyzedCount?: number
  firstAnalyzed?: number
  lastAnalyzed?: number
  /** 首次被分析时是从哪个工具关键词点进去的 */
  analyzedVia?: string
}

/** 搜索过的关键词，key 为规范化文本 */
export interface Keyword {
  key: string
  /** 首次搜索时的原始写法 */
  display: string
  firstSeen: number
  lastSeen: number
  /** Google 搜索次数（只在工具里查过的为 0） */
  searchCount: number
  /** 首次搜索前最近在研究的网站（推测的发现来源，置信度恒为 inferred） */
  fromDomain?: string
  /** 在研究工具里查询的次数 */
  toolCount?: number
  /** 在哪个种子关键词的工具关键词列表里发现的（衍生关系，来自点击，确认） */
  parentKey?: string
  /** 查询过它的工具 id */
  tools?: string[]
}

/** 最近在工具里分析过的网站，用于把之后手动打开的同名网站关联回去 */
export interface AnalyzedRef {
  domain: string
  ts: number
  visitId: number
  tool: string
  viaQuery?: string
  viaConfidence?: LinkConfidence
}

/** 最近在研究工具里复制/选中过的关键词，用于把随后新标签 Google 搜索的词关联回种子词或被分析网站 */
export interface CopiedKeywordRef {
  key: string
  display: string
  ts: number
  tool: string
  /** 复制时所在的种子词（在关键词魔法工具 / 关键词生成器页） */
  seed?: string
  /** 复制时正在分析的网站（在自然排名等网站分析页） */
  fromDomain?: string
}

/** 跨标签的全局运行时状态，存在 chrome.storage.session */
export interface GlobalState {
  /** 最近一次搜索（Google 或研究工具查词；来自工具时带 tool） */
  lastSearch?: { query: string; ts: number; tool?: string }
  lastSite?: { domain: string; ts: number }
  /** 最近分析过的网站（新的在前，最多 30 个） */
  recentAnalyzed?: AnalyzedRef[]
  /** 最近在工具页复制/选中的关键词（新的在前，最多 30 个） */
  recentCopiedKeywords?: CopiedKeywordRef[]
  /** 当前前台聚焦中的标签页，用于只累计真实前台停留时长（避免多标签后台叠加） */
  activeFocus?: { tabId: number; since: number }
}

export type FavoriteKind = 'site' | 'keyword'

/** 机会漏斗状态：待验证 → 高潜候选 → 准备立项 / 已放弃 */
export type OpportunityStatus = 'inbox' | 'candidate' | 'ready' | 'dropped'

/** 主动收藏 / 机会池条目。id = `${kind}:${key}`，重复收藏只更新时间，不重复建档 */
export interface Favorite {
  id: string
  kind: FavoriteKind
  /** site → domain；keyword → 规范化关键词 */
  key: string
  title: string
  url: string
  ts: number
  /** 收藏时的上下文 */
  context: {
    /** 收藏网站时：把它带过来的关键词 */
    viaQuery?: string
    viaConfidence?: LinkConfidence
    /** 收藏关键词时：搜索前所在的网站 */
    fromDomain?: string
  }
  /** 机会漏斗状态，缺省按 inbox（待验证）处理 */
  status?: OpportunityStatus
  /** 一句话备注（痛点、KD、变现形态、放弃原因等） */
  note?: string
  /** 自定义赛道/特征标签 */
  tags?: string[]
}

/** 每个标签页的运行时状态，存在 chrome.storage.session，扛得住 Service Worker 休眠 */
export interface TabState {
  currentVisitId?: number
  currentNormUrl?: string
  currentDomain?: string
  currentStart?: number
  /** 当前访问已累计的前台聚焦停留时长 ms */
  accumulatedDwellMs?: number
  /** 当前页面是 SERP 时的关键词 */
  currentQuery?: string
  /** 当前页面是带着哪个关键词过来的（会沿同一标签的链接导航继承） */
  currentViaQuery?: string
  currentViaConfidence?: LinkConfidence
  /** 该标签由哪个标签打开（onCreatedNavigationTarget），首次提交后清除 */
  openerTabId?: number
  openerSetAt?: number
  /** 本标签最近一次 SERP，同一天内后退回到它时复用，不重复计数 */
  lastSerp?: { key: string; visitId: number; ts?: number }
  /** 当前页面属于哪个研究工具 */
  currentTool?: string
  /** 当前工具页正在分析的网站 */
  currentToolDomain?: string
  /** 当前工具页正在查询/对比的关键词列表（如 Google Trends 多词对比） */
  currentToolKeywords?: string[]
  /** 本标签最近一次工具关键词页，同一天内后退回到它时复用，不重复计数 */
  lastToolKeyword?: { tool: string; key: string; keys?: string[]; visitId: number; ts?: number }
  /** 刚在工具列表里点了某行的域名：等待随后的网站分析跳转来配对 */
  pendingRowClick?: { key: string; display: string; domain: string; seed?: string; ts: number }
}

export interface Settings {
  /** 不记录的域名（匹配 hostname 或其父域） */
  excludeDomains: string[]
  /** 推断关联的时间窗口（分钟） */
  inferWindowMinutes: number
  /** 暂停记录截止时间戳 ms（0/undefined 表示正常记录；大于当前时间表示暂停中） */
  pausedUntil?: number
  /** 每日目标：研究关键词数 */
  dailyGoalKeywords?: number
  /** 每日目标：研究网站数 */
  dailyGoalSites?: number
  /** 上次导出 JSON 备份的时间戳 ms，用于提醒定期备份 */
  lastExportedAt?: number
}

export const DEFAULT_SETTINGS: Settings = {
  excludeDomains: [
    'mail.google.com',
    'accounts.google.com',
    'localhost',
    '127.0.0.1',
    '3ue.co',
    'chatgpt.com',
    'chat.openai.com',
    'youtube.com',
    'x.com',
    'twitter.com',
  ],
  inferWindowMinutes: 30,
  pausedUntil: 0,
  dailyGoalKeywords: 10,
  dailyGoalSites: 5,
}

/** 批量查询域名/关键词在本地库里的历史记录与机会池状态（用于页内去重标记） */
export interface LookupStatusResult {
  domains: Record<string, { visitCount: number; analyzedCount: number; favStatus?: OpportunityStatus }>
  keywords: Record<string, { searchCount: number; toolCount: number; favStatus?: OpportunityStatus }>
}

/** 内容脚本 / 弹窗 → 后台 的消息 */
export type Message =
  | { type: 'favorite-site'; tabId: number; status?: OpportunityStatus }
  | { type: 'favorite-keyword'; query: string; url: string; tabId?: number; status?: OpportunityStatus }
  | { type: 'patch-favorite'; id: string; status?: OpportunityStatus; note?: string; tags?: string[] }
  | { type: 'unfavorite'; id: string }
  | { type: 'is-favorite'; id: string }
  /** 研究工具页：点击了关键词列表某一行里的域名（content/tool.ts） */
  | { type: 'tool-row-click'; keyword: string; domain: string }
  /** 研究工具页：复制或右键选中了某个关键词，准备去 Google 搜索（content/tool.ts） */
  | { type: 'tool-keyword-copy'; keyword: string }
  /** 批量查询域名（传 hostname 或域名）/ 关键词的历史状态，用于 SERP 与工具页去重高亮 */
  | { type: 'lookup-status'; domains?: string[]; keywords?: string[] }
  /** 一键把域名加入排除名单；purge=true 时同时删除该域名的已有网站档案与访问记录 */
  | { type: 'exclude-domain'; domain: string; purge?: boolean }
  /** 批量把多个域名加入排除名单 */
  | { type: 'exclude-domains-batch'; domains: string[]; purge?: boolean }
  /** 批量删除杂词关键词档案及其搜索/查词记录 */
  | { type: 'delete-keywords'; keys: string[] }
  /** 暂停或恢复后台记录（pausedUntil=0 表示恢复） */
  | { type: 'set-pause'; pausedUntil: number }
