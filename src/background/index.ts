/**
 * 后台采集（MV3 Service Worker）。
 *
 * 要点（见 docs/architecture.md）：
 * - 所有监听器在顶层同步注册，否则 Service Worker 被唤醒时会漏事件。
 * - 不在内存里保存状态；标签状态在 chrome.storage.session，数据在 IndexedDB。
 * - 事件串行处理，避免同一标签的 commit / title 更新互相覆盖。
 */
import {
  addVisit,
  deleteFavorite,
  getFavorite,
  getKeyword,
  getVisit,
  getWebsite,
  patchFavorite,
  patchVisit,
  purgeDomainsBatch,
  purgeKeywordsBatch,
  putFavorite,
  refineAnalyzedVia,
  setKeywordOrigin,
  upsertAnalyzedSite,
  upsertKeyword,
  upsertToolKeyword,
  upsertWebsite,
  updateWebsiteTitle,
} from '../lib/db'
import { decideLink } from '../lib/linking'
import { startOfDay } from '../lib/stats'
import { parseToolUrl, toolKeyToDomain, type ToolHit } from '../lib/tools'
import type { Favorite, LookupStatusResult, Message, OpportunityStatus, TabState, Visit } from '../lib/types'
import {
  getHostname,
  getSiteDomain,
  isExcluded,
  isGoogleDomain,
  isGoogleHost,
  isGoogleRedirect,
  isHomepage,
  isTrackable,
  normalizeQuery,
  normalizeUrl,
  parseGoogleSearch,
} from '../lib/url'
import { getGlobal, getSettings, getTab, removeTab, setGlobal, setTab } from './state'

/** 同一 URL 在这个时间内重复提交（SPA、重复事件）视为一次 */
const DEDUPE_MS = 5000

// ---------- 串行队列 ----------
let queue: Promise<unknown> = Promise.resolve()
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job)
  queue = next.catch((err) => console.error('[SignalTrail]', err))
  return next
}

// ---------- 导航 ----------

interface NavDetails {
  tabId: number
  url: string
  frameId: number
  transitionType: string
  transitionQualifiers: string[]
  timeStamp: number
}

/** 单段前台聚焦时长上限 30 分钟，防止电脑休眠/挂机拉爆统计 */
const MAX_FOCUS_SEGMENT_MS = 30 * 60_000

/** 结算当前前台聚焦标签页的停留时长并落盘到 Visit.dwellMs */
async function flushActiveFocus(now: number): Promise<void> {
  const global = await getGlobal()
  const focus = global.activeFocus
  if (!focus) return
  const delta = Math.max(0, Math.min(now - focus.since, MAX_FOCUS_SEGMENT_MS))
  if (delta > 0) {
    const tab = await getTab(focus.tabId)
    if (tab.currentVisitId !== undefined) {
      const total = (tab.accumulatedDwellMs ?? 0) + delta
      await setTab(focus.tabId, { ...tab, accumulatedDwellMs: total })
      await patchVisit(tab.currentVisitId, { dwellMs: total })
    }
  }
  await setGlobal({ ...global, activeFocus: undefined })
}

/** 切换前台聚焦目标标签页：先结算上一个标签，再开始给新标签计时 */
async function startActiveFocus(tabId: number, now: number): Promise<void> {
  await flushActiveFocus(now)
  const global = await getGlobal()
  await setGlobal({ ...global, activeFocus: { tabId, since: now } })
}

/** 新页面开始访问时，若该标签正是当前激活标签，确保立即开始前台计时 */
async function syncActiveFocusForTab(tabId: number, now: number): Promise<void> {
  const live = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!live?.active) return
  const global = await getGlobal()
  if (global.activeFocus?.tabId !== tabId) {
    await flushActiveFocus(now)
    const fresh = await getGlobal()
    await setGlobal({ ...fresh, activeFocus: { tabId, since: now } })
  } else {
    await setGlobal({ ...global, activeFocus: { tabId, since: now } })
  }
}

async function finalizeDwell(tabId: number, now: number, closing = false): Promise<void> {
  const global = await getGlobal()
  if (global.activeFocus?.tabId === tabId) {
    await flushActiveFocus(now)
    if (!closing) {
      const fresh = await getGlobal()
      await setGlobal({ ...fresh, activeFocus: { tabId, since: now } })
    }
    return
  }
  const tab = await getTab(tabId)
  if (tab.currentVisitId !== undefined && (tab.accumulatedDwellMs ?? 0) > 0) {
    await patchVisit(tab.currentVisitId, { dwellMs: tab.accumulatedDwellMs })
  }
}

/** 新标签的 opener 信息有效期：超过就不再当作来源 */
const OPENER_TTL_MS = 30_000

function navTime(d: { timeStamp: number }): number {
  return Math.round(d.timeStamp) || Date.now()
}

/** 只保留 opener 信息（window.open 先提交 about:blank 时不能丢） */
function keepOpener(t: TabState): TabState {
  return t.openerTabId !== undefined ? { openerTabId: t.openerTabId, openerSetAt: t.openerSetAt } : {}
}

/** 扩展重载/休眠唤醒后若某标签的 session 状态为空，直接从浏览器当前 URL 还原它的工具/站点上下文 */
async function hydrateTabFromUrl(tabId: number, state: TabState): Promise<TabState> {
  if (state.currentTool !== undefined || state.currentDomain !== undefined || state.currentQuery !== undefined) {
    return state
  }
  const live = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!live?.url || !isTrackable(live.url)) return state
  const hit = parseToolUrl(live.url)
  if (hit) {
    return {
      ...state,
      currentTool: hit.tool.id,
      currentToolDomain: hit.action === 'site' ? hit.domain : undefined,
      currentQuery: hit.action === 'keyword' ? hit.keyword?.key : undefined,
      currentToolKeywords: hit.action === 'keyword' ? (hit.keywords?.map((k) => k.key) ?? (hit.keyword ? [hit.keyword.key] : undefined)) : undefined,
    }
  }
  const serp = parseGoogleSearch(live.url)
  if (serp) return { ...state, currentQuery: serp.key }
  if (!isGoogleDomain(live.url)) return { ...state, currentDomain: getSiteDomain(live.url) }
  return state
}

/** 解析来源标签：优先用 onCreatedNavigationTarget 记录的 openerTabId，兜底仅在点击链接（transitionType=link，如 Ctrl+Click）时读浏览器原生 tab.openerTabId 并还原 URL 上下文 */
async function resolveOpener(
  tabId: number,
  tab: TabState,
  now: number,
  transitionType: string,
): Promise<TabState | undefined> {
  let openerId =
    tab.openerTabId !== undefined &&
    (tab.openerSetAt === undefined || Math.abs(now - tab.openerSetAt) <= OPENER_TTL_MS)
      ? tab.openerTabId
      : undefined
  if (
    openerId === undefined &&
    tab.currentVisitId === undefined &&
    (transitionType === 'link' || transitionType === 'generated')
  ) {
    const live = await chrome.tabs.get(tabId).catch(() => undefined)
    if (live?.openerTabId !== undefined && live.openerTabId !== tabId) {
      openerId = live.openerTabId
    }
  }
  if (openerId === undefined) return undefined
  return hydrateTabFromUrl(openerId, await getTab(openerId))
}

function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a)
    const y = new URL(b)
    return x.origin === y.origin && x.pathname === y.pathname
  } catch {
    return false
  }
}

// ---------- 研究工具（sim.3ue / Similarweb） ----------

const MAX_RECENT_ANALYZED = 30
/** 列表点击与随后的分析跳转配对的有效期 */
const ROW_CLICK_TTL_MS = 10_000

/**
 * 研究工具页面：工具本身不算访问网站、不建网站档案；
 * 记录「查了哪个关键词」「分析了哪个网站」，并把它们接到后续的浏览上。
 */
async function handleToolPage(
  d: NavDetails,
  hit: ToolHit,
  tab: TabState,
  now: number,
  normUrl: string,
  hostname: string,
  inferWindowMs: number,
): Promise<void> {
  const toolId = hit.tool.id
  const sameTool = tab.currentTool === toolId
  const hitKeywords =
    hit.action === 'keyword' ? (hit.keywords?.length ? hit.keywords : hit.keyword ? [hit.keyword] : []) : []
  const currentKeywords = tab.currentToolKeywords ?? (tab.currentQuery ? [tab.currentQuery] : [])
  const currentSet = new Set(currentKeywords)
  const newKeywords = sameTool ? hitKeywords.filter((k) => !currentSet.has(k.key)) : hitKeywords

  // 同一工具内重复：同一个（或同一组）关键词换筛选条件、删掉对比词但无新词、同一网站切换分析子页、或仍在工具其他页内切换，只更新网址
  const repeat =
    sameTool &&
    ((hit.action === 'keyword' && newKeywords.length === 0) ||
      (hit.action === 'site' && tab.currentToolDomain === hit.domain) ||
      (hit.action === 'other' && !tab.currentQuery && !tab.currentToolDomain))
  if (repeat) {
    await setTab(d.tabId, {
      ...tab,
      currentNormUrl: normUrl,
      ...(hit.action === 'keyword' && hitKeywords.length
        ? { currentQuery: hitKeywords[0].key, currentToolKeywords: hitKeywords.map((k) => k.key) }
        : {}),
    })
    return
  }

  await finalizeDwell(d.tabId, now)

  const opener = await resolveOpener(d.tabId, tab, now, d.transitionType)
  const global = await getGlobal()
  const domain = getSiteDomain(d.url)
  const base = {
    url: d.url,
    normUrl,
    domain,
    hostname,
    title: '',
    ts: now,
    tabId: d.tabId,
    transition: d.transitionType,
    transitionQualifiers: d.transitionQualifiers,
    tool: toolId,
  }
  const tabBase = {
    currentNormUrl: normUrl,
    currentDomain: domain,
    currentStart: now,
    currentTool: toolId,
    lastSerp: tab.lastSerp,
    lastToolKeyword: tab.lastToolKeyword,
  }

  if (hit.action === 'keyword') {
    const last = tab.lastToolKeyword
    // 同一标签里当天回到刚才查过的关键词页（后退、或点工具里的链接）：同一次研究，复用原来那次查询，不重复计数
    const sameDay = last?.ts !== undefined && startOfDay(last.ts) === startOfDay(now)
    const lastSeenKeys = new Set(
      last && sameDay && last.tool === toolId ? (last.keys?.length ? last.keys : [last.key]) : [],
    )
    const toRecord = newKeywords.filter((k) => !lastSeenKeys.has(k.key))
    const allKeys = hitKeywords.map((k) => k.key)
    if (toRecord.length === 0) {
      await setTab(d.tabId, {
        ...tabBase,
        currentVisitId: last?.visitId ?? tab.currentVisitId,
        currentQuery: hitKeywords[0]?.key ?? last?.key,
        currentToolKeywords: allKeys,
      })
      return
    }
    const recentSite =
      global.lastSite && now - global.lastSite.ts <= inferWindowMs ? global.lastSite.domain : undefined
    const openerParent = opener?.currentTool === toolId && !opener.currentToolDomain ? opener.currentQuery : undefined
    let lastVisitId: number | undefined
    for (const kw of toRecord) {
      const id = await addVisit({
        ...base,
        toolKeyword: kw.key,
        sourceVisitId: tab.currentVisitId ?? opener?.currentVisitId,
        viaConfidence: 'none',
      })
      lastVisitId = id
      // 从域名分析页（同标签或新标签）点进关键词、或从种子词页点进/复制查词：记录来源域名与衍生关系
      const copied = global.recentCopiedKeywords?.find((x) => x.key === kw.key && now - x.ts <= inferWindowMs)
      const parent = openerParent ?? (copied?.seed && copied.seed !== kw.key ? copied.seed : undefined)
      const fromDomain =
        hit.fromDomain ?? opener?.currentToolDomain ?? tab.currentToolDomain ?? copied?.fromDomain ?? recentSite
      await upsertToolKeyword(kw.key, kw.display, now, toolId, fromDomain, parent)
    }
    const primary = toRecord[toRecord.length - 1]
    // 工具里查的词也算「最近研究的词」，标记来源工具，避免串入 Google 搜索轨迹
    await setGlobal({ ...global, lastSearch: { query: primary.key, ts: now, tool: toolId } })
    const mergedKeys = [...new Set([...lastSeenKeys, ...allKeys])].slice(-50)
    // currentQuery 让工具内的跳转（点进网站分析）按「从关键词页过来」确认
    await setTab(d.tabId, {
      ...tabBase,
      currentVisitId: lastVisitId,
      currentQuery: primary.key,
      currentToolKeywords: allKeys,
      lastToolKeyword: { tool: toolId, key: primary.key, keys: mergedKeys, visitId: lastVisitId!, ts: now },
      accumulatedDwellMs: 0,
    })
    await syncActiveFocusForTab(d.tabId, now)
    return
  }

  // 工具内导航：只保留浏览器明确观测到的关联（如从工具关键词页点进网站分析 → confirmed）；
  // 不按全局时间窗口把无关的 Google 搜索强行「推测」挂到工具首页或手动输入的网站分析上
  const rawLink = decideLink({
    transition: d.transitionType,
    qualifiers: d.transitionQualifiers,
    domain,
    tab,
    opener,
    global,
    now,
    inferWindowMs,
  })
  const link =
    rawLink.viaConfidence === 'confirmed'
      ? rawLink
      : { sourceVisitId: rawLink.sourceVisitId, viaConfidence: 'none' as const }

  if (hit.action === 'site') {
    const analyzed = hit.domain!
    // 刚在关键词列表里点了这一行的域名：关联到那一行的关键词（确认），而不是种子词
    const row = tab.pendingRowClick
    if (row && row.domain === analyzed && Math.abs(now - row.ts) <= ROW_CLICK_TTL_MS) {
      link.sourceVisitId = tab.currentVisitId
      link.viaQuery = row.key
      link.viaConfidence = 'confirmed'
      await upsertToolKeyword(row.key, row.display, now, toolId, undefined, row.seed)
    }
    const id = await addVisit({ ...base, ...link, viaTool: undefined, toolDomain: analyzed })
    await upsertAnalyzedSite(analyzed, now, link.viaQuery)
    const ref = { domain: analyzed, ts: now, visitId: id, tool: toolId, viaQuery: link.viaQuery, viaConfidence: link.viaConfidence }
    await setGlobal({
      ...global,
      // 之后的 Google 搜索把被分析的网站当作「发现来源」，而不是工具自己
      lastSite: { domain: analyzed, ts: now },
      recentAnalyzed: [ref, ...(global.recentAnalyzed ?? []).filter((x) => x.domain !== analyzed)].slice(
        0,
        MAX_RECENT_ANALYZED,
      ),
    })
    await setTab(d.tabId, {
      ...tabBase,
      currentVisitId: id,
      currentViaQuery: link.viaQuery,
      currentViaConfidence: link.viaConfidence,
      currentToolDomain: analyzed,
      accumulatedDwellMs: 0,
    })
    await syncActiveFocusForTab(d.tabId, now)
    return
  }

  // 工具里的其他页面：记一条工具访问，保留关键词上下文
  const id = await addVisit({ ...base, ...link, viaTool: undefined })
  await setTab(d.tabId, {
    ...tabBase,
    currentVisitId: id,
    currentViaQuery: link.viaQuery,
    currentViaConfidence: link.viaConfidence,
    accumulatedDwellMs: 0,
  })
  await syncActiveFocusForTab(d.tabId, now)
}

/**
 * 内容脚本报告：在工具关键词列表里点了某行的域名。
 * 通常先于 hash 跳转到达，先存起来等配对；如果跳转已经记录（消息晚到），就直接修正那次分析。
 */
async function handleRowClick(tabId: number, keyword: string, rawDomain: string): Promise<void> {
  const domain = toolKeyToDomain(rawDomain)
  const key = normalizeQuery(keyword)
  if (!domain || !key) return
  const display = keyword.replace(/\s+/g, ' ').trim()
  const now = Date.now()
  const tab = await getTab(tabId)
  const seed = tab.currentToolDomain === undefined ? tab.currentQuery : tab.lastToolKeyword?.key

  const late =
    tab.currentTool !== undefined &&
    tab.currentToolDomain === domain &&
    tab.currentVisitId !== undefined &&
    tab.currentStart !== undefined &&
    Math.abs(now - tab.currentStart) <= ROW_CLICK_TTL_MS
  if (late) {
    const prevVia = tab.currentViaQuery
    await patchVisit(tab.currentVisitId!, { viaQuery: key, viaConfidence: 'confirmed' })
    await upsertToolKeyword(key, display, now, tab.currentTool!, undefined, tab.lastToolKeyword?.key)
    await refineAnalyzedVia(domain, prevVia, key)
    const global = await getGlobal()
    await setGlobal({
      ...global,
      recentAnalyzed: global.recentAnalyzed?.map((a) =>
        a.visitId === tab.currentVisitId ? { ...a, viaQuery: key, viaConfidence: 'confirmed' as const } : a,
      ),
    })
    await setTab(tabId, { ...tab, currentViaQuery: key, currentViaConfidence: 'confirmed' })
    return
  }
  await setTab(tabId, { ...tab, pendingRowClick: { key, display, domain, seed, ts: now } })
}

const MAX_RECENT_COPIED = 30

/**
 * 内容脚本报告：在研究工具里复制或右键选中了某个关键词。
 * 存到全局状态，等随后用户在任意标签页 Google 搜索（或工具查词）时自动把该词关联回种子词 / 分析网站。
 */
async function handleKeywordCopy(tabId: number, rawKeyword: string): Promise<void> {
  const key = normalizeQuery(rawKeyword)
  if (!key) return
  const display = rawKeyword.replace(/\s+/g, ' ').trim()
  const now = Date.now()
  const tab = await getTab(tabId)
  let tool = tab.currentTool
  let seed = tab.currentToolDomain === undefined ? tab.currentQuery : undefined
  let fromDomain = tab.currentToolDomain

  // 兜底：若页面是在扩展重启/重载前打开的，tab session 可能为空，直接从当前 URL 解析
  if (!tool) {
    const t = await chrome.tabs.get(tabId).catch(() => undefined)
    const hit = t?.url ? parseToolUrl(t.url) : null
    if (hit) {
      tool = hit.tool.id
      if (hit.action === 'keyword') seed = hit.keyword?.key
      else if (hit.action === 'site') fromDomain = hit.domain
    }
  }
  if (!tool) return

  const global = await getGlobal()
  const ref = { key, display, ts: now, tool, seed, fromDomain }
  await setGlobal({
    ...global,
    recentCopiedKeywords: [ref, ...(global.recentCopiedKeywords ?? []).filter((x) => x.key !== key)].slice(
      0,
      MAX_RECENT_COPIED,
    ),
  })
}

async function handleNavigation(d: NavDetails, fromHistory = false): Promise<void> {
  if (d.frameId !== 0) return
  const now = navTime(d)
  const tab = await getTab(d.tabId)

  if (!isTrackable(d.url)) {
    await finalizeDwell(d.tabId, now)
    await setTab(d.tabId, keepOpener(tab))
    return
  }
  // Google 的 /url 跳转中间页：不记录，保持 SERP 状态，后续落地页仍能确认来源
  if (isGoogleRedirect(d.url)) return

  const serp = parseGoogleSearch(d.url)
  // Google 首页、图片详情等非搜索页：不记录，也不改变标签状态（上一页仍是后续搜索的来源）
  if (!serp && isGoogleHost(d.url)) return

  const settings = await getSettings()
  // 暂停记录期间直接跳过（过了截止时间自动恢复）
  if (settings.pausedUntil && now < settings.pausedUntil) return

  const hostname = getHostname(d.url)
  const hit = parseToolUrl(d.url)
  // 排除域名检查：对于内置研究工具（sim.3ue.co / sem.3ue.co）及代理 Google 搜索（serp），仅精确匹配该主机名时才排除，避免屏蔽主域 3ue.co 误伤
  const excluded =
    hit || serp
      ? settings.excludeDomains.some((e) => e.trim().toLowerCase() === hostname)
      : isExcluded(hostname, settings.excludeDomains)
  if (excluded) {
    await finalizeDwell(d.tabId, now)
    await setTab(d.tabId, {})
    return
  }

  const normUrl = normalizeUrl(d.url)
  if (tab.currentNormUrl === normUrl && tab.currentStart !== undefined && now - tab.currentStart < DEDUPE_MS) {
    return
  }

  if (hit) {
    await handleToolPage(d, hit, tab, now, normUrl, hostname, settings.inferWindowMinutes * 60_000)
    return
  }

  // 同一关键词的 SERP 再次提交（Google 改写 sei/ved 参数、翻页、切换图片/视频标签）：同一次搜索
  if (serp && !tab.currentTool && tab.currentQuery === serp.key) {
    await setTab(d.tabId, { ...tab, currentNormUrl: normUrl })
    return
  }

  // 普通网页原地刷新（同一规范化 URL）：不重复计入访问次数和页面浏览
  if (!serp && d.transitionType === 'reload' && tab.currentNormUrl === normUrl && tab.currentVisitId !== undefined) {
    return
  }

  // 单页应用在同一页面内改参数（筛选、无限滚动）：更新当前访问，不算新访问
  if (
    fromHistory &&
    !serp &&
    tab.currentVisitId !== undefined &&
    tab.currentNormUrl &&
    samePage(tab.currentNormUrl, normUrl)
  ) {
    await patchVisit(tab.currentVisitId, { url: d.url, normUrl })
    await setTab(d.tabId, { ...tab, currentNormUrl: normUrl })
    return
  }

  await finalizeDwell(d.tabId, now)

  const opener = await resolveOpener(d.tabId, tab, now, d.transitionType)
  const global = await getGlobal()
  const domain = getSiteDomain(d.url)
  const inferWindowMs = settings.inferWindowMinutes * 60_000

  const base = {
    url: d.url,
    normUrl,
    domain,
    hostname,
    title: '',
    ts: now,
    tabId: d.tabId,
    transition: d.transitionType,
    transitionQualifiers: d.transitionQualifiers,
  }

  if (serp) {
    const isReturn = d.transitionQualifiers.includes('forward_back') || d.transitionType === 'reload'
    const sameDaySerp = tab.lastSerp?.ts !== undefined && startOfDay(tab.lastSerp.ts) === startOfDay(now)
    // 当天内后退或刷新回到刚才的 SERP：复用原来那次搜索，不新增访问、不增加搜索次数
    if (isReturn && sameDaySerp && tab.lastSerp?.key === serp.key) {
      await upsertKeyword(serp.key, serp.display, now, undefined, false)
      await setGlobal({ ...global, lastSearch: { query: serp.key, ts: now } })
      await setTab(d.tabId, {
        currentVisitId: tab.lastSerp.visitId,
        currentNormUrl: normUrl,
        currentDomain: domain,
        currentStart: now,
        currentQuery: serp.key,
        lastSerp: tab.lastSerp,
      })
      return
    }
    // Google 搜索：记录关键词；推测它是从最近研究的网站衍生出来的
    const visit: Visit = {
      ...base,
      query: serp.key,
      sourceVisitId: tab.currentVisitId ?? opener?.currentVisitId,
      viaConfidence: 'none',
    }
    const id = await addVisit(visit)
    const recentSite =
      global.lastSite && now - global.lastSite.ts <= inferWindowMs ? global.lastSite.domain : undefined
    const copied = global.recentCopiedKeywords?.find((x) => x.key === serp.key && now - x.ts <= inferWindowMs)
    const openerSeed = opener?.currentTool && !opener.currentToolDomain ? opener.currentQuery : undefined
    const recentToolSeed =
      global.lastSearch?.tool &&
      now - global.lastSearch.ts <= inferWindowMs &&
      serp.key !== global.lastSearch.query &&
      serp.key.includes(global.lastSearch.query)
        ? global.lastSearch.query
        : undefined
    const parentKey =
      (openerSeed && openerSeed !== serp.key ? openerSeed : undefined) ??
      (copied?.seed && copied.seed !== serp.key ? copied.seed : undefined) ??
      recentToolSeed
    const fromDomain = copied?.fromDomain ?? opener?.currentToolDomain ?? recentSite
    await upsertKeyword(serp.key, serp.display, now, fromDomain, true, parentKey)
    await setGlobal({ ...global, lastSearch: { query: serp.key, ts: now } })
    await setTab(d.tabId, {
      currentVisitId: id,
      currentNormUrl: normUrl,
      currentDomain: domain,
      currentStart: now,
      currentQuery: serp.key,
      lastSerp: { key: serp.key, visitId: id, ts: now },
      accumulatedDwellMs: 0,
    })
    await syncActiveFocusForTab(d.tabId, now)
    return
  }

  const link = decideLink({
    transition: d.transitionType,
    qualifiers: d.transitionQualifiers,
    domain,
    tab,
    opener,
    global,
    now,
    inferWindowMs,
  })
  // 在工具关键词列表里点某行的外链图标，新标签直接打开网站：关联到那一行的关键词（确认）
  const row = opener?.pendingRowClick
  if (opener?.currentTool && row && row.domain === domain && Math.abs(now - row.ts) <= ROW_CLICK_TTL_MS) {
    link.sourceVisitId = opener.currentVisitId
    link.viaQuery = row.key
    link.viaConfidence = 'confirmed'
    link.viaTool = opener.currentTool
    await upsertToolKeyword(row.key, row.display, now, opener.currentTool, undefined, row.seed)
    if (tab.openerTabId !== undefined) {
      const { pendingRowClick: _, ...restOpener } = opener
      await setTab(tab.openerTabId, restOpener)
    }
  }
  const visit: Visit = { ...base, ...link }
  const id = await addVisit(visit)
  await upsertWebsite(domain, '', isHomepage(d.url), now)
  // docs.google.com 等 Google 子站不作为关键词的「发现来源」
  if (!isGoogleDomain(d.url)) await setGlobal({ ...global, lastSite: { domain, ts: now } })
  await setTab(d.tabId, {
    currentVisitId: id,
    currentNormUrl: normUrl,
    currentDomain: domain,
    currentStart: now,
    currentViaQuery: link.viaQuery,
    currentViaConfidence: link.viaConfidence,
    lastSerp: tab.lastSerp,
    accumulatedDwellMs: 0,
  })
  await syncActiveFocusForTab(d.tabId, now)
}

/** 没有 <title> 的页面，Chrome 会把 URL 当作标题，这种不写入 */
function isPlaceholderTitle(title: string, url: string): boolean {
  const bare = url.replace(/^https?:\/\//, '')
  return title === url || bare.startsWith(title)
}

/** Title 在 commit 之后才就绪：写回当前访问和网站档案 */
async function handleTitle(tabId: number, url: string | undefined, title: string | undefined): Promise<void> {
  if (!title || !url || isPlaceholderTitle(title, url)) return
  const tab = await getTab(tabId)
  if (tab.currentVisitId === undefined || tab.currentNormUrl !== normalizeUrl(url)) return
  const v = await getVisit(tab.currentVisitId)
  if (!v || v.title === title) return
  await patchVisit(tab.currentVisitId, { title })
  if (!v.query && !v.tool) await updateWebsiteTitle(v.domain, title, isHomepage(v.url))
}

/**
 * 新标签的来源。正常情况下先于新标签的 onCommitted 到达；
 * 如果晚到（新页面已经记录），就按 opener 重新判断这一次访问的关联。
 */
async function handleCreatedTarget(d: { tabId: number; sourceTabId: number; timeStamp: number }): Promise<void> {
  const now = navTime(d)
  const tab = await getTab(d.tabId)
  const lateCommit =
    tab.currentVisitId !== undefined &&
    tab.currentStart !== undefined &&
    Math.abs(now - tab.currentStart) <= OPENER_TTL_MS
  if (lateCommit) {
    const [rawOpener, global, settings] = await Promise.all([getTab(d.sourceTabId), getGlobal(), getSettings()])
    const opener = await hydrateTabFromUrl(d.sourceTabId, rawOpener)
    const inferWindowMs = settings.inferWindowMinutes * 60_000

    // 1. 普通网站页晚到：重新用 opener 判断，同时补查工具关键词表的行外链点击
    if (tab.currentTool === undefined && tab.currentQuery === undefined) {
      const domain = tab.currentDomain ?? ''
      const link = decideLink({
        transition: 'link',
        qualifiers: [],
        domain,
        tab: {},
        opener,
        global,
        now,
        inferWindowMs,
      })
      const row = opener.pendingRowClick
      if (opener.currentTool && row && row.domain === domain && Math.abs(now - row.ts) <= ROW_CLICK_TTL_MS) {
        link.sourceVisitId = opener.currentVisitId
        link.viaQuery = row.key
        link.viaConfidence = 'confirmed'
        link.viaTool = opener.currentTool
        await upsertToolKeyword(row.key, row.display, now, opener.currentTool, undefined, row.seed)
        const { pendingRowClick: _, ...restOpener } = opener
        await setTab(d.sourceTabId, restOpener)
      }
      await patchVisit(tab.currentVisitId!, link)
      await setTab(d.tabId, { ...tab, currentViaQuery: link.viaQuery, currentViaConfidence: link.viaConfidence })
      return
    }

    // 2. 工具网站分析页晚到：补写来源关键词与行点击配对（仅保留 confirmed，不把无关搜索推测挂到工具分析页）
    if (tab.currentTool !== undefined && tab.currentToolDomain) {
      const analyzed = tab.currentToolDomain
      const rawLink = decideLink({
        transition: 'link',
        qualifiers: [],
        domain: tab.currentDomain ?? '',
        tab: {},
        opener,
        global,
        now,
        inferWindowMs,
      })
      const link =
        rawLink.viaConfidence === 'confirmed'
          ? rawLink
          : { sourceVisitId: rawLink.sourceVisitId, viaConfidence: 'none' as const }
      const row = opener.pendingRowClick
      if (opener.currentTool && row && row.domain === analyzed && Math.abs(now - row.ts) <= ROW_CLICK_TTL_MS) {
        link.sourceVisitId = opener.currentVisitId
        link.viaQuery = row.key
        link.viaConfidence = 'confirmed'
        await upsertToolKeyword(row.key, row.display, now, tab.currentTool, undefined, row.seed)
        const { pendingRowClick: _, ...restOpener } = opener
        await setTab(d.sourceTabId, restOpener)
      }
      if (link.viaQuery) {
        const prevVia = tab.currentViaQuery
        await patchVisit(tab.currentVisitId!, {
          sourceVisitId: link.sourceVisitId,
          viaQuery: link.viaQuery,
          viaConfidence: link.viaConfidence,
        })
        await refineAnalyzedVia(analyzed, prevVia, link.viaQuery)
        await setGlobal({
          ...global,
          recentAnalyzed: global.recentAnalyzed?.map((a) =>
            a.visitId === tab.currentVisitId
              ? { ...a, viaQuery: link.viaQuery, viaConfidence: link.viaConfidence }
              : a,
          ),
        })
        await setTab(d.tabId, { ...tab, currentViaQuery: link.viaQuery, currentViaConfidence: link.viaConfidence })
      }
      return
    }

    // 3. 工具关键词页晚到：补写衍生父词（parentKey）或来源域名（fromDomain，不重复加 toolCount）与来源 visitId
    if (tab.currentTool !== undefined && tab.currentQuery && !tab.currentToolDomain) {
      if (opener.currentTool === tab.currentTool) {
        if (opener.currentVisitId !== undefined) {
          await patchVisit(tab.currentVisitId!, { sourceVisitId: opener.currentVisitId })
        }
        const parent = !opener.currentToolDomain ? opener.currentQuery : undefined
        const fromDomain = opener.currentToolDomain
        await setKeywordOrigin(tab.currentQuery, parent, fromDomain)
      }
      return
    }
  }
  await setTab(d.tabId, { ...tab, openerTabId: d.sourceTabId, openerSetAt: now })
}

const BUILTIN_NOISE_MIGRATION_V1 = ['3ue.co', 'chatgpt.com', 'chat.openai.com', 'youtube.com', 'x.com', 'twitter.com']

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== 'update') return
  void enqueue(async () => {
    const flag = await chrome.storage.local.get('migratedNoiseV1')
    if (flag.migratedNoiseV1) return
    await excludeDomainsBatch(BUILTIN_NOISE_MIGRATION_V1, true)
    await chrome.storage.local.set({ migratedNoiseV1: true })
  })
})

chrome.webNavigation.onCommitted.addListener((d) => {
  void enqueue(() => handleNavigation(d))
})

// 只改 # 后面的部分（单页应用 hash 路由，如 Similarweb）
chrome.webNavigation.onReferenceFragmentUpdated.addListener((d) => {
  void enqueue(() => handleNavigation(d, true))
})

chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  void enqueue(() => handleNavigation(d, true))
})

chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
  void enqueue(() => handleCreatedTarget(d))
})

chrome.webNavigation.onCompleted.addListener((d) => {
  if (d.frameId !== 0) return
  void enqueue(async () => {
    const t = await chrome.tabs.get(d.tabId).catch(() => undefined)
    await handleTitle(d.tabId, t?.url, t?.title)
  })
})

chrome.tabs.onUpdated.addListener((tabId, info, t) => {
  // SPA 工具页（如 Similarweb / sim.3ue）有时只触发 tabs.onUpdated.url 而未触发 webNavigation hash 事件；
  // 延迟 300ms 兜底：让 webNavigation（含 forward_back 标记）与内容脚本 tool-row-click 先行处理，仅当仍未记录时补采
  if (info.url && parseToolUrl(info.url)) {
    const nextUrl = info.url
    const targetNorm = normalizeUrl(nextUrl)
    setTimeout(() => {
      void enqueue(async () => {
        const live = await chrome.tabs.get(tabId).catch(() => undefined)
        if (!live?.url || normalizeUrl(live.url) !== targetNorm) return
        const tab = await getTab(tabId)
        if (tab.currentNormUrl === targetNorm) return
        await handleNavigation(
          {
            tabId,
            url: nextUrl,
            frameId: 0,
            transitionType: 'link',
            transitionQualifiers: [],
            timeStamp: Date.now(),
          },
          true,
        )
      })
    }, 300)
  }
  if (info.title) void enqueue(() => handleTitle(tabId, t.url, info.title))
})

chrome.tabs.onActivated.addListener((info) => {
  void enqueue(() => startActiveFocus(info.tabId, Date.now()))
})

chrome.windows?.onFocusChanged.addListener((windowId) => {
  void enqueue(async () => {
    const now = Date.now()
    if (windowId === chrome.windows.WINDOW_ID_NONE) {
      await flushActiveFocus(now)
      return
    }
    const [active] = await chrome.tabs.query({ active: true, windowId }).catch(() => [])
    if (active?.id !== undefined) {
      await startActiveFocus(active.id, now)
    } else {
      await flushActiveFocus(now)
    }
  })
})

chrome.tabs.onRemoved.addListener((tabId) => {
  void enqueue(async () => {
    await finalizeDwell(tabId, Date.now(), true)
    await removeTab(tabId)
  })
})

// 标签 ID 被替换（预加载页面换入）：把状态搬到新 ID
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void enqueue(async () => {
    const old = await getTab(removedTabId)
    if (Object.keys(old).length) await setTab(addedTabId, old)
    await removeTab(removedTabId)
  })
})

// ---------- 收藏 / 机会池 / 去重查询 / 一键排除 ----------

async function favoriteSite(tabId: number, status?: OpportunityStatus): Promise<Favorite> {
  const t = await chrome.tabs.get(tabId)
  if (!t.url || !isTrackable(t.url)) throw new Error('当前页面无法收藏')
  const tab = await getTab(tabId)
  const domain = getSiteDomain(t.url)
  const id = `site:${domain}`
  const existing = await getFavorite(id)
  const fav: Favorite = {
    id,
    kind: 'site',
    key: domain,
    title: t.title ?? existing?.title ?? domain,
    url: t.url,
    ts: Date.now(),
    context: existing?.context?.viaQuery
      ? existing.context
      : { viaQuery: tab.currentViaQuery, viaConfidence: tab.currentViaConfidence },
    status: status ?? existing?.status ?? 'inbox',
    note: existing?.note,
    tags: existing?.tags,
  }
  await putFavorite(fav)
  return fav
}

async function favoriteKeyword(query: string, url: string, status?: OpportunityStatus): Promise<Favorite> {
  const key = normalizeQuery(query)
  if (!key) throw new Error('关键词为空')
  const id = `keyword:${key}`
  const [kw, existing] = await Promise.all([getKeyword(key), getFavorite(id)])
  const fav: Favorite = {
    id,
    kind: 'keyword',
    key,
    title: kw?.display ?? existing?.title ?? query.trim(),
    url,
    ts: Date.now(),
    context: existing?.context?.fromDomain ? existing.context : { fromDomain: kw?.fromDomain },
    status: status ?? existing?.status ?? 'inbox',
    note: existing?.note,
    tags: existing?.tags,
  }
  await putFavorite(fav)
  return fav
}

/** 批量查询域名/关键词在本地库里的历史记录与机会池状态，供 SERP 和研究工具页内去重高亮 */
async function lookupStatus(rawDomains?: string[], rawKeywords?: string[]): Promise<LookupStatusResult> {
  const domains: LookupStatusResult['domains'] = {}
  const keywords: LookupStatusResult['keywords'] = {}

  if (rawDomains?.length) {
    const unique = [...new Set(rawDomains.slice(0, 120))]
    await Promise.all(
      unique.map(async (raw) => {
        const key = toolKeyToDomain(raw) ?? raw.trim().toLowerCase().replace(/^www\./, '')
        if (!key) return
        const [w, fav] = await Promise.all([getWebsite(key), getFavorite(`site:${key}`)])
        if (w || fav) {
          domains[raw] = {
            visitCount: w?.visitCount ?? 0,
            analyzedCount: w?.analyzedCount ?? 0,
            favStatus: fav ? (fav.status ?? 'inbox') : undefined,
          }
        }
      }),
    )
  }

  if (rawKeywords?.length) {
    const unique = [...new Set(rawKeywords.slice(0, 120))]
    await Promise.all(
      unique.map(async (raw) => {
        const key = normalizeQuery(raw)
        if (!key) return
        const [k, fav] = await Promise.all([getKeyword(key), getFavorite(`keyword:${key}`)])
        if (k || fav) {
          keywords[raw] = {
            searchCount: k?.searchCount ?? 0,
            toolCount: k?.toolCount ?? 0,
            favStatus: fav ? (fav.status ?? 'inbox') : undefined,
          }
        }
      }),
    )
  }

  return { domains, keywords }
}

/** 一键把噪音域名加入排除名单；purge=true 时顺手清理已有网站档案和访问记录 */
async function excludeDomainsBatch(rawDomains: string[], purge = false): Promise<{ domains: string[]; removedVisits: number }> {
  const cleaned = [
    ...new Set(
      rawDomains
        .map((r) =>
          r
            .trim()
            .toLowerCase()
            .replace(/^[a-z]+:\/\//, '')
            .replace(/[/?#:].*$/, '')
            .replace(/^\.+/, ''),
        )
        .filter(Boolean),
    ),
  ]
  if (!cleaned.length) throw new Error('域名为空')
  const cur = await getSettings()
  const nextList = [...new Set([...cur.excludeDomains, ...cleaned])]
  await chrome.storage.local.set({ settings: { ...cur, excludeDomains: nextList } })
  const removedVisits = purge ? await purgeDomainsBatch(cleaned) : 0
  return { domains: cleaned, removedVisits }
}

async function excludeDomain(rawDomain: string, purge = false): Promise<{ domain: string; removedVisits: number }> {
  const r = await excludeDomainsBatch([rawDomain], purge)
  return { domain: r.domains[0], removedVisits: r.removedVisits }
}

async function setPause(pausedUntil: number): Promise<{ pausedUntil: number }> {
  const cur = await getSettings()
  const next = pausedUntil > Date.now() ? pausedUntil : 0
  await chrome.storage.local.set({ settings: { ...cur, pausedUntil: next } })
  if (next > 0) {
    void chrome.action.setBadgeText({ text: 'OFF' })
    void chrome.action.setBadgeBackgroundColor({ color: '#b54708' })
  } else {
    void chrome.action.setBadgeText({ text: '' })
  }
  return { pausedUntil: next }
}

function flashBadge(text: string, color: string) {
  void chrome.action.setBadgeText({ text })
  void chrome.action.setBadgeBackgroundColor({ color })
  setTimeout(() => {
    void getSettings().then((s) => {
      if (s.pausedUntil && Date.now() < s.pausedUntil) {
        void chrome.action.setBadgeText({ text: 'OFF' })
        void chrome.action.setBadgeBackgroundColor({ color: '#b54708' })
      } else {
        void chrome.action.setBadgeText({ text: '' })
      }
    })
  }, 1500)
}

/** 快捷键一键收藏（Alt+S）或一键放弃（Alt+X）当前活动标签页的网站/关键词 */
async function handleQuickCommand(command: string): Promise<void> {
  const status: OpportunityStatus = command === 'quick-drop' ? 'dropped' : 'candidate'
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!t?.id || !t.url || !isTrackable(t.url)) return
  const serp = parseGoogleSearch(t.url)
  const tool = parseToolUrl(t.url)
  if (serp) {
    await favoriteKeyword(serp.display, t.url, status)
  } else if (tool?.action === 'keyword' && tool.keyword) {
    await favoriteKeyword(tool.keyword.display, t.url, status)
  } else if (tool?.action === 'site' && tool.domain) {
    const id = `site:${tool.domain}`
    const existing = await getFavorite(id)
    await putFavorite({
      id,
      kind: 'site',
      key: tool.domain,
      title: existing?.title ?? tool.domain,
      url: `https://${tool.domain}/`,
      ts: Date.now(),
      context: existing?.context ?? {},
      status,
      note: existing?.note,
      tags: existing?.tags,
    })
  } else {
    await favoriteSite(t.id, status)
  }
  flashBadge(status === 'dropped' ? '✗' : '★', status === 'dropped' ? '#b42318' : '#067647')
}

chrome.commands?.onCommand.addListener((command) => {
  if (command === 'quick-favorite' || command === 'quick-drop') {
    void enqueue(() => handleQuickCommand(command))
  }
})

chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  const run = async () => {
    switch (msg.type) {
      case 'favorite-site':
        return favoriteSite(msg.tabId, msg.status)
      case 'favorite-keyword':
        return favoriteKeyword(msg.query, msg.url, msg.status)
      case 'patch-favorite':
        return (await patchFavorite(msg.id, { status: msg.status, note: msg.note, tags: msg.tags })) ?? null
      case 'unfavorite':
        await deleteFavorite(msg.id)
        return null
      case 'is-favorite':
        return (await getFavorite(msg.id)) ?? null
      case 'tool-row-click':
        if (sender.tab?.id !== undefined) await handleRowClick(sender.tab.id, msg.keyword, msg.domain)
        return null
      case 'tool-keyword-copy':
        if (sender.tab?.id !== undefined) await handleKeywordCopy(sender.tab.id, msg.keyword)
        return null
      case 'lookup-status':
        return lookupStatus(msg.domains, msg.keywords)
      case 'exclude-domain':
        return excludeDomain(msg.domain, msg.purge)
      case 'exclude-domains-batch':
        return excludeDomainsBatch(msg.domains, msg.purge)
      case 'delete-keywords':
        return purgeKeywordsBatch(msg.keys)
      case 'set-pause':
        return setPause(msg.pausedUntil)
    }
  }
  enqueue(run).then(
    (data) => sendResponse({ ok: true, data }),
    (err: unknown) => sendResponse({ ok: false, error: String(err instanceof Error ? err.message : err) }),
  )
  return true // 异步响应
})
