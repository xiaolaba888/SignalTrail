import type { GlobalState, LinkConfidence, TabState } from './types'

/**
 * 关联判断（纯函数，便于测试）。规则见 docs/architecture.md「关联规则」。
 *
 * 只把浏览器真正观测到的跳转标为 confirmed：
 *   SERP --(同标签点击 / 从 SERP 打开新标签)--> 网站
 * 由 confirmed 页面在同一网站内继续点击，保持 confirmed；
 * 跨到另一个网站，或只能靠时间先后判断的，降级为 inferred。
 */

export interface LinkInput {
  transition: string
  qualifiers: string[]
  /** 本次访问的网站档案键 */
  domain: string
  /** 本标签提交前的状态 */
  tab: TabState
  /** 打开本标签的标签状态（仅首次提交且有 opener 时） */
  opener?: TabState
  global: GlobalState
  now: number
  inferWindowMs: number
}

export interface LinkResult {
  sourceVisitId?: number
  viaQuery?: string
  viaConfidence: LinkConfidence
  /** 关联经由研究工具得出 */
  viaTool?: string
}

/** 这些 transition 表示「从上一页过来」 */
const FOLLOW_TRANSITIONS = new Set(['link', 'form_submit', 'reload', 'auto_subframe', 'manual_subframe'])

/** 用户主动发起的新导航：即使之后发生重定向，也不是从上一页过来的 */
const FRESH_TRANSITIONS = new Set(['typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated', 'start_page', 'auto_toplevel'])

function fromPage(page: TabState, domain: string): LinkResult {
  const sourceVisitId = page.currentVisitId
  // 从工具的网站分析页点开被分析的网站：浏览器观测到的跳转，确认
  if (page.currentTool && page.currentToolDomain === domain) {
    return page.currentViaQuery
      ? { sourceVisitId, viaQuery: page.currentViaQuery, viaConfidence: 'confirmed', viaTool: page.currentTool }
      : { sourceVisitId, viaConfidence: 'none', viaTool: page.currentTool }
  }
  if (page.currentQuery) {
    // 上一页就是 SERP（或工具关键词页）：确定由该关键词带来
    return page.currentTool
      ? { sourceVisitId, viaQuery: page.currentQuery, viaConfidence: 'confirmed', viaTool: page.currentTool }
      : { sourceVisitId, viaQuery: page.currentQuery, viaConfidence: 'confirmed' }
  }
  if (page.currentViaQuery) {
    const sameSite = page.currentDomain === domain
    return {
      sourceVisitId,
      viaQuery: page.currentViaQuery,
      viaConfidence: sameSite ? (page.currentViaConfidence ?? 'inferred') : 'inferred',
      ...(page.currentTool && !sameSite ? { viaTool: page.currentTool } : {}),
    }
  }
  // 从 Toolify / New Site Radar / Product Hunt 等工具榜单页直接点开新站：记录发现渠道
  if (page.currentTool && page.currentDomain !== domain) {
    return { sourceVisitId, viaConfidence: 'none', viaTool: page.currentTool }
  }
  return { sourceVisitId, viaConfidence: 'none' }
}

function inferFromRecentSearch(input: LinkInput, base: LinkResult): LinkResult {
  // 优先：最近在研究工具里分析过同一个网站（比「最近一次搜索」更具体）
  const a = input.global.recentAnalyzed?.find(
    (x) => x.domain === input.domain && input.now - x.ts <= input.inferWindowMs,
  )
  if (a) {
    return {
      sourceVisitId: base.sourceVisitId ?? a.visitId,
      viaQuery: a.viaQuery,
      viaConfidence: 'inferred',
      viaTool: a.tool,
    }
  }
  const s = input.global.lastSearch
  if (s && input.now - s.ts <= input.inferWindowMs) {
    return { ...base, viaQuery: s.query, viaConfidence: 'inferred', ...(s.tool ? { viaTool: s.tool } : {}) }
  }
  return base
}

export function decideLink(input: LinkInput): LinkResult {
  const { tab, opener, transition, qualifiers, domain } = input

  // 1. 新标签由另一个标签打开（中键 / target=_blank / Ctrl+Click，兼容扩展重载后从 URL 还原的 opener）
  if (opener && (opener.currentVisitId !== undefined || opener.currentTool !== undefined || opener.currentQuery !== undefined)) {
    const r = fromPage(opener, domain)
    return r.viaQuery ? r : inferFromRecentSearch(input, r)
  }

  // 2. 同标签内跟随链接 / 重定向 / 前进后退
  const isFollow =
    !FRESH_TRANSITIONS.has(transition) &&
    (FOLLOW_TRANSITIONS.has(transition) ||
      qualifiers.includes('client_redirect') ||
      qualifiers.includes('server_redirect') ||
      qualifiers.includes('forward_back'))
  if (isFollow && tab.currentVisitId !== undefined) {
    let r = fromPage(tab, domain)
    // 后退/前进回到旧页面：浏览器顺序上紧挨着 SERP，但不是 SERP 带来的
    if (qualifiers.includes('forward_back') && r.viaConfidence === 'confirmed') {
      r = { ...r, viaConfidence: 'inferred' }
    }
    return r.viaQuery ? r : inferFromRecentSearch(input, r)
  }

  // 3. 地址栏输入、书签等：没有可观测来源，只能按时间推测
  return inferFromRecentSearch(input, { viaConfidence: 'none' })
}
