import { describe, expect, it } from 'vitest'
import { keywordTreeToMarkdown, opportunitiesToCsv, opportunitiesToMarkdown } from './export'
import {
  addDays,
  computeProgress,
  computeResearchSiteSet,
  computeSiteDwellMap,
  dailySummary,
  dailyTrends,
  formatDwell,
  isResearchVisit,
  keywordTrails,
  researchDwellMs,
  researchStreak,
  startOfDay,
  toolTrails,
  weeklyTrends,
} from './stats'
import type { Favorite, Keyword, Visit, Website } from './types'

const day = startOfDay(new Date(2026, 10, 4, 12).getTime())
const v = (p: Partial<Visit>): Visit => ({
  url: '', normUrl: '', domain: 'x.com', hostname: 'x.com', title: '', ts: day + 1000, tabId: 1,
  transition: 'link', transitionQualifiers: [], viaConfidence: 'none', ...p,
})

describe('stats', () => {
  const visits = [
    v({ query: 'ai avatar', domain: 'google.com', ts: day + 1 }),
    v({ domain: 'c.com', viaQuery: 'ai avatar', viaConfidence: 'inferred', ts: day + 2 }),
    v({ domain: 'c.com', viaQuery: 'ai avatar', viaConfidence: 'confirmed', ts: day + 3, title: 'C' }),
    v({ domain: 'd.com', viaQuery: 'ai avatar', viaConfidence: 'confirmed', ts: day + 4 }),
    v({ domain: 'e.com', ts: day + 5 }),
  ]

  it('每日汇总不把 SERP 计入网站', () => {
    const s = dailySummary(visits, [{ domain: 'c.com', title: '', firstSeen: day + 2, lastSeen: day + 3, visitCount: 2 }], [], day)
    expect(s).toEqual({ keywords: 1, sites: 3, newSites: 1, pageViews: 4, favorites: 0, toolKeywords: 0, toolSites: 0 })
  })

  it('关键词轨迹按网站去重并取最高置信度', () => {
    const [t] = keywordTrails(visits, new Map())
    expect(t.key).toBe('ai avatar')
    expect(t.sites.map((s) => [s.domain, s.confidence])).toEqual([
      ['c.com', 'confirmed'],
      ['d.com', 'confirmed'],
    ])
  })
})

describe('研究工具统计', () => {
  const visits = [
    v({ tool: 'sim3ue', domain: '3ue.co', toolKeyword: 'ai video generator', ts: day + 10 }),
    v({ tool: 'sim3ue', domain: '3ue.co', toolDomain: 'invideo.io', viaQuery: 'ai video generator', viaConfidence: 'confirmed', ts: day + 20 }),
    v({ tool: 'sim3ue', domain: '3ue.co', toolDomain: 'canva.com', viaQuery: 'ai video generator', viaConfidence: 'confirmed', ts: day + 30 }),
    v({ domain: 'invideo.io', viaQuery: 'ai video generator', viaConfidence: 'inferred', viaTool: 'sim3ue', ts: day + 40 }),
  ]

  it('工具页不计入访问网站，单独计数', () => {
    const s = dailySummary(visits, [], [], day)
    expect(s).toMatchObject({ sites: 1, pageViews: 1, keywords: 0, toolKeywords: 1, toolSites: 2 })
  })

  it('工具关键词 → 分析的网站 → 是否打开过', () => {
    const [t] = toolTrails(visits, new Map())
    expect(t).toMatchObject({ tool: 'sim3ue', key: 'ai video generator' })
    expect(t.sites.map((s) => [s.domain, s.confidence, s.opened])).toEqual([
      ['invideo.io', 'confirmed', true],
      ['canva.com', 'confirmed', false],
    ])
    expect(t.sites[0].openedConfidence).toBe('inferred')
  })

  it('经工具打开的网站不进入 Google 关键词轨迹', () => {
    expect(keywordTrails(visits, new Map())).toEqual([])
  })

  it('经工具关键词直接打开的网站（未先点工具分析页）也会归入工具轨迹', () => {
    const directVisits = [
      v({ tool: 'sem3ue', domain: '3ue.co', toolKeyword: 'lower image size', ts: day + 10 }),
      v({ domain: 'compressjpeg.com', viaQuery: 'lower image size', viaConfidence: 'inferred', viaTool: 'sem3ue', ts: day + 20 }),
    ]
    const [t] = toolTrails(directVisits, new Map())
    expect(t).toMatchObject({ tool: 'sem3ue', key: 'lower image size' })
    expect(t.sites).toHaveLength(1)
    expect(t.sites[0]).toMatchObject({ domain: 'compressjpeg.com', confidence: 'inferred', opened: true })
  })

  it('新发现网站不计入仅工具分析未访问的站，工具查词计入行点击关键词', () => {
    const rowVisits = [
      v({ tool: 'sim3ue', domain: '3ue.co', toolDomain: 'openai.com', viaQuery: 'sora ai video', viaConfidence: 'confirmed', ts: day + 20 }),
      v({ domain: 'runway.ml', viaQuery: 'runway gen3', viaConfidence: 'confirmed', viaTool: 'sim3ue', ts: day + 30 }),
    ]
    const sites: Website[] = [
      { domain: 'openai.com', title: '', firstSeen: day + 20, lastSeen: day + 20, visitCount: 0, analyzedCount: 1 },
      { domain: 'runway.ml', title: 'Runway', firstSeen: day + 30, lastSeen: day + 30, visitCount: 1 },
    ]
    const s = dailySummary(rowVisits, sites, [], day)
    expect(s).toMatchObject({ sites: 1, newSites: 1, toolKeywords: 2, toolSites: 1 })
  })
})

describe('历史趋势与进步统计', () => {
  const today = day
  const d = (offset: number) => addDays(today, offset)

  const allVisits: Visit[] = [
    // 前 3 天周期（offset -5, -4, -3）：共 1 个关键词，1 个网站
    v({ query: 'old kw', domain: 'google.com', ts: d(-4) + 100 }),
    v({ domain: 'old.com', ts: d(-4) + 200 }),
    // 最近 3 天周期（offset -2, -1, 0）：
    // offset -2: 1 个工具词 + 1 个工具分析站
    v({ tool: 'sim3ue', domain: '3ue.co', toolKeyword: 'ai video', ts: d(-2) + 100 }),
    v({ tool: 'sim3ue', domain: '3ue.co', toolDomain: 'invideo.io', viaQuery: 'ai video', viaConfidence: 'confirmed', ts: d(-2) + 200 }),
    // offset -1: 2 个去重词（Google 和工具查同一个词算 1 个 + 1 个行词），2 个去重站
    v({ query: 'ai video', domain: 'google.com', ts: d(-1) + 100 }),
    v({ tool: 'sim3ue', domain: '3ue.co', toolKeyword: 'ai video', ts: d(-1) + 200 }),
    v({ tool: 'sim3ue', domain: '3ue.co', toolDomain: 'kling.ai', viaQuery: 'kling video', viaConfidence: 'confirmed', ts: d(-1) + 300 }),
    v({ domain: 'kling.ai', viaQuery: 'kling video', viaConfidence: 'confirmed', viaTool: 'sim3ue', ts: d(-1) + 400 }),
    v({ domain: 'pika.art', ts: d(-1) + 500 }),
    // offset 0 (今天): 1 个词 + 1 个站
    v({ query: 'ai music', domain: 'google.com', ts: d(0) + 100 }),
    v({ domain: 'suno.com', ts: d(0) + 200 }),
  ]

  const websites: Website[] = [
    { domain: 'old.com', title: '', firstSeen: d(-4) + 200, lastSeen: d(-4) + 200, visitCount: 1 },
    { domain: 'invideo.io', title: '', firstSeen: d(-2) + 200, lastSeen: d(-2) + 200, visitCount: 0, analyzedCount: 1 },
    { domain: 'kling.ai', title: '', firstSeen: d(-1) + 300, lastSeen: d(-1) + 400, visitCount: 1, analyzedCount: 1 },
    { domain: 'pika.art', title: '', firstSeen: d(-1) + 500, lastSeen: d(-1) + 500, visitCount: 1 },
    { domain: 'suno.com', title: '', firstSeen: d(0) + 200, lastSeen: d(0) + 200, visitCount: 1 },
  ]

  it('dailyTrends 按连续日历天输出，关键词与网站各自去重', () => {
    const t = dailyTrends(allVisits, websites, 3, today)
    expect(t).toHaveLength(3)
    expect(t[0]).toMatchObject({ totalKeywords: 1, toolKeywords: 1, totalSites: 1, visitedSites: 0, toolSites: 1, newSites: 0 })
    expect(t[1]).toMatchObject({ googleKeywords: 1, toolKeywords: 2, totalKeywords: 2, visitedSites: 2, toolSites: 1, totalSites: 2, newSites: 2 })
    expect(t[2]).toMatchObject({ googleKeywords: 1, totalKeywords: 1, visitedSites: 1, totalSites: 1, newSites: 1 })
  })

  it('researchStreak 统计连续研究天数（今天未开工时从昨天起算）', () => {
    expect(researchStreak(allVisits, today)).toBe(3)
    // 去掉今天的数据，昨天和前天连续 2 天
    expect(researchStreak(allVisits.filter((x) => x.ts < today), today)).toBe(2)
  })

  it('computeProgress 对比本期与上一周期变化', () => {
    const p = computeProgress(allVisits, websites, 3, today)
    expect(p.activeDays).toBe(3)
    expect(p.streak).toBe(3)
    expect(p.keywords).toEqual({ current: 4, previous: 1, diff: 3, pct: 300 })
    expect(p.sites).toEqual({ current: 4, previous: 1, diff: 3, pct: 300 })
    expect(p.combined).toEqual({ current: 8, previous: 2, diff: 6, pct: 300 })
  })

  it('停留时长汇总、调研网站过滤与按周聚合', () => {
    const dwellVisits: Visit[] = [
      v({ domain: 'a.com', dwellMs: 120_000, viaQuery: 'ai', viaConfidence: 'confirmed', ts: d(0) }),
      // 超过 30 分钟封顶为 30 分钟
      v({ domain: 'a.com', dwellMs: 5 * 60 * 60_000, ts: d(0) + 1 }),
      v({ domain: 'noise.com', dwellMs: 30_000, ts: d(0) + 2 }),
    ]
    const dwell = computeSiteDwellMap(dwellVisits)
    expect(dwell.get('a.com')).toBe(32 * 60_000)
    expect(formatDwell(dwell.get('a.com')!)).toBe('32分')
    expect(formatDwell(90 * 60_000)).toBe('1时30分')

    const research = computeResearchSiteSet(dwellVisits, [], [])
    expect(research.has('a.com')).toBe(true)
    expect(research.has('noise.com')).toBe(false)

    // 调研时长只统计搜索页 + 调研工具页 + 调研相关网站，过滤日常噪音网站
    const mixedVisits: Visit[] = [
      ...dwellVisits,
      v({ domain: 'google.com', query: 'ai', dwellMs: 60_000, ts: d(0) + 3 }),
      v({ domain: 'sim.3ue.co', tool: 'sim3ue', toolDomain: 'a.com', dwellMs: 120_000, ts: d(0) + 4 }),
    ]
    expect(isResearchVisit(mixedVisits[2]!, research)).toBe(false)
    expect(researchDwellMs(mixedVisits)).toBe(35 * 60_000)

    const weeks = weeklyTrends(dailyTrends(allVisits, websites, 14, today))
    expect(weeks.length).toBeGreaterThanOrEqual(2)
    expect(weeks.reduce((s, w) => s + w.totalKeywords, 0)).toBe(
      dailyTrends(allVisits, websites, 14, today).reduce((s, x) => s + x.totalKeywords, 0),
    )
  })

  it('Markdown 与 CSV 导出格式正确', () => {
    const favs: Favorite[] = [
      { id: 'site:suno.com', kind: 'site', key: 'suno.com', title: 'Suno', url: 'https://suno.com/', ts: d(0), context: { viaQuery: 'ai music' }, status: 'candidate', note: '增长很快', tags: ['音乐', '订阅'] },
    ]
    const kws: Keyword[] = [
      { key: 'ai video', display: 'ai video', firstSeen: d(-2), lastSeen: d(0), searchCount: 1, toolCount: 2 },
      { key: 'kling video', display: 'kling video', firstSeen: d(-1), lastSeen: d(-1), searchCount: 0, toolCount: 1, parentKey: 'ai video' },
    ]
    const md = opportunitiesToMarkdown(favs, new Map(), new Map())
    expect(md).toContain('suno.com')
    expect(md).toContain('高潜候选')
    expect(md).toContain('增长很快')

    const csv = opportunitiesToCsv(favs)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('suno.com')

    const treeMd = keywordTreeToMarkdown('ai video', kws, favs, allVisits)
    expect(treeMd).toContain('# 关键词调研专题：ai video')
    expect(treeMd).toContain('kling video')
    expect(treeMd).toContain('kling.ai')
  })
})
