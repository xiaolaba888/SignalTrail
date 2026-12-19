/**
 * AI 出海侦察快捷跳转（纯函数，弹窗 / 看板 / SERP 悬浮条共用）。
 * 跳转后目标页会被 SignalTrail 自动记录并串联进同一条发现链。
 */

export interface QuickLink {
  label: string
  url: string
  title: string
}

export function keywordShortcuts(keyword: string): QuickLink[] {
  const q = encodeURIComponent(keyword.trim())
  const redditQ = encodeURIComponent(`site:reddit.com "${keyword.trim()}"`)
  return [
    {
      label: 'Trends',
      url: `https://trends.google.com/trends/explore?q=${q}`,
      title: '在 Google Trends 查看搜索趋势与飙升相关词',
    },
    {
      label: 'Semrush',
      url: `https://sem.3ue.co/analytics/keywordmagic/?q=${q}&db=us`,
      title: '在 sem.3ue 关键词魔法工具扩展长尾词',
    },
    {
      label: 'Similarweb',
      url: `https://sim.3ue.co/#/digitalsuite/acquisition/findkeywords/keyword-generator-tool/999/28d?searchEngine=google&keyword=${q}&webSource=Total&isWWW=*&tab=phraseMatch`,
      title: '在 sim.3ue 关键词生成器查看流量与领先网站',
    },
    {
      label: 'Reddit 痛点',
      url: `https://www.google.com/search?q=${redditQ}`,
      title: '在 Google 搜索 Reddit 上关于该词的用户讨论与吐槽',
    },
  ]
}

export function siteShortcuts(domain: string): QuickLink[] {
  const d = encodeURIComponent(domain.trim())
  const redditQ = encodeURIComponent(`site:reddit.com "${domain.trim()}"`)
  const siteQ = encodeURIComponent(`site:${domain.trim()}`)
  return [
    {
      label: 'Similarweb',
      url: `https://sim.3ue.co/#/digitalsuite/websiteanalysis/overview/website-performance/-/999/28d?webSource=Total&key=${d}`,
      title: '在 sim.3ue 查看流量趋势与来源渠道',
    },
    {
      label: 'Semrush 概览',
      url: `https://sem.3ue.co/analytics/overview/?searchType=domain&q=${d}`,
      title: '在 sem.3ue 查看域名概览与权重',
    },
    {
      label: '自然词',
      url: `https://sem.3ue.co/analytics/organic/positions/?searchType=domain&q=${d}&db=us`,
      title: '在 sem.3ue 查看该域名的全部自然排名关键词',
    },
    {
      label: '收录',
      url: `https://www.google.com/search?q=${siteQ}`,
      title: '在 Google 查看该站点的收录页面结构',
    },
    {
      label: 'Reddit 评价',
      url: `https://www.google.com/search?q=${redditQ}`,
      title: '在 Reddit 查看真实用户对该竞品的吐槽与替代需求',
    },
  ]
}
