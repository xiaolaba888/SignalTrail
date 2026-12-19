import type { Favorite, Keyword, OpportunityStatus, Visit, Website } from './types'

const STATUS_CN: Record<OpportunityStatus, string> = {
  inbox: '待验证',
  candidate: '高潜候选',
  ready: '准备立项',
  dropped: '已放弃',
}

function escMd(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}

function escCsv(s: string): string {
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/** 把机会池导出为结构化 Markdown 表格，方便直接粘贴给 AI 或飞书/Notion */
export function opportunitiesToMarkdown(
  favorites: Favorite[],
  websiteMap: Map<string, Website>,
  keywordMap: Map<string, Keyword>,
): string {
  const lines = [
    '# SignalTrail 机会池导出',
    '',
    '| 类型 | 目标 | 状态 | 备注 | 标签 | 来源/数据 | 链接 |',
    '|---|---|---|---|---|---|---|',
  ]
  for (const f of favorites) {
    const kind = f.kind === 'site' ? '网站' : '关键词'
    const st = STATUS_CN[f.status ?? 'inbox']
    const tags = (f.tags ?? []).join(', ')
    const extra: string[] = []
    if (f.kind === 'site') {
      const w = websiteMap.get(f.key)
      if (w) extra.push(`访问 ${w.visitCount} / 分析 ${w.analyzedCount ?? 0}`)
      if (f.context.viaQuery) extra.push(`来自词: ${f.context.viaQuery}`)
    } else {
      const k = keywordMap.get(f.key)
      if (k) extra.push(`Google ${k.searchCount} / 工具 ${k.toolCount ?? 0}`)
      if (k?.parentKey) extra.push(`衍生自: ${k.parentKey}`)
      if (f.context.fromDomain) extra.push(`来源站: ${f.context.fromDomain}`)
    }
    lines.push(
      `| ${kind} | ${escMd(f.kind === 'site' ? f.key : f.title)} | ${st} | ${escMd(f.note ?? '')} | ${escMd(tags)} | ${escMd(extra.join('；'))} | ${escMd(f.url)} |`,
    )
  }
  return lines.join('\n')
}

/** 把机会池导出为带 UTF-8 BOM 的 CSV（Excel / 飞书多维表格可直接导入） */
export function opportunitiesToCsv(favorites: Favorite[]): string {
  const header = ['类型', '目标', '标题', '状态', '备注', '标签', '来源关键词', '来源网站', '链接', '更新时间']
  const rows = favorites.map((f) => [
    f.kind === 'site' ? '网站' : '关键词',
    f.key,
    f.title,
    STATUS_CN[f.status ?? 'inbox'],
    f.note ?? '',
    (f.tags ?? []).join(','),
    f.context.viaQuery ?? '',
    f.context.fromDomain ?? '',
    f.url,
    new Date(f.ts).toISOString(),
  ])
  return '\uFEFF' + [header, ...rows].map((r) => r.map(escCsv).join(',')).join('\n')
}

/** 把单个种子词及其衍生词、关联网站导出为 Markdown 专题调研报告，可直接喂给 AI */
export function keywordTreeToMarkdown(
  rootKey: string,
  allKeywords: Keyword[],
  favorites: Favorite[],
  visits: Visit[],
): string {
  const kwMap = new Map(allKeywords.map((k) => [k.key, k]))
  const favMap = new Map(favorites.map((f) => [f.id, f]))
  const root = kwMap.get(rootKey)
  const children = allKeywords.filter((k) => k.parentKey === rootKey)
  const targetKeys = new Set([rootKey, ...children.map((c) => c.key)])

  const sitesByKey = new Map<string, Set<string>>()
  for (const v of visits) {
    if (!v.viaQuery || v.viaConfidence === 'none' || !targetKeys.has(v.viaQuery)) continue
    const d = v.tool ? v.toolDomain : !v.query ? v.domain : undefined
    if (!d) continue
    let set = sitesByKey.get(v.viaQuery)
    if (!set) {
      set = new Set()
      sitesByKey.set(v.viaQuery, set)
    }
    set.add(d)
  }

  const lines: string[] = [
    `# 关键词调研专题：${root?.display ?? rootKey}`,
    '',
    `- Google 搜索：${root?.searchCount ?? 0} 次 ｜ 工具查询：${root?.toolCount ?? 0} 次`,
  ]
  if (root?.parentKey) lines.push(`- 衍生自：${kwMap.get(root.parentKey)?.display ?? root.parentKey}`)
  if (root?.fromDomain) lines.push(`- 首次发现来源网站：${root.fromDomain}`)
  const rootFav = favMap.get(`keyword:${rootKey}`)
  if (rootFav) {
    lines.push(`- 机会状态：${STATUS_CN[rootFav.status ?? 'inbox']}${rootFav.note ? `（备注：${rootFav.note}）` : ''}`)
  }

  const rootSites = [...(sitesByKey.get(rootKey) ?? [])]
  if (rootSites.length) {
    lines.push('', '## 直接关联的竞品网站')
    for (const d of rootSites) {
      const sf = favMap.get(`site:${d}`)
      const extra = sf ? ` [${STATUS_CN[sf.status ?? 'inbox']}${sf.note ? `：${sf.note}` : ''}]` : ''
      lines.push(`- ${d}${extra}`)
    }
  }

  if (children.length) {
    lines.push('', `## 衍生关键词（${children.length}）`)
    for (const c of children) {
      const cf = favMap.get(`keyword:${c.key}`)
      const cNote = cf ? ` [${STATUS_CN[cf.status ?? 'inbox']}${cf.note ? `：${cf.note}` : ''}]` : ''
      const cSites = [...(sitesByKey.get(c.key) ?? [])]
      lines.push(`- **${c.display}**（Google ${c.searchCount} / 工具 ${c.toolCount ?? 0}）${cNote}`)
      if (cSites.length) lines.push(`  - 关联网站：${cSites.join(', ')}`)
    }
  }

  return lines.join('\n')
}
