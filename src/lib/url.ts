import { getDomain, parse } from 'tldts'
import { normalizeQuery } from './query'

/** 会被去掉的跟踪参数 */
const TRACKING_PARAMS = /^(utm_[a-z]+|gclid|gbraid|wbraid|fbclid|msclkid|yclid|mc_cid|mc_eid|_ga|_gl|ref_src|igshid)$/i

export function isTrackable(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://')
}

/**
 * 去掉跟踪参数和普通锚点（#section），用于去重。
 * `#/路径` 或 `#!/路径` 是单页应用的路由（如 Similarweb），要保留，否则所有页面都变成同一个网址。
 */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw)
    if (!/^#!?\//.test(u.hash)) u.hash = ''
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key)
    }
    return u.toString()
  } catch {
    return raw
  }
}

export function getHostname(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * 网站档案键：可注册域名。app.higgsfield.ai → higgsfield.ai；
 * 开启 private 后缀，避免 foo.vercel.app 和 bar.vercel.app 被合并成一个站。
 */
export function getSiteDomain(raw: string): string {
  const host = getHostname(raw)
  return getDomain(raw, { allowPrivateDomains: true }) ?? host.replace(/^www\./, '')
}

export function isHomepage(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.pathname === '/' || u.pathname === ''
  } catch {
    return false
  }
}

/** www.google.* 或 google.*（搜索主站） */
export function isGoogleHost(raw: string): boolean {
  const p = parse(raw)
  return p.domainWithoutSuffix === 'google' && (p.subdomain === '' || p.subdomain === 'www')
}

export { normalizeQuery }

/** 任意 Google 子域（docs.google.com 等），不作为「最近研究的网站」 */
export function isGoogleDomain(raw: string): boolean {
  return parse(raw).domainWithoutSuffix === 'google'
}

/** 识别 Google 搜索结果页，返回关键词；不是 SERP 时返回 null */
/** 研究工具镜像站代理的 Google 搜索（如 sim.3ue.co/search?q=…，关键词表里的 Google 图标） */
export const GOOGLE_PROXY_HOSTS = ['sim.3ue.co']

export function parseGoogleSearch(raw: string): { key: string; display: string } | null {
  if (!isGoogleHost(raw) && !GOOGLE_PROXY_HOSTS.includes(getHostname(raw))) return null
  try {
    const u = new URL(raw)
    if (u.pathname !== '/search') return null
    const q = u.searchParams.get('q')
    if (!q || !q.trim()) return null
    return { key: normalizeQuery(q), display: q.trim().replace(/\s+/g, ' ') }
  } catch {
    return null
  }
}

/** Google 的跳转中间页（/url?q=...），不记录，也不改变标签状态 */
export function isGoogleRedirect(raw: string): boolean {
  if (!isGoogleHost(raw)) return false
  try {
    return new URL(raw).pathname === '/url'
  } catch {
    return false
  }
}

/** hostname 等于排除项或是其子域 */
export function isExcluded(hostname: string, exclude: string[]): boolean {
  const h = hostname.toLowerCase()
  return exclude.some((d) => {
    const e = d.trim().toLowerCase()
    return e !== '' && (h === e || h.endsWith('.' + e))
  })
}
