import { describe, expect, it } from 'vitest'
import { parseToolUrl, toolKeyToDomain } from './tools'

const KW =
  'https://sim.3ue.co/#/digitalsuite/acquisition/findkeywords/keyword-generator-tool/999/28d?searchEngine=google&keyword=ai%20video%20generator&webSource=Total&isWWW=*&tab=phraseMatch'
const SITE =
  'https://sim.3ue.co/#/digitalsuite/websiteanalysis/overview/website-performance/-/999/28d?webSource=Total&key=invideo.io'

describe('parseToolUrl', () => {
  it('sim.3ue 关键词工具页 → keyword', () => {
    const hit = parseToolUrl(KW)!
    expect(hit.tool.id).toBe('sim3ue')
    expect(hit.action).toBe('keyword')
    expect(hit.keyword).toEqual({ key: 'ai video generator', display: 'ai video generator' })
  })

  it('sim.3ue 网站分析页 → site，key 转成网站档案键', () => {
    const hit = parseToolUrl(SITE)!
    expect(hit.action).toBe('site')
    expect(hit.domain).toBe('invideo.io')
    expect(hit.route).toBe('/digitalsuite/websiteanalysis/overview/website-performance/-/999/28d')
  })

  it('同一网站的其他分析子页（流量渠道、自然搜索页面关键词等）仍识别为同一网站', () => {
    const hit = parseToolUrl('https://sim.3ue.co/#/digitalsuite/websiteanalysis/traffic-channels/-/999/28d?key=www.invideo.io')!
    expect(hit).toMatchObject({ action: 'site', domain: 'invideo.io' })

    const pageAnalysisHit = parseToolUrl(
      'https://sim.3ue.co/#/organicsearch/pageAnalysis/website-keyword-v2/*/999/2026.03-2026.03?key=picsart.com&pageFilter=%5B%7B%22url%22%3A%22picsart.com%22%2C%22searchType%22%3A%22domain%22%7D%5D&webSource=Total&selectedPageTab=Total&comparedDuration=',
    )!
    expect(pageAnalysisHit).toMatchObject({ tool: { id: 'sim3ue' }, action: 'site', domain: 'picsart.com' })

    const landingPagesHit = parseToolUrl(
      'https://sim.3ue.co/#/organicsearch/pageAnalysis/landing-pages-v2/*/999/2026.03-2026.03?key=qooly.com&pageFilter=%5B%7B%22url%22%3A%22qooly.com%22%2C%22searchType%22%3A%22domain%22%7D%5D&webSource=Total&selectedPageTab=Organic',
    )!
    expect(landingPagesHit).toMatchObject({ tool: { id: 'sim3ue' }, action: 'site', domain: 'qooly.com' })

    // appanalysis 的应用包名不应误识别为网站
    expect(
      parseToolUrl('https://sim.3ue.co/#/appanalysis/overview/app-performance/999/28d?key=0_com.picsart.studio')?.action,
    ).toBe('other')
  })

  it('其他页面 → other；非工具域名 → null', () => {
    expect(parseToolUrl('https://sim.3ue.co/#/digitalsuite/home')?.action).toBe('other')
    expect(parseToolUrl('https://invideo.io/')).toBeNull()
    expect(parseToolUrl('https://www.google.com/search?q=x')).toBeNull()
  })

  it('镜像站代理的 Google 搜索不算工具页', () => {
    expect(parseToolUrl('https://sim.3ue.co/search?q=baixar%20video&__gmitm=abc')).toBeNull()
  })

  it('真实关键词分析链接（keywordAnalysis_2）→ keyword', () => {
    const hit = parseToolUrl(
      'https://sim.3ue.co/#/digitalsuite/acquisition/keyword/organic/search/999/2026.05-2026.11/keywordAnalysis_2?keyword=sora%20ai%20video%20generator&mtd=false&webSource=Total',
    )
    expect(hit).toMatchObject({ action: 'keyword', keyword: { key: 'sora ai video generator' } })
  })

  it('pro.similarweb.com 用同一套路由', () => {
    expect(parseToolUrl(SITE.replace('sim.3ue.co', 'pro.similarweb.com'))).toMatchObject({
      action: 'site',
      domain: 'invideo.io',
      tool: { id: 'similarweb' },
    })
  })

  it('sem.3ue 关键词魔法工具 / 关键词概览 / SERP 快照 → keyword', () => {
    expect(
      parseToolUrl('https://sem.3ue.co/analytics/keywordmagic/?q=free+ai+video+generator&db=us&__gmitm=abc'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'keyword',
      keyword: { key: 'free ai video generator', display: 'free ai video generator' },
    })
    expect(
      parseToolUrl('https://sem.3ue.co/analytics/keywordoverview/?q=free%20muse%20ai%20video%20generator&db=us'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'keyword',
      keyword: { key: 'free muse ai video generator' },
    })
    expect(
      parseToolUrl('https://sem.3ue.co/analytics/serp/?phrase=best%20ai%20video%20generator&domain=musicgeneratorai.io&db=us&serpId=123'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'keyword',
      keyword: { key: 'best ai video generator' },
      fromDomain: 'musicgeneratorai.io',
    })
  })

  it('sem.3ue 域名概览 / 自然排名 / 反向链接 / 流量分析 → site', () => {
    expect(
      parseToolUrl('https://sem.3ue.co/analytics/overview/?searchType=domain&q=musicgeneratorai.io&__gmitm=abc'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'site',
      domain: 'musicgeneratorai.io',
    })
    expect(
      parseToolUrl('https://sem.3ue.co/analytics/organic/positions/?db=us&q=https%3A%2F%2Fmusicgeneratorai.io%2Fposts%2Fx&searchType=url'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'site',
      domain: 'musicgeneratorai.io',
    })
    expect(
      parseToolUrl('https://sem.3ue.co/analytics/backlinks/overview/?q=http://buymeacoffee.com&searchType=domain'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'site',
      domain: 'buymeacoffee.com',
    })
    expect(
      parseToolUrl('https://zh.semrush.com/analytics/traffic/overview/openai.com'),
    ).toMatchObject({
      tool: { id: 'semrush' },
      action: 'site',
      domain: 'openai.com',
    })
    // 兼容带语言前缀（/zh/）及付费搜索（/analytics/adwords/）路由
    expect(
      parseToolUrl('https://sem.3ue.co/zh/analytics/keywordoverview?q=jpg+to+pdf&db=us'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'keyword',
      keyword: { key: 'jpg to pdf' },
    })
    expect(
      parseToolUrl('https://sem.3ue.co/zh/analytics/adwords/positions/?q=canva.com&db=us'),
    ).toMatchObject({
      tool: { id: 'sem3ue' },
      action: 'site',
      domain: 'canva.com',
    })
  })

  it('sem.3ue 无参数起始页 → other', () => {
    expect(parseToolUrl('https://sem.3ue.co/analytics/keywordmagic/start?__gmitm=abc')?.action).toBe('other')
    expect(parseToolUrl('https://sem.3ue.co/analytics/overview/?searchType=domain')?.action).toBe('other')
  })

  it('Google Trends / Ahrefs / Reddit / Toolify / Product Hunt / TAAFT', () => {
    expect(parseToolUrl('https://trends.google.com/trends/explore?q=ai%20avatar,heygen')).toMatchObject({
      tool: { id: 'gtrends' },
      action: 'keyword',
      keyword: { key: 'ai avatar' },
      keywords: [
        { key: 'ai avatar', display: 'ai avatar' },
        { key: 'heygen', display: 'heygen' },
      ],
    })
    expect(parseToolUrl('https://trends.google.com/explore?geo=US&q=video%2Cmusic%2C%2Fm%2F01234')).toMatchObject({
      tool: { id: 'gtrends' },
      action: 'keyword',
      keyword: { key: 'video' },
      keywords: [
        { key: 'video', display: 'video' },
        { key: 'music', display: 'music' },
      ],
    })
    expect(parseToolUrl('https://app.ahrefs.com/keywords-explorer/google/us/overview?keyword=ai%20pdf')).toMatchObject({
      tool: { id: 'ahrefs' },
      action: 'keyword',
      keyword: { key: 'ai pdf' },
      keywords: [{ key: 'ai pdf', display: 'ai pdf' }],
    })
    expect(parseToolUrl('https://app.ahrefs.com/keywords-explorer/google/us/overview?keywords=ai%20pdf,pdf%20chat')).toMatchObject({
      tool: { id: 'ahrefs' },
      action: 'keyword',
      keyword: { key: 'ai pdf' },
      keywords: [
        { key: 'ai pdf', display: 'ai pdf' },
        { key: 'pdf chat', display: 'pdf chat' },
      ],
    })
    expect(parseToolUrl('https://app.ahrefs.com/v2-site-explorer/overview?target=https://suno.com/')).toMatchObject({
      tool: { id: 'ahrefs' },
      action: 'site',
      domain: 'suno.com',
    })
    // Reddit 仅搜索页算工具，普通帖子按常规网站
    expect(parseToolUrl('https://www.reddit.com/search/?q=ai+video+alternative')).toMatchObject({
      tool: { id: 'reddit' },
      action: 'keyword',
      keyword: { key: 'ai video alternative' },
    })
    expect(parseToolUrl('https://www.reddit.com/r/SaaS/comments/abc123/my_post/')).toBeNull()
    expect(parseToolUrl('https://www.toolify.ai/category?group=writing-editing')).toMatchObject({
      tool: { id: 'toolify' },
      action: 'other',
    })
    expect(parseToolUrl('https://www.toolify.ai/search/ai-voice')).toMatchObject({
      tool: { id: 'toolify' },
      action: 'keyword',
      keyword: { key: 'ai voice' },
    })
    expect(parseToolUrl('https://www.producthunt.com/search?q=ai+notes')).toMatchObject({
      tool: { id: 'producthunt' },
      action: 'keyword',
      keyword: { key: 'ai notes' },
    })
    expect(parseToolUrl('https://theresanaiforthat.com/s/video+upscaler/')).toMatchObject({
      tool: { id: 'taaft' },
      action: 'keyword',
      keyword: { key: 'video upscaler' },
    })
  })
})

describe('toolKeyToDomain', () => {
  it('处理协议、子域、多个网站对比', () => {
    expect(toolKeyToDomain('https://app.invideo.io/path')).toBe('invideo.io')
    expect(toolKeyToDomain('invideo.io,heygen.com')).toBe('invideo.io')
    expect(toolKeyToDomain('*')).toBeUndefined()
  })
})
