import { describe, expect, it } from 'vitest'
import { getSiteDomain, isExcluded, isGoogleRedirect, isHomepage, normalizeUrl, parseGoogleSearch } from './url'

describe('parseGoogleSearch', () => {
  it('识别各地区 Google 结果页并规范化关键词', () => {
    expect(parseGoogleSearch('https://www.google.com/search?q=AI+Talking++Avatar&oq=ai')).toEqual({
      key: 'ai talking avatar',
      display: 'AI Talking Avatar',
    })
    expect(parseGoogleSearch('https://www.google.com.hk/search?q=ai%20video')?.key).toBe('ai video')
    expect(parseGoogleSearch('https://google.co.jp/search?q=test')?.key).toBe('test')
  })
  it('识别 sim.3ue 镜像站代理的 Google 搜索', () => {
    expect(parseGoogleSearch('https://sim.3ue.co/search?q=baixar%20video&__gmitm=x')?.key).toBe('baixar video')
    expect(parseGoogleSearch('https://sim.3ue.co/#/digitalsuite/home')).toBeNull()
  })

  it('非 SERP 返回 null', () => {
    expect(parseGoogleSearch('https://www.google.com/')).toBeNull()
    expect(parseGoogleSearch('https://www.google.com/search?q=')).toBeNull()
    expect(parseGoogleSearch('https://mail.google.com/search?q=x')).toBeNull()
    expect(parseGoogleSearch('https://notgoogle.com/search?q=x')).toBeNull()
    expect(parseGoogleSearch('https://www.bing.com/search?q=x')).toBeNull()
  })
})

describe('url helpers', () => {
  it('合并子域名，但不合并 vercel.app 这类公共后缀', () => {
    expect(getSiteDomain('https://app.higgsfield.ai/create')).toBe('higgsfield.ai')
    expect(getSiteDomain('https://www.runwayml.com/')).toBe('runwayml.com')
    expect(getSiteDomain('https://foo.vercel.app/')).toBe('foo.vercel.app')
  })
  it('去掉普通锚点与跟踪参数，保留 #/ 路由', () => {
    expect(normalizeUrl('https://a.com/p?utm_source=x&id=1&gclid=2#top')).toBe('https://a.com/p?id=1')
    expect(normalizeUrl('https://sim.3ue.co/#/digitalsuite/websiteanalysis?key=a.com')).toBe(
      'https://sim.3ue.co/#/digitalsuite/websiteanalysis?key=a.com',
    )
  })
  it('识别首页与 Google 跳转页', () => {
    expect(isHomepage('https://a.com/')).toBe(true)
    expect(isHomepage('https://a.com/pricing')).toBe(false)
    expect(isGoogleRedirect('https://www.google.com/url?q=https://a.com')).toBe(true)
  })
  it('排除名单匹配子域', () => {
    expect(isExcluded('mail.google.com', ['mail.google.com'])).toBe(true)
    expect(isExcluded('x.bank.com', ['bank.com'])).toBe(true)
    expect(isExcluded('notbank.com', ['bank.com'])).toBe(false)
  })
})
