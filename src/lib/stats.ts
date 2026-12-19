import type { Favorite, Keyword, LinkConfidence, Visit, Website } from './types'

/** 本地时区当天 0 点 */
export function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export const DAY_MS = 24 * 60 * 60 * 1000

/** 按日历增减天数（夏令时切换日也正确） */
export function addDays(dayStart: number, delta: number): number {
  const d = new Date(dayStart)
  d.setDate(d.getDate() + delta)
  return d.getTime()
}

/** 次日 0 点（按日历加一天，夏令时切换日也正确） */
export function nextDay(dayStart: number): number {
  return addDays(dayStart, 1)
}

export function formatDay(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function formatShortDay(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export interface DailySummary {
  /** 当天搜索过的不同关键词数 */
  keywords: number
  /** 当天访问过的不同网站数（不含 Google 结果页） */
  sites: number
  /** 当天首次出现的网站数 */
  newSites: number
  /** 当天页面访问总次数（不含 SERP） */
  pageViews: number
  /** 当天新增收藏 */
  favorites: number
  /** 当天在研究工具里查询的不同关键词数 */
  toolKeywords: number
  /** 当天在研究工具里分析的不同网站数 */
  toolSites: number
}

export function dailySummary(
  dayVisits: Visit[],
  websites: Website[],
  favorites: Favorite[],
  dayStart: number,
): DailySummary {
  const dayEnd = nextDay(dayStart)
  const queries = new Set<string>()
  const domains = new Set<string>()
  const toolKeywords = new Set<string>()
  const toolSites = new Set<string>()
  let pageViews = 0
  for (const v of dayVisits) {
    if (v.tool) {
      // 工具页本身不算访问网站
      if (v.toolKeyword) toolKeywords.add(v.toolKeyword)
      // 在关键词列表点某行域名进入分析页，行关键词记在 viaQuery
      if (v.toolDomain && v.viaQuery && v.viaConfidence !== 'none') toolKeywords.add(v.viaQuery)
      if (v.toolDomain) toolSites.add(v.toolDomain)
    } else if (v.query) {
      queries.add(v.query)
    } else {
      domains.add(v.domain)
      pageViews++
      // 在工具关键词列表点外链直接打开网站，同样计入工具查词
      if (v.viaTool && v.viaQuery && v.viaConfidence !== 'none') toolKeywords.add(v.viaQuery)
    }
  }
  const inDay = (t: number) => t >= dayStart && t < dayEnd
  return {
    keywords: queries.size,
    sites: domains.size,
    // 只统计当天实际访问过且首次出现的网站，保证 newSites <= sites
    newSites: websites.filter((w) => domains.has(w.domain) && inDay(w.firstSeen)).length,
    pageViews,
    favorites: favorites.filter((f) => inDay(f.ts)).length,
    toolKeywords: toolKeywords.size,
    toolSites: toolSites.size,
  }
}

export interface KeywordTrail {
  key: string
  display: string
  firstTs: number
  sites: { domain: string; title: string; confidence: LinkConfidence; ts: number }[]
}

/**
 * 把一天的访问整理成「关键词 → 由它带来的网站」。
 * 同一关键词下同一网站只出现一次，取最高置信度。
 */
export function keywordTrails(dayVisits: Visit[], keywords: Map<string, Keyword>): KeywordTrail[] {
  const trails = new Map<string, KeywordTrail>()
  const sorted = [...dayVisits].sort((a, b) => a.ts - b.ts)
  const ensure = (key: string, ts: number) => {
    let t = trails.get(key)
    if (!t) {
      t = { key, display: keywords.get(key)?.display ?? key, firstTs: ts, sites: [] }
      trails.set(key, t)
    }
    return t
  }
  for (const v of sorted) {
    if (v.tool) continue
    if (v.query) {
      ensure(v.query, v.ts)
      continue
    }
    // 经研究工具分析后打开的网站归到「工具」视图，不当作 Google 搜索带来的
    if (!v.viaQuery || v.viaConfidence === 'none' || v.viaTool) continue
    const t = ensure(v.viaQuery, v.ts)
    const existing = t.sites.find((s) => s.domain === v.domain)
    if (!existing) {
      t.sites.push({ domain: v.domain, title: v.title, confidence: v.viaConfidence, ts: v.ts })
    } else {
      if (v.viaConfidence === 'confirmed') existing.confidence = 'confirmed'
      if (!existing.title && v.title) existing.title = v.title
    }
  }
  return [...trails.values()].sort((a, b) => b.firstTs - a.firstTs)
}

export interface ToolAnalyzedSite {
  domain: string
  ts: number
  /** 分析页与关键词的关联置信度 */
  confidence: LinkConfidence
  /** 分析之后当天是否实际打开过这个网站 */
  opened: boolean
  /** 打开时的关联置信度（opened 为 true 时有值） */
  openedConfidence?: LinkConfidence
}

export interface ToolTrail {
  tool: string
  /** 工具里查询的关键词；undefined 表示没有经过关键词、直接分析的网站 */
  key?: string
  display?: string
  firstTs: number
  sites: ToolAnalyzedSite[]
}

/**
 * 把一天的工具访问整理成「工具关键词 → 分析的网站 → 是否打开过」。
 * 同一工具、同一关键词下同一网站只出现一次。
 */
export function toolTrails(dayVisits: Visit[], keywords: Map<string, Keyword>): ToolTrail[] {
  const sorted = [...dayVisits].sort((a, b) => a.ts - b.ts)
  const trails = new Map<string, ToolTrail>()
  const ensure = (tool: string, key: string | undefined, ts: number) => {
    const id = `${tool}|${key ?? ''}`
    let t = trails.get(id)
    if (!t) {
      t = { tool, key, display: key ? (keywords.get(key)?.display ?? key) : undefined, firstTs: ts, sites: [] }
      trails.set(id, t)
    }
    return t
  }
  for (const v of sorted) {
    if (v.tool) {
      if (v.toolKeyword) ensure(v.tool, v.toolKeyword, v.ts)
      if (v.toolDomain) {
        const key = v.viaQuery && v.viaConfidence !== 'none' ? v.viaQuery : undefined
        const t = ensure(v.tool, key, v.ts)
        const existing = t.sites.find((s) => s.domain === v.toolDomain)
        if (!existing) t.sites.push({ domain: v.toolDomain, ts: v.ts, confidence: key ? v.viaConfidence : 'none', opened: false })
        else if (v.viaConfidence === 'confirmed') existing.confidence = 'confirmed'
      }
      continue
    }
    // 经工具关键词直接打开的网站（未先进入工具域名分析页，v.tool 为空但 viaTool + viaQuery 有值）
    if (!v.query && v.viaTool && v.viaQuery && v.viaConfidence !== 'none') {
      const t = ensure(v.viaTool, v.viaQuery, v.ts)
      const existing = t.sites.find((s) => s.domain === v.domain)
      if (!existing) {
        t.sites.push({
          domain: v.domain,
          ts: v.ts,
          confidence: v.viaConfidence,
          opened: true,
          openedConfidence: v.viaConfidence,
        })
      } else {
        existing.opened = true
        if (v.viaConfidence === 'confirmed') {
          existing.confidence = 'confirmed'
          existing.openedConfidence = 'confirmed'
        } else if (!existing.openedConfidence) {
          existing.openedConfidence = v.viaConfidence
        }
      }
    }
  }
  // 分析之后是否打开过：同一天、分析之后、非工具页、同域名
  for (const t of trails.values()) {
    for (const s of t.sites) {
      const open = sorted.find((v) => !v.tool && !v.query && v.domain === s.domain && v.ts >= s.ts)
      if (open) {
        s.opened = true
        s.openedConfidence = open.viaConfidence
      }
    }
  }
  return [...trails.values()].sort((a, b) => b.firstTs - a.firstTs)
}

// ---------- 历史趋势与进步统计 ----------

export interface DailyTrend {
  dayStart: number
  date: string
  label: string
  /** 当天 Google 搜索的不同关键词数 */
  googleKeywords: number
  /** 当天研究工具里的不同关键词数 */
  toolKeywords: number
  /** 当天去重总关键词数（Google ∪ 工具） */
  totalKeywords: number
  /** 当天实际访问的不同网站数 */
  visitedSites: number
  /** 当天工具分析的不同网站数 */
  toolSites: number
  /** 当天去重总网站数（访问 ∪ 工具分析） */
  totalSites: number
  /** 当天首次发现并实际访问的网站数 */
  newSites: number
  /** 当天页面浏览数（不含 SERP 和工具页） */
  pageViews: number
}

interface DayBucket {
  googleKeywords: Set<string>
  toolKeywords: Set<string>
  visitedSites: Set<string>
  toolSites: Set<string>
  pageViews: number
}

function buildDayBuckets(allVisits: Visit[]): Map<number, DayBucket> {
  const buckets = new Map<number, DayBucket>()
  const get = (dayStart: number): DayBucket => {
    let b = buckets.get(dayStart)
    if (!b) {
      b = {
        googleKeywords: new Set(),
        toolKeywords: new Set(),
        visitedSites: new Set(),
        toolSites: new Set(),
        pageViews: 0,
      }
      buckets.set(dayStart, b)
    }
    return b
  }

  for (const v of allVisits) {
    const b = get(startOfDay(v.ts))
    if (v.tool) {
      if (v.toolKeyword) b.toolKeywords.add(v.toolKeyword)
      if (v.toolDomain && v.viaQuery && v.viaConfidence !== 'none') b.toolKeywords.add(v.viaQuery)
      if (v.toolDomain) b.toolSites.add(v.toolDomain)
    } else if (v.query) {
      b.googleKeywords.add(v.query)
    } else {
      b.visitedSites.add(v.domain)
      b.pageViews++
      if (v.viaTool && v.viaQuery && v.viaConfidence !== 'none') b.toolKeywords.add(v.viaQuery)
    }
  }
  return buckets
}

function bucketToTrend(dayStart: number, b: DayBucket | undefined, firstSeenByDay: Map<number, Set<string>>): DailyTrend {
  const gk = b?.googleKeywords ?? new Set<string>()
  const tk = b?.toolKeywords ?? new Set<string>()
  const vs = b?.visitedSites ?? new Set<string>()
  const ts = b?.toolSites ?? new Set<string>()
  const allKw = new Set([...gk, ...tk])
  const allSite = new Set([...vs, ...ts])
  const firsts = firstSeenByDay.get(dayStart)
  let newSites = 0
  if (firsts) {
    for (const d of firsts) {
      if (vs.has(d)) newSites++
    }
  }
  return {
    dayStart,
    date: formatDay(dayStart),
    label: formatShortDay(dayStart),
    googleKeywords: gk.size,
    toolKeywords: tk.size,
    totalKeywords: allKw.size,
    visitedSites: vs.size,
    toolSites: ts.size,
    totalSites: allSite.size,
    newSites,
    pageViews: b?.pageViews ?? 0,
  }
}

/**
 * 生成按日连续的历史趋势数组（从早到晚）。
 * days 为数字时返回最近 N 天（含今天）；days === 'all' 时从最早一条记录到今天。
 */
export function dailyTrends(
  allVisits: Visit[],
  websites: Website[],
  days: number | 'all',
  todayStart = startOfDay(Date.now()),
): DailyTrend[] {
  const buckets = buildDayBuckets(allVisits)
  const firstSeenByDay = new Map<number, Set<string>>()
  for (const w of websites) {
    const d = startOfDay(w.firstSeen)
    let set = firstSeenByDay.get(d)
    if (!set) {
      set = new Set()
      firstSeenByDay.set(d, set)
    }
    set.add(w.domain)
  }

  let firstDay: number
  if (days === 'all') {
    let minDay = todayStart
    for (const d of buckets.keys()) {
      if (d < minDay) minDay = d
    }
    firstDay = minDay
  } else {
    firstDay = addDays(todayStart, -(Math.max(1, days) - 1))
  }

  const result: DailyTrend[] = []
  for (let d = firstDay; d <= todayStart; d = nextDay(d)) {
    result.push(bucketToTrend(d, buckets.get(d), firstSeenByDay))
  }
  return result
}

export interface PeriodMetric {
  current: number
  previous: number
  diff: number
  /** 较上一周期的百分比变化（四舍五入整数）；previous 为 0 且 current > 0 时为 null */
  pct: number | null
}

export interface ProgressSummary {
  days: number
  activeDays: number
  streak: number
  avgKeywords: number
  avgSites: number
  keywords: PeriodMetric
  sites: PeriodMetric
  toolKeywords: PeriodMetric
  toolSites: PeriodMetric
  combined: PeriodMetric
}

function makeMetric(current: number, previous: number): PeriodMetric {
  const diff = current - previous
  const pct = previous === 0 ? (current === 0 ? 0 : null) : Math.round((diff / previous) * 100)
  return { current, previous, diff, pct }
}

/** 计算截至今天（若今天尚未开始则截至昨天）连续有研究记录的天数 */
export function researchStreak(allVisits: Visit[], todayStart = startOfDay(Date.now())): number {
  const buckets = buildDayBuckets(allVisits)
  const isActive = (dayStart: number) => {
    const b = buckets.get(dayStart)
    if (!b) return false
    return b.googleKeywords.size > 0 || b.toolKeywords.size > 0 || b.visitedSites.size > 0 || b.toolSites.size > 0
  }
  let cursor = isActive(todayStart) ? todayStart : addDays(todayStart, -1)
  let streak = 0
  while (isActive(cursor)) {
    streak++
    cursor = addDays(cursor, -1)
  }
  return streak
}

/**
 * 计算最近 N 天与前 N 天的环比进步情况。
 */
export function computeProgress(
  allVisits: Visit[],
  websites: Website[],
  days: number,
  todayStart = startOfDay(Date.now()),
): ProgressSummary {
  const n = Math.max(1, days)
  const span = dailyTrends(allVisits, websites, n * 2, todayStart)
  const prev = span.slice(0, n)
  const cur = span.slice(n)
  const sum = (arr: DailyTrend[], pick: (t: DailyTrend) => number) => arr.reduce((acc, x) => acc + pick(x), 0)

  const curKw = sum(cur, (x) => x.totalKeywords)
  const prevKw = sum(prev, (x) => x.totalKeywords)
  const curSites = sum(cur, (x) => x.totalSites)
  const prevSites = sum(prev, (x) => x.totalSites)
  const curToolKw = sum(cur, (x) => x.toolKeywords)
  const prevToolKw = sum(prev, (x) => x.toolKeywords)
  const curToolSites = sum(cur, (x) => x.toolSites)
  const prevToolSites = sum(prev, (x) => x.toolSites)

  const activeDays = cur.filter((x) => x.totalKeywords > 0 || x.totalSites > 0).length

  return {
    days: n,
    activeDays,
    streak: researchStreak(allVisits, todayStart),
    avgKeywords: Math.round((curKw / n) * 10) / 10,
    avgSites: Math.round((curSites / n) * 10) / 10,
    keywords: makeMetric(curKw, prevKw),
    sites: makeMetric(curSites, prevSites),
    toolKeywords: makeMetric(curToolKw, prevToolKw),
    toolSites: makeMetric(curToolSites, prevToolSites),
    combined: makeMetric(curKw + curSites, prevKw + prevSites),
  }
}

// ---------- 停留时长、调研过滤、按周聚合、常见噪音预设 ----------

/** 单次停留封顶 30 分钟，防止后台常驻标签页一夜拉爆时长统计 */
const MAX_SINGLE_DWELL_MS = 30 * 60_000

export function clampDwell(ms: number | undefined): number {
  if (!ms || ms <= 0) return 0
  return Math.min(ms, MAX_SINGLE_DWELL_MS)
}

export function formatDwell(ms: number): string {
  if (!ms || ms < 1000) return '—'
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}秒`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}分`
  const h = Math.floor(min / 60)
  const rem = min % 60
  return rem ? `${h}时${rem}分` : `${h}时`
}

/** 汇总每个网站的累计研究停留时长（不含工具页与 SERP） */
export function computeSiteDwellMap(allVisits: Visit[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const v of allVisits) {
    if (v.tool || v.query) continue
    const d = clampDwell(v.dwellMs)
    if (d > 0) map.set(v.domain, (map.get(v.domain) ?? 0) + d)
  }
  return map
}

/** 汇总一组访问记录的总研究时长 */
export function totalDwellMs(visits: Visit[]): number {
  let sum = 0
  for (const v of visits) sum += clampDwell(v.dwellMs)
  return sum
}

/** 判定某条访问是否属于「调研相关」：搜索页 / 调研工具页 / 调研相关网站 */
export function isResearchVisit(v: Visit, researchSites?: Set<string>): boolean {
  if (v.query || v.tool) return true
  if (v.viaTool || (v.viaQuery && v.viaConfidence !== 'none')) return true
  return researchSites ? researchSites.has(v.domain) : false
}

/** 汇总一组访问记录中「调研相关」的总时长（搜索页 + 调研工具页 + 调研相关网站，单次上限 30 分钟） */
export function researchDwellMs(
  visits: Visit[],
  websites: Website[] = [],
  favorites: Favorite[] = [],
  allVisits?: Visit[],
): number {
  const researchSites = computeResearchSiteSet(allVisits ?? visits, websites, favorites)
  let sum = 0
  for (const v of visits) {
    if (isResearchVisit(v, researchSites)) {
      sum += clampDwell(v.dwellMs)
    }
  }
  return sum
}

/** 判定属于「调研相关」的网站集合：被工具分析过 / 经关键词或工具到达过 / 已入机会池 */
export function computeResearchSiteSet(allVisits: Visit[], websites: Website[], favorites: Favorite[]): Set<string> {
  const set = new Set<string>()
  for (const w of websites) {
    if ((w.analyzedCount ?? 0) > 0) set.add(w.domain)
  }
  for (const f of favorites) {
    if (f.kind === 'site') set.add(f.key)
  }
  for (const v of allVisits) {
    if (v.tool) {
      if (v.toolDomain) set.add(v.toolDomain)
    } else if (!v.query && (v.viaTool || (v.viaQuery && v.viaConfidence !== 'none'))) {
      set.add(v.domain)
    }
  }
  return set
}

/** 按自然周（周一为起点）聚合按日趋势，方便长周期看成长曲线 */
export function weeklyTrends(daily: DailyTrend[]): DailyTrend[] {
  const map = new Map<number, DailyTrend>()
  for (const d of daily) {
    const dt = new Date(d.dayStart)
    const diffToMon = (dt.getDay() + 6) % 7
    const monStart = addDays(d.dayStart, -diffToMon)
    let w = map.get(monStart)
    if (!w) {
      w = {
        dayStart: monStart,
        date: `${formatDay(monStart)} 周`,
        label: `${formatShortDay(monStart)}周`,
        googleKeywords: 0,
        toolKeywords: 0,
        totalKeywords: 0,
        visitedSites: 0,
        toolSites: 0,
        totalSites: 0,
        newSites: 0,
        pageViews: 0,
      }
      map.set(monStart, w)
    }
    w.googleKeywords += d.googleKeywords
    w.toolKeywords += d.toolKeywords
    w.totalKeywords += d.totalKeywords
    w.visitedSites += d.visitedSites
    w.toolSites += d.toolSites
    w.totalSites += d.totalSites
    w.newSites += d.newSites
    w.pageViews += d.pageViews
  }
  return [...map.values()].sort((a, b) => a.dayStart - b.dayStart)
}

export interface NoisePreset {
  id: string
  label: string
  domains: string[]
}

/** 常见日常噪音域名预设，一键屏蔽，保持调研库干净 */
export const NOISE_PRESETS: NoisePreset[] = [
  {
    id: 'ai-chat',
    label: 'AI 聊天日常',
    domains: ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'poe.com', 'perplexity.ai'],
  },
  {
    id: 'social',
    label: '社交与视频',
    domains: ['x.com', 'twitter.com', 'bilibili.com', 'zhihu.com', 'youtube.com', 'xiaohongshu.com', 'douyin.com', 'weibo.com'],
  },
  {
    id: 'office',
    label: '邮箱与办公',
    domains: ['mail.google.com', 'accounts.google.com', 'docs.google.com', 'drive.google.com', 'feishu.cn', 'notion.so', 'qq.com'],
  },
  {
    id: 'dev',
    label: '开发与云平台',
    domains: ['github.com', 'gitlab.com', 'stackoverflow.com', 'cloudflare.com', 'vercel.com', 'npmjs.com', 'localhost', '127.0.0.1'],
  },
  {
    id: 'billing',
    label: '支付与域名商',
    domains: ['alipay.com', 'alipayplus.com', 'stripe.com', 'paypal.com', 'spaceship.com', 'namecheap.com', 'porkbun.com', 'godaddy.com', 'query.domains'],
  },
]
