import { normalizeQuery } from './query'
import { getSiteDomain } from './url'

/**
 * 研究工具适配器：识别 Similarweb 一类工具页面里「查了哪个关键词」「分析了哪个网站」。
 * 这些工具是单页应用，路由在 # 后面（#/路径?参数），所以要解析 hash 里的参数。
 * 新增工具：在 TOOLS 里加一项；路由规则不同的话在 parseToolUrl 里加分支，并补测试。
 */

export interface ToolDef {
  id: string
  /** 界面显示名 */
  name: string
  hosts: string[]
}

export const TOOLS: ToolDef[] = [
  { id: 'sim3ue', name: 'sim.3ue', hosts: ['sim.3ue.co'] },
  { id: 'similarweb', name: 'Similarweb', hosts: ['pro.similarweb.com'] },
  { id: 'sem3ue', name: 'sem.3ue', hosts: ['sem.3ue.co'] },
  { id: 'semrush', name: 'Semrush', hosts: ['www.semrush.com', 'semrush.com'] },
  { id: 'gtrends', name: 'Google Trends', hosts: ['trends.google.com'] },
  { id: 'ahrefs', name: 'Ahrefs', hosts: ['app.ahrefs.com', 'ahrefs.com', 'www.ahrefs.com'] },
  { id: 'reddit', name: 'Reddit', hosts: ['www.reddit.com', 'reddit.com', 'old.reddit.com'] },
  { id: 'toolify', name: 'Toolify', hosts: ['www.toolify.ai', 'toolify.ai'] },
  { id: 'producthunt', name: 'Product Hunt', hosts: ['www.producthunt.com', 'producthunt.com'] },
  { id: 'taaft', name: "There's An AI", hosts: ['theresanaiforthat.com', 'www.theresanaiforthat.com'] },
]

export function getTool(id: string | undefined): ToolDef | undefined {
  return id ? TOOLS.find((t) => t.id === id) : undefined
}

export type ToolAction = 'keyword' | 'site' | 'other'

export interface ToolHit {
  tool: ToolDef
  action: ToolAction
  /** action=keyword：主查询关键词（多词对比时为第一个） */
  keyword?: { key: string; display: string }
  /** action=keyword：全部查询关键词（如 Google Trends 多词对比 ?q=video,music） */
  keywords?: { key: string; display: string }[]
  /** action=site：被分析网站的档案键（可注册域名） */
  domain?: string
  /** action=keyword 时 URL 里自带的来源域名（如 Semrush SERP 快照 ?phrase=...&domain=...） */
  fromDomain?: string
  /** 路由路径，如 /digitalsuite/websiteanalysis/... 或 /analytics/keywordmagic/ */
  route: string
}

function findTool(hostname: string): ToolDef | undefined {
  const h = hostname.toLowerCase()
  const exact = TOOLS.find((t) => t.hosts.includes(h))
  if (exact) return exact
  // 兼容 zh.semrush.com / de.semrush.com 等多语言子域
  if (h.endsWith('.semrush.com')) return TOOLS.find((t) => t.id === 'semrush')
  return undefined
}

/** 把工具里的 key（invideo.io / www.invideo.io / https://invideo.io/x）转成网站档案键 */
export function toolKeyToDomain(raw: string): string | undefined {
  const first = raw.split(',')[0]?.trim().toLowerCase()
  if (!first || first === '*' || !first.includes('.') || first.includes('_')) return undefined
  const withProto = /^https?:\/\//.test(first) ? first : `https://${first}`
  try {
    return getSiteDomain(new URL(withProto).toString()) || undefined
  } catch {
    return undefined
  }
}

const SEMRUSH_KEYWORD_ROUTES = [
  '/analytics/keywordmagic',
  '/analytics/keywordoverview',
  '/analytics/keyword-explorer',
  '/analytics/keyword-strategy-builder',
  '/analytics/topic-research',
  '/topic-research',
  '/analytics/serp',
]

const SEMRUSH_SITE_ROUTES = [
  '/analytics/overview',
  '/analytics/organic',
  '/analytics/adwords',
  '/analytics/pla',
  '/analytics/display',
  '/analytics/bulk',
  '/analytics/linkbuilding',
  '/brand-research/organic-rankings',
  '/brand-research/sources',
  '/analytics/toppages',
  '/analytics/backlinks',
  '/analytics/refdomains',
  '/analytics/traffic',
  '/analytics/comparedomains',
  '/analytics/keywordgap',
  '/analytics/gap/backlinks',
  '/analytics/ranks',
  '/ai-seo/overview',
]

function parseSemrushUrl(u: URL, tool: ToolDef): ToolHit {
  const route = u.pathname
  // 去掉可选语言前缀（如 /zh/analytics/keywordoverview/ → /analytics/keywordoverview/）
  const routeLower = route.toLowerCase().replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/, '')
  const params = u.searchParams

  // 1. 关键词研究类页面（关键词魔法工具 / 关键词概览 / SERP 快照）
  if (SEMRUSH_KEYWORD_ROUTES.some((p) => routeLower.startsWith(p))) {
    const rawKw = (params.get('q') ?? params.get('phrase') ?? params.get('keyword') ?? '').trim()
    if (rawKw && rawKw !== '*') {
      const rawDomain = params.get('domain')
      const fromDomain = rawDomain ? toolKeyToDomain(rawDomain) : undefined
      return {
        tool,
        action: 'keyword',
        keyword: { key: normalizeQuery(rawKw), display: rawKw.replace(/\s+/g, ' ') },
        ...(fromDomain ? { fromDomain } : {}),
        route,
      }
    }
    return { tool, action: 'other', route }
  }

  // 2. 网站/竞品分析类页面（域名概览 / 自然排名 / 反向链接 / 流量分析等）
  if (SEMRUSH_SITE_ROUTES.some((p) => routeLower.startsWith(p))) {
    const rawQ = params.get('q') ?? params.get('domain') ?? ''
    let domain = rawQ ? toolKeyToDomain(rawQ) : undefined
    // 兼容 /analytics/traffic/overview/example.com 这类把域名放在路径里的路由
    if (!domain && routeLower.startsWith('/analytics/traffic/')) {
      const segs = route.split('/').filter(Boolean)
      const last = segs[segs.length - 1]
      if (last && last.includes('.')) domain = toolKeyToDomain(last)
    }
    if (domain) return { tool, action: 'site', domain, route }
    return { tool, action: 'other', route }
  }

  return { tool, action: 'other', route }
}

function makeKeywordsHit(tool: ToolDef, rawList: string[], route: string, fromDomain?: string): ToolHit | null {
  const keywords: { key: string; display: string }[] = []
  const seen = new Set<string>()
  for (const rawKw of rawList) {
    const clean = rawKw.replace(/\s+/g, ' ').trim()
    if (!clean || clean === '*') continue
    const key = normalizeQuery(clean)
    if (!key || seen.has(key)) continue
    seen.add(key)
    keywords.push({ key, display: clean })
  }
  if (!keywords.length) return null
  return {
    tool,
    action: 'keyword',
    keyword: keywords[0],
    keywords,
    ...(fromDomain ? { fromDomain } : {}),
    route,
  }
}

function makeKeywordHit(tool: ToolDef, rawKw: string, route: string, fromDomain?: string): ToolHit | null {
  return makeKeywordsHit(tool, [rawKw], route, fromDomain)
}

function parseGoogleTrendsUrl(u: URL, tool: ToolDef): ToolHit {
  const route = u.pathname
  const rawQ = u.searchParams.get('q') ?? ''
  // 多词对比用逗号分隔，过滤掉 Google Knowledge Graph 实体 ID（如 /m/01234）
  const terms = rawQ
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('/m/') && !s.startsWith('/g/'))
  if (terms.length) {
    const hit = makeKeywordsHit(tool, terms, route)
    if (hit) return hit
  }
  return { tool, action: 'other', route }
}

function parseAhrefsUrl(u: URL, tool: ToolDef): ToolHit {
  const route = u.pathname
  const lower = route.toLowerCase()
  const params = u.searchParams
  if (lower.includes('keywords-explorer')) {
    const rawList = (params.get('keyword') ?? params.get('keywords') ?? '').split(',')
    const hit = makeKeywordsHit(tool, rawList, route)
    if (hit) return hit
    return { tool, action: 'other', route }
  }
  if (lower.includes('site-explorer')) {
    const target = params.get('target') ?? ''
    const domain = target ? toolKeyToDomain(target) : undefined
    if (domain) return { tool, action: 'site', domain, route }
  }
  return { tool, action: 'other', route }
}

function parseDirectoryOrSearchUrl(u: URL, tool: ToolDef): ToolHit | null {
  const route = u.pathname
  const lower = route.toLowerCase()
  const params = u.searchParams

  // Reddit 仅把站内搜索当作研究工具，普通帖子/讨论按常规网站访问记录
  if (tool.id === 'reddit') {
    if (!/\/search\/?$/.test(lower)) return null
    const q = params.get('q') ?? ''
    return makeKeywordHit(tool, q, route) ?? { tool, action: 'other', route }
  }

  // Toolify / Product Hunt / TAAFT 搜索页
  const q = params.get('q') ?? params.get('keyword') ?? params.get('search') ?? ''
  if (q && (lower.includes('/search') || lower.includes('/s/'))) {
    const hit = makeKeywordHit(tool, q, route)
    if (hit) return hit
  }
  if (tool.id === 'toolify' && lower.startsWith('/search/')) {
    const seg = decodeURIComponent(route.slice('/search/'.length).split('/')[0] ?? '').replace(/[-+]+/g, ' ')
    const hit = makeKeywordHit(tool, seg, route)
    if (hit) return hit
  }
  if (tool.id === 'taaft' && lower.startsWith('/s/')) {
    const seg = decodeURIComponent(route.slice('/s/'.length).split('/')[0] ?? '').replace(/[-+]+/g, ' ')
    const hit = makeKeywordHit(tool, seg, route)
    if (hit) return hit
  }

  return { tool, action: 'other', route }
}

export function parseToolUrl(raw: string): ToolHit | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  const tool = findTool(u.hostname)
  if (!tool) return null
  // 镜像站代理的 Google 搜索交给 Google 搜索识别（url.ts parseGoogleSearch）
  if (tool.id === 'sim3ue' && u.pathname === '/search' && u.searchParams.get('q')) return null

  if (tool.id === 'sem3ue' || tool.id === 'semrush') return parseSemrushUrl(u, tool)
  if (tool.id === 'gtrends') return parseGoogleTrendsUrl(u, tool)
  if (tool.id === 'ahrefs') return parseAhrefsUrl(u, tool)
  if (tool.id === 'reddit' || tool.id === 'toolify' || tool.id === 'producthunt' || tool.id === 'taaft') {
    return parseDirectoryOrSearchUrl(u, tool)
  }

  // Similarweb / sim.3ue：#/path?a=1&b=2 → route=/path，参数与真实 query 合并（hash 里的优先）
  const hash = u.hash.replace(/^#!?/, '')
  const qIndex = hash.indexOf('?')
  const route = (qIndex >= 0 ? hash.slice(0, qIndex) : hash) || u.pathname
  const params = new URLSearchParams(u.search)
  if (qIndex >= 0) {
    for (const [k, v] of new URLSearchParams(hash.slice(qIndex + 1))) params.set(k, v)
  }

  const routeLower = route.toLowerCase()
  const keyParam = params.get('key')
  // Similarweb / sim.3ue 各类网站分析页（websiteanalysis / organicsearch/pageAnalysis/website-keyword-v2 等）均用 key=域名；排除 appanalysis
  if (keyParam && !routeLower.includes('appanalysis')) {
    const domain = toolKeyToDomain(keyParam)
    if (domain) return { tool, action: 'site', domain, route }
  }

  const kw = params.get('keyword')?.trim()
  if (kw && kw !== '*') {
    return { tool, action: 'keyword', keyword: { key: normalizeQuery(kw), display: kw.replace(/\s+/g, ' ') }, route }
  }

  return { tool, action: 'other', route }
}
