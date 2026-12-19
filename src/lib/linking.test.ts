import { describe, expect, it } from 'vitest'
import { decideLink, type LinkInput } from './linking'

const NOW = 1_000_000_000
const WIN = 30 * 60_000
const serpTab = { currentVisitId: 1, currentDomain: 'google.com', currentQuery: 'ai talking avatar' }

function input(p: Partial<LinkInput>): LinkInput {
  return { transition: 'link', qualifiers: [], domain: 'c.com', tab: {}, global: {}, now: NOW, inferWindowMs: WIN, ...p }
}

describe('decideLink', () => {
  it('同标签从 SERP 点击 → 确认', () => {
    expect(decideLink(input({ tab: serpTab }))).toEqual({
      sourceVisitId: 1,
      viaQuery: 'ai talking avatar',
      viaConfidence: 'confirmed',
    })
  })

  it('从 SERP 打开新标签 → 确认', () => {
    const r = decideLink(input({ transition: 'link', tab: { openerTabId: 9 }, opener: serpTab }))
    expect(r.viaConfidence).toBe('confirmed')
    expect(r.viaQuery).toBe('ai talking avatar')
  })

  it('确认页面内继续点击同站 → 保持确认；跨站 → 降为推测', () => {
    const onC = { currentVisitId: 2, currentDomain: 'c.com', currentViaQuery: 'ai talking avatar', currentViaConfidence: 'confirmed' as const }
    expect(decideLink(input({ tab: onC, domain: 'c.com' })).viaConfidence).toBe('confirmed')
    expect(decideLink(input({ tab: onC, domain: 'd.com' })).viaConfidence).toBe('inferred')
  })

  it('地址栏输入后发生重定向，不算从 SERP 带来', () => {
    const recent = { lastSearch: { query: 'ai talking avatar', ts: NOW - 60_000 } }
    const r = decideLink(input({ tab: serpTab, transition: 'typed', qualifiers: ['from_address_bar', 'server_redirect'], global: recent }))
    expect(r.viaConfidence).toBe('inferred')
    expect(r.sourceVisitId).toBeUndefined()
  })

  it('后退回到旧页面不算确认', () => {
    const r = decideLink(input({ tab: serpTab, qualifiers: ['forward_back'] }))
    expect(r.viaConfidence).toBe('inferred')
  })

  it('地址栏输入：最近 30 分钟有搜索 → 推测，否则未知', () => {
    const recent = { lastSearch: { query: 'ai avatar', ts: NOW - 5 * 60_000 } }
    expect(decideLink(input({ transition: 'typed', global: recent }))).toEqual({ viaQuery: 'ai avatar', viaConfidence: 'inferred' })
    const old = { lastSearch: { query: 'ai avatar', ts: NOW - 60 * 60_000 } }
    expect(decideLink(input({ transition: 'typed', global: old }))).toEqual({ viaConfidence: 'none' })
  })
})

describe('研究工具关联', () => {
  const analysisTab = {
    currentVisitId: 7,
    currentDomain: '3ue.co',
    currentTool: 'sim3ue',
    currentToolDomain: 'invideo.io',
    currentViaQuery: 'ai video generator',
    currentViaConfidence: 'confirmed' as const,
  }

  it('从工具关键词页点进网站分析（同标签）→ 确认', () => {
    const kwTab = { currentVisitId: 5, currentDomain: '3ue.co', currentTool: 'sim3ue', currentQuery: 'ai video generator' }
    expect(decideLink(input({ tab: kwTab, domain: '3ue.co' }))).toMatchObject({
      viaQuery: 'ai video generator',
      viaConfidence: 'confirmed',
    })
  })

  it('从分析页点开被分析的网站（新标签）→ 确认，标记经由工具', () => {
    expect(decideLink(input({ tab: { openerTabId: 3 }, opener: analysisTab, domain: 'invideo.io' }))).toEqual({
      sourceVisitId: 7,
      viaQuery: 'ai video generator',
      viaConfidence: 'confirmed',
      viaTool: 'sim3ue',
    })
  })

  it('手动打开刚分析过的网站 → 推测，关联到分析时的关键词', () => {
    const global = {
      lastSearch: { query: 'something else', ts: NOW - 60_000 },
      recentAnalyzed: [{ domain: 'invideo.io', ts: NOW - 120_000, visitId: 7, tool: 'sim3ue', viaQuery: 'ai video generator' }],
    }
    expect(decideLink(input({ transition: 'typed', domain: 'invideo.io', global }))).toEqual({
      sourceVisitId: 7,
      viaQuery: 'ai video generator',
      viaConfidence: 'inferred',
      viaTool: 'sim3ue',
    })
  })

  it('分析已超过推测窗口 → 不关联', () => {
    const global = { recentAnalyzed: [{ domain: 'invideo.io', ts: NOW - 2 * WIN, visitId: 7, tool: 'sim3ue' }] }
    expect(decideLink(input({ transition: 'typed', domain: 'invideo.io', global }))).toEqual({ viaConfidence: 'none' })
  })

  it('工具查词后的手动打开带 viaTool，不串入 Google 搜索', () => {
    const global = { lastSearch: { query: 'sora video', ts: NOW - 60_000, tool: 'sim3ue' } }
    expect(decideLink(input({ transition: 'typed', domain: 'foo.ai', global }))).toEqual({
      viaQuery: 'sora video',
      viaConfidence: 'inferred',
      viaTool: 'sim3ue',
    })
  })
})
