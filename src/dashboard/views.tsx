import { useEffect, useMemo, useState } from 'react'
import { patchFavorite, putFavorite, visitsByDomain, visitsViaQuery } from '../lib/db'
import { keywordTreeToMarkdown, opportunitiesToCsv, opportunitiesToMarkdown } from '../lib/export'
import { send } from '../lib/messaging'
import { keywordShortcuts, siteShortcuts, type QuickLink } from '../lib/shortcuts'
import {
  computeResearchSiteSet,
  computeSiteDwellMap,
  dailySummary,
  formatDay,
  formatDwell,
  formatShortDay,
  keywordTrails,
  nextDay,
  NOISE_PRESETS,
  startOfDay,
  toolTrails,
  researchDwellMs,
} from '../lib/stats'
import { getTool } from '../lib/tools'
import type { Favorite, Keyword, LinkConfidence, OpportunityStatus, Visit, Website } from '../lib/types'
import { CONFIDENCE_LABEL, fmtDate, fmtTime, type AllData } from './data'

const STATUS_META: Record<OpportunityStatus, { label: string; cls: string }> = {
  inbox: { label: '待验证', cls: 'neutral' },
  candidate: { label: '★ 高潜候选', cls: 'inferred' },
  ready: { label: '🚀 准备立项', cls: 'confirmed' },
  dropped: { label: '✗ 已放弃', cls: 'dropped' },
}

const ALL_STATUSES: OpportunityStatus[] = ['inbox', 'candidate', 'ready', 'dropped']

function QuickLinks({ links }: { links: QuickLink[] }) {
  return (
    <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
      {links.map((l) => (
        <a key={l.label} className="chip" href={l.url} target="_blank" rel="noreferrer" title={l.title}>
          ↗ {l.label}
        </a>
      ))}
    </div>
  )
}

async function excludeSiteDomain(domain: string, reload: () => void, clearSelection?: () => void) {
  if (!confirm(`将 ${domain} 加入排除域名，并清理该域名的历史访问记录？\n（以后可在「设置」里取消排除）`)) return
  await send({ type: 'exclude-domain', domain, purge: true })
  clearSelection?.()
  reload()
}

/** 网站/关键词详情页内联的机会状态 + 备注 + 标签编辑区（写备注或改状态会自动收入机会池并同步） */
function InlineOpportunityPanel({
  fav,
  ensureFavorite,
  reload,
}: {
  fav?: Favorite
  ensureFavorite: (patch: { status?: OpportunityStatus; note?: string; tags?: string[] }) => Promise<void>
  reload: () => void
}) {
  const [note, setNote] = useState(fav?.note ?? '')
  const [tagsText, setTagsText] = useState((fav?.tags ?? []).join(', '))
  const [savedTip, setSavedTip] = useState(false)

  useEffect(() => {
    setNote(fav?.note ?? '')
    setTagsText((fav?.tags ?? []).join(', '))
  }, [fav?.id, fav?.note, fav?.tags])

  const flashSaved = () => {
    setSavedTip(true)
    window.setTimeout(() => setSavedTip(false), 1500)
  }

  const savePatch = async (patch: { status?: OpportunityStatus; note?: string; tags?: string[] }) => {
    if (fav) {
      await patchFavorite(fav.id, patch)
    } else {
      await ensureFavorite(patch)
    }
    reload()
    flashSaved()
  }

  const saveNote = async () => {
    const trimmed = note.trim()
    if (trimmed === (fav?.note ?? '')) return
    await savePatch({ note: trimmed })
  }

  const saveTags = async () => {
    const parsed = [...new Set(tagsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean))]
    if (parsed.join(',') === (fav?.tags ?? []).join(',')) return
    await savePatch({ tags: parsed })
  }

  const status: OpportunityStatus = fav?.status ?? 'inbox'

  return (
    <div className="section">
      <div className="row" style={{ marginBottom: 6 }}>
        <span className="small muted">机会状态与备注</span>
        {fav && <span className={`badge ${STATUS_META[status].cls}`}>{STATUS_META[status].label}</span>}
        {savedTip && <span className="small" style={{ color: 'var(--confirmed)' }}>已保存</span>}
      </div>
      <div className="row opp-fields" style={{ marginTop: 0 }}>
        <select
          className="small"
          value={fav ? status : ''}
          onChange={(e) => {
            const val = e.target.value as OpportunityStatus | ''
            if (val) void savePatch({ status: val })
          }}
        >
          {!fav && <option value="">未加入机会池…</option>}
          {ALL_STATUSES.map((st) => (
            <option key={st} value={st}>{STATUS_META[st].label}</option>
          ))}
        </select>
        <input
          className="grow small"
          placeholder="写一句备注（如痛点、变现模式、KD、放弃原因…回车自动保存）"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => void saveNote()}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
        <input
          className="small"
          style={{ width: 190 }}
          placeholder="标签（逗号分隔，如 AI视频,低KD）"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          onBlur={() => void saveTags()}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
      </div>
    </div>
  )
}

// ---------- 小组件 ----------

export function Badge({ c }: { c: LinkConfidence }) {
  if (c === 'none') return null
  return <span className={`badge ${c}`}>{CONFIDENCE_LABEL[c]}</span>
}

/** 关键词的种子词（在哪个关键词的工具列表里被发现）。parentKey 由数据层添加，这里兼容尚未带该字段的类型 */
const parentKeyOf = (k?: Keyword) => k?.parentKey

/** 工具 id → 显示名 */
export const toolName = (id: string) => getTool(id)?.name ?? id

export function ToolTag({ id }: { id: string }) {
  return <span className="badge tool">{toolName(id)}</span>
}

function Star({ id, on, onChange, make }: { id: string; on: boolean; onChange: () => void; make: () => Promise<unknown> }) {
  return (
    <button
      className={on ? 'fav-on' : ''}
      title={on ? '取消收藏' : '收藏'}
      onClick={async (e) => {
        e.stopPropagation()
        if (on) await send({ type: 'unfavorite', id })
        else await make()
        onChange()
      }}
    >
      {on ? '★' : '☆'}
    </button>
  )
}

/** 看板里收藏网站：没有标签页上下文，直接写库（看板与后台同源，共用 IndexedDB） */
function favoriteWebsite(w: Website) {
  return putFavorite({
    id: `site:${w.domain}`,
    kind: 'site',
    key: w.domain,
    title: w.homepageTitle || w.title || w.domain,
    url: `https://${w.domain}/`,
    ts: Date.now(),
    context: {},
  } satisfies Favorite)
}

const Legend = () => (
  <div className="legend small muted">
    <span><span className="badge confirmed">确认</span> 浏览器观测到从搜索结果点进</span>
    <span><span className="badge inferred">推测</span> 按时间顺序推断</span>
  </div>
)

// ---------- 概览（今日复盘 · 线索视图） ----------

export type TrailSource = 'all' | 'google' | 'tool'

export function Overview({ all, visits, dayStart, initialSource, goKeyword, goSite }: {
  all: AllData
  visits: Visit[]
  dayStart: number
  initialSource?: TrailSource
  goKeyword: (k: string) => void
  goSite: (d: string) => void
}) {
  const [source, setSource] = useState<TrailSource>(initialSource ?? 'all')
  const [toolFilter, setToolFilter] = useState<string>('all')
  const [hideEmptyTrails, setHideEmptyTrails] = useState(false)
  const [siteTab, setSiteTab] = useState<'all' | 'new' | 'analyzed'>('all')
  const [expandSites, setExpandSites] = useState(false)

  useEffect(() => {
    if (initialSource) setSource(initialSource)
  }, [initialSource])

  const s = dailySummary(visits, all.websites, all.favorites, dayStart)
  const dwellText = formatDwell(researchDwellMs(visits, all.websites, all.favorites))
  const googleTrails = useMemo(() => keywordTrails(visits, all.keywordMap), [visits, all.keywordMap])
  const tTrails = useMemo(() => toolTrails(visits, all.keywordMap), [visits, all.keywordMap])
  const toolIds = useMemo(() => [...new Set(tTrails.map((t) => t.tool))], [tTrails])

  type UnifiedTrail =
    | { kind: 'google'; firstTs: number; data: (typeof googleTrails)[number] }
    | { kind: 'tool'; firstTs: number; data: (typeof tTrails)[number] }

  const visibleTrails = useMemo(() => {
    const items: UnifiedTrail[] = []
    if (source === 'all' || source === 'google') {
      for (const t of googleTrails) items.push({ kind: 'google', firstTs: t.firstTs, data: t })
    }
    if (source === 'all' || source === 'tool') {
      for (const t of tTrails) {
        if (source === 'tool' && toolFilter !== 'all' && t.tool !== toolFilter) continue
        items.push({ kind: 'tool', firstTs: t.firstTs, data: t })
      }
    }
    const filtered = hideEmptyTrails ? items.filter((x) => x.data.sites.length > 0) : items
    return filtered.sort((a, b) => b.firstTs - a.firstTs)
  }, [googleTrails, tTrails, source, toolFilter, hideEmptyTrails])

  const dayEnd = nextDay(dayStart)
  const todaySites = useMemo(() => {
    const websiteMap = new Map(all.websites.map((w) => [w.domain, w]))
    const map = new Map<
      string,
      { domain: string; title: string; visits: number; analyzed: number; lastTs: number; isNew: boolean }
    >()
    for (const v of visits) {
      if (v.tool) {
        if (!v.toolDomain) continue
        const w = websiteMap.get(v.toolDomain)
        const cur = map.get(v.toolDomain)
        if (cur) {
          cur.analyzed++
          if (v.ts > cur.lastTs) cur.lastTs = v.ts
        } else {
          map.set(v.toolDomain, {
            domain: v.toolDomain,
            title: w?.homepageTitle || w?.title || '',
            visits: 0,
            analyzed: 1,
            lastTs: v.ts,
            isNew: false,
          })
        }
      } else if (!v.query) {
        const w = websiteMap.get(v.domain)
        const isNew = !!w && w.firstSeen >= dayStart && w.firstSeen < dayEnd
        const cur = map.get(v.domain)
        if (cur) {
          cur.visits++
          if (isNew) cur.isNew = true
          if (!cur.title && (w?.homepageTitle || w?.title || v.title)) cur.title = w?.homepageTitle || w?.title || v.title
          if (v.ts > cur.lastTs) cur.lastTs = v.ts
        } else {
          map.set(v.domain, {
            domain: v.domain,
            title: w?.homepageTitle || w?.title || v.title || '',
            visits: 1,
            analyzed: 0,
            lastTs: v.ts,
            isNew,
          })
        }
      }
    }
    return [...map.values()].sort((a, b) => b.lastTs - a.lastTs)
  }, [visits, all.websites, dayStart, dayEnd])

  const newSitesCount = useMemo(() => todaySites.filter((x) => x.isNew).length, [todaySites])
  const analyzedSitesCount = useMemo(() => todaySites.filter((x) => x.analyzed > 0).length, [todaySites])
  const filteredTodaySites = useMemo(() => {
    if (siteTab === 'new') return todaySites.filter((x) => x.isNew)
    if (siteTab === 'analyzed') return todaySites.filter((x) => x.analyzed > 0)
    return todaySites
  }, [todaySites, siteTab])
  const shownTodaySites = expandSites ? filteredTodaySites : filteredTodaySites.slice(0, 10)

  const totalCount = googleTrails.length + tTrails.length

  return (
    <>
      <div className="stats stats-overview">
        {[
          [s.keywords, '搜索关键词'],
          [s.sites, '访问网站'],
          [s.newSites, '新发现网站'],
          [s.pageViews, '页面浏览'],
          [s.favorites, '新增机会'],
          [s.toolKeywords, '工具查词'],
          [s.toolSites, '工具分析网站'],
          [dwellText, '研究时长', '仅统计调研相关页面（搜索页、调研工具页、经关键词/工具到达或已分析/已收藏网站），单次上限 30 分钟'],
        ].map(([n, l, tip]) => (
          <div className="card stat" key={l} title={tip as string | undefined}>
            <div className="num">{n}</div>
            <div className="lbl">{l}</div>
          </div>
        ))}
      </div>

      <div className="section">
        <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 10 }}>
          <h2 className="grow" style={{ margin: 0 }}>今日涉及网站</h2>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button className={`small ${siteTab === 'all' ? 'primary' : ''}`} onClick={() => setSiteTab('all')}>
              全部网站（{todaySites.length}）
            </button>
            <button className={`small ${siteTab === 'new' ? 'primary' : ''}`} onClick={() => setSiteTab('new')}>
              新发现（{newSitesCount}）
            </button>
            <button className={`small ${siteTab === 'analyzed' ? 'primary' : ''}`} onClick={() => setSiteTab('analyzed')}>
              工具分析（{analyzedSitesCount}）
            </button>
          </div>
        </div>
        <div className="card">
          {filteredTodaySites.length === 0 ? (
            <div className="empty">这一天没有符合条件的网站记录。</div>
          ) : (
            <>
              <div className="list">
                {shownTodaySites.map((w) => (
                  <div className="item row" key={w.domain} style={{ cursor: 'pointer' }} onClick={() => goSite(w.domain)}>
                    <span className="grow ellipsis">
                      <b>{w.domain}</b>
                      {w.isNew && <> <span className="badge confirmed">新发现</span></>}
                      {w.analyzed > 0 && <> <span className="badge tool">分析 {w.analyzed} 次</span></>}
                      {w.visits > 0 ? (
                        <span className="muted small"> · 访问 {w.visits} 次</span>
                      ) : (
                        <span className="muted small"> · 未打开</span>
                      )}
                      {w.title && <span className="muted"> {w.title}</span>}
                    </span>
                    <span className="muted small">{fmtTime(w.lastTs)}</span>
                  </div>
                ))}
              </div>
              {filteredTodaySites.length > 10 && (
                <div style={{ marginTop: 10, textAlign: 'center' }}>
                  <button className="small" onClick={() => setExpandSites((v) => !v)}>
                    {expandSites ? '收起' : `展开全部 ${filteredTodaySites.length} 个网站`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="section">
        <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 10 }}>
          <h2 className="grow" style={{ margin: 0 }}>调研线索（关键词 → 网站）</h2>
          <label className="small muted row" style={{ cursor: 'pointer', gap: 4 }}>
            <input type="checkbox" checked={hideEmptyTrails} onChange={(e) => setHideEmptyTrails(e.target.checked)} />
            仅看带网站的
          </label>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {(
              [
                ['all', `全部（${totalCount}）`],
                ['google', `Google 搜索（${googleTrails.length}）`],
                ['tool', `研究工具（${tTrails.length}）`],
              ] as [TrailSource, string][]
            ).map(([val, label]) => (
              <button
                key={val}
                className={`small ${source === val ? 'primary' : ''}`}
                onClick={() => {
                  setSource(val)
                  if (val !== 'tool') setToolFilter('all')
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {source === 'tool' && toolIds.length > 1 && (
          <div className="row" style={{ marginBottom: 10, gap: 6, flexWrap: 'wrap' }}>
            <button className={`small ${toolFilter === 'all' ? 'primary' : ''}`} onClick={() => setToolFilter('all')}>
              全部工具
            </button>
            {toolIds.map((id) => (
              <button key={id} className={`small ${toolFilter === id ? 'primary' : ''}`} onClick={() => setToolFilter(id)}>
                {toolName(id)}
              </button>
            ))}
          </div>
        )}
        <div className="row" style={{ marginBottom: 10 }}>
          <Legend />
          {tTrails.length > 0 && source !== 'google' && (
            <span className="small muted" style={{ marginLeft: 4 }}>
              <span className="mark-opened">已打开</span> 工具分析后当天打开过
            </span>
          )}
        </div>
        {visibleTrails.length === 0 && (
          <div className="card empty">
            {source === 'google'
              ? '这一天还没有 Google 搜索记录。'
              : source === 'tool'
                ? '这一天没有在研究工具（sim.3ue / Similarweb / sem.3ue / Semrush）里查词或分析网站。'
                : '这一天还没有 Google 搜索或研究工具调研记录。'}
          </div>
        )}
        {visibleTrails.map((item) => {
          if (item.kind === 'google') {
            const t = item.data
            const kwObj = all.keywordMap.get(t.key)
            const parent = parentKeyOf(kwObj)
            const from = kwObj?.fromDomain
            return (
              <div className="card trail" key={`g:${t.key}`}>
                <div className="row">
                  <a className="kw grow" href="#" onClick={(e) => { e.preventDefault(); goKeyword(t.key) }}>
                    🔍 {t.display}
                  </a>
                  <span className="muted small">{fmtTime(t.firstTs)} · {t.sites.length} 个网站</span>
                </div>
                {(parent || from) && (
                  <div className="small muted" style={{ marginTop: 4 }}>
                    {parent && (
                      <>
                        衍生自 <a href="#" onClick={(e) => { e.preventDefault(); goKeyword(parent) }}>{all.keywordMap.get(parent)?.display ?? parent}</a>（在工具的关键词列表里发现）
                      </>
                    )}
                    {parent && from && ' · '}
                    {from && (
                      <>
                        首次搜索前在研究：<a href="#" onClick={(e) => { e.preventDefault(); goSite(from) }}>{from}</a>
                      </>
                    )}
                  </div>
                )}
                {t.sites.length > 0 && (
                  <div className="sites">
                    {t.sites.map((site) => (
                      <span className="chip" key={site.domain} title={site.title} onClick={() => goSite(site.domain)}>
                        {site.domain} <Badge c={site.confidence} />
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )
          }

          const t = item.data
          const parent = t.key ? parentKeyOf(all.keywordMap.get(t.key)) : undefined
          return (
            <div className="card trail" key={`t:${t.tool}|${t.key ?? ''}`}>
              <div className="row">
                <ToolTag id={t.tool} />
                {t.key ? (
                  <a className="kw grow ellipsis" href="#" onClick={(e) => { e.preventDefault(); goKeyword(t.key!) }}>
                    🔎 {t.display}
                  </a>
                ) : (
                  <span className="kw grow muted">直接分析</span>
                )}
                <span className="muted small">{fmtTime(t.firstTs)} · 分析 {t.sites.length} 个网站</span>
              </div>
              {parent && (
                <div className="small muted" style={{ marginTop: 4 }}>
                  来自 <a href="#" onClick={(e) => { e.preventDefault(); goKeyword(parent) }}>{all.keywordMap.get(parent)?.display ?? parent}</a> 的关键词列表
                </div>
              )}
              {t.sites.length > 0 && (
                <div className="sites">
                  {t.sites.map((site) => (
                    <span
                      className={`chip${site.opened ? ' opened' : ''}`}
                      key={site.domain}
                      onClick={() => goSite(site.domain)}
                      title={site.opened
                        ? `分析后打开过${site.openedConfidence && site.openedConfidence !== 'none' ? `（打开关联：${CONFIDENCE_LABEL[site.openedConfidence]}）` : ''}`
                        : '分析后当天没有打开'}
                    >
                      {site.domain} <Badge c={site.confidence} />
                      <span className={site.opened ? 'mark-opened' : 'mark-unopened'}>{site.opened ? '已打开' : '未打开'}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

// ---------- 时间线 ----------

type TimelineKind = 'all' | 'search' | 'tool' | 'site'

export function Timeline({ visits, goKeyword, goSite }: {
  visits: Visit[]
  goKeyword: (k: string) => void
  goSite: (d: string) => void
}) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<TimelineKind>('all')

  const sorted = useMemo(() => [...visits].sort((a, b) => b.ts - a.ts), [visits])
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return sorted.filter((v) => {
      if (kind === 'tool' && !v.tool) return false
      if (kind === 'search' && (!v.query || v.tool)) return false
      if (kind === 'site' && (v.tool || v.query)) return false
      if (!needle) return true
      const hay = [
        v.domain,
        v.title,
        v.url,
        v.query,
        v.toolKeyword,
        v.toolDomain,
        v.viaQuery,
        v.tool ? toolName(v.tool) : '',
        v.viaTool ? toolName(v.viaTool) : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(needle)
    })
  }, [sorted, q, kind])

  return (
    <>
      <div className="toolbar">
        <input
          placeholder="搜索域名、标题、关键词或工具"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ minWidth: 260 }}
        />
        {q && <button className="small" onClick={() => setQ('')}>清空</button>}
        {(
          [
            ['all', '全部'],
            ['search', 'Google 搜索'],
            ['tool', '研究工具'],
            ['site', '访问网站'],
          ] as [TimelineKind, string][]
        ).map(([val, label]) => (
          <button key={val} className={kind === val ? 'primary' : ''} onClick={() => setKind(val)}>
            {label}
          </button>
        ))}
        <span className="muted small">
          {filtered.length === sorted.length ? `共 ${sorted.length} 条` : `匹配 ${filtered.length} / ${sorted.length} 条`}
        </span>
      </div>
      <div className="card">
        {filtered.length === 0 ? (
          <div className="empty">{sorted.length === 0 ? '这一天没有记录。' : '没有匹配当前筛选条件的记录。'}</div>
        ) : (
          <div className="list timeline">
            {filtered.map((v) => (
              <div className="item row" key={v.id}>
                <span className="time">{fmtTime(v.ts)}</span>
                {v.tool ? (
                  <span className="grow ellipsis tool-row">
                    <ToolTag id={v.tool} />{' '}
                    {v.toolDomain ? (
                      <>分析网站：<a href="#" onClick={(e) => { e.preventDefault(); goSite(v.toolDomain!) }}>{v.toolDomain}</a></>
                    ) : v.toolKeyword ? (
                      <>查关键词：<a href="#" onClick={(e) => { e.preventDefault(); goKeyword(v.toolKeyword!) }}>{v.toolKeyword}</a></>
                    ) : (
                      <span className="muted">{v.title || '工具页面'}</span>
                    )}
                  </span>
                ) : v.query ? (
                  <a className="search grow" href="#" onClick={(e) => { e.preventDefault(); goKeyword(v.query!) }}>
                    🔍 Google 搜索：{v.query}
                  </a>
                ) : (
                  <span className="grow ellipsis">
                    <a href="#" onClick={(e) => { e.preventDefault(); goSite(v.domain) }}>{v.domain}</a>{' '}
                    <span className="muted">{v.title}</span>
                  </span>
                )}
                {v.viaQuery && !v.query ? (
                  <span className="small muted ellipsis" style={{ maxWidth: 300 }}>
                    ← {v.viaQuery}
                    {!v.tool && v.viaTool && <>（经 {toolName(v.viaTool)}）</>} <Badge c={v.viaConfidence} />
                  </span>
                ) : !v.tool && !v.query && v.viaTool ? (
                  <span className="small muted ellipsis" style={{ maxWidth: 220 }}>
                    ← 经 <ToolTag id={v.viaTool} /> 发现
                  </span>
                ) : null}
                {(v.dwellMs ?? 0) >= 5000 && (
                  <span className="small muted" title="页面停留时长">{formatDwell(v.dwellMs!)}</span>
                )}
                {v.url && (
                  <a className="small muted" href={v.url} target="_blank" rel="noreferrer" title={`打开原始链接：${v.url}`}>
                    ↗
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

// ---------- 网站 ----------

type SiteFilter = 'all' | 'research' | 'analyzed' | 'unopened' | 'noted'
type SiteSort = 'lastSeen' | 'visitCount' | 'analyzedCount' | 'dwell' | 'firstSeen'

export function Websites({ all, allVisits, selected, select, reload, goKeyword }: {
  all: AllData
  allVisits: Visit[]
  selected?: string
  select: (d?: string) => void
  reload: () => void
  goKeyword: (k: string) => void
}) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<SiteFilter>('all')
  const [sort, setSort] = useState<SiteSort>('lastSeen')
  const [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [showNoise, setShowNoise] = useState(false)
  const [toast, setToast] = useState('')

  const favMap = useMemo(() => new Map(all.favorites.filter((f) => f.kind === 'site').map((f) => [f.key, f])), [all.favorites])
  const dwellMap = useMemo(() => computeSiteDwellMap(allVisits), [allVisits])
  const researchSet = useMemo(() => computeResearchSiteSet(allVisits, all.websites, all.favorites), [allVisits, all.websites, all.favorites])
  const analyzedCount = useMemo(() => all.websites.filter((w) => (w.analyzedCount ?? 0) > 0).length, [all.websites])
  const unopenedCount = useMemo(() => all.websites.filter((w) => (w.analyzedCount ?? 0) > 0 && w.visitCount === 0).length, [all.websites])

  const flashToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 4000)
  }

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return all.websites
      .filter((w) => {
        if (filter === 'research' && !researchSet.has(w.domain)) return false
        if (filter === 'analyzed' && (w.analyzedCount ?? 0) === 0) return false
        if (filter === 'unopened' && !((w.analyzedCount ?? 0) > 0 && w.visitCount === 0)) return false
        if (filter === 'noted' && !favMap.has(w.domain)) return false
        if (!needle) return true
        const note = favMap.get(w.domain)?.note ?? ''
        return (
          w.domain.includes(needle) ||
          (w.homepageTitle || w.title).toLowerCase().includes(needle) ||
          note.toLowerCase().includes(needle)
        )
      })
      .sort((a, b) => {
        if (sort === 'visitCount') return b.visitCount - a.visitCount || b.lastSeen - a.lastSeen
        if (sort === 'analyzedCount') return (b.analyzedCount ?? 0) - (a.analyzedCount ?? 0) || b.lastSeen - a.lastSeen
        if (sort === 'dwell') return (dwellMap.get(b.domain) ?? 0) - (dwellMap.get(a.domain) ?? 0) || b.lastSeen - a.lastSeen
        if (sort === 'firstSeen') return b.firstSeen - a.firstSeen
        return b.lastSeen - a.lastSeen
      })
  }, [all.websites, q, filter, sort, researchSet, favMap, dwellMap])

  const toggleOne = (d: string) => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(d)) next.delete(d)
      else next.add(d)
      return next
    })
  }

  const allVisibleChecked = list.length > 0 && list.every((w) => checked.has(w.domain))
  const toggleAllVisible = () => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (allVisibleChecked) {
        for (const w of list) next.delete(w.domain)
      } else {
        for (const w of list) next.add(w.domain)
      }
      return next
    })
  }

  const excludeSingleFast = async (domain: string) => {
    const r = await send<{ domain: string; removedVisits: number }>({ type: 'exclude-domain', domain, purge: true })
    if (selected === domain) select(undefined)
    setChecked((prev) => {
      const next = new Set(prev)
      next.delete(domain)
      return next
    })
    flashToast(`已排除 ${r.domain}（清理 ${r.removedVisits} 条访问），可在「设置」恢复`)
    reload()
  }

  const excludeChecked = async () => {
    const domains = [...checked]
    if (!domains.length) return
    if (!confirm(`批量将选中的 ${domains.length} 个域名加入排除名单并清理历史访问记录？`)) return
    const r = await send<{ domains: string[]; removedVisits: number }>({ type: 'exclude-domains-batch', domains, purge: true })
    setChecked(new Set())
    if (selected && domains.includes(selected)) select(undefined)
    flashToast(`已批量排除 ${r.domains.length} 个域名（清理 ${r.removedVisits} 条访问）`)
    reload()
  }

  const applyNoisePreset = async (presetId: string) => {
    const p = NOISE_PRESETS.find((x) => x.id === presetId)
    if (!p) return
    if (!confirm(`将「${p.label}」的 ${p.domains.length} 个常见域名加入排除名单并清理已有记录？\n${p.domains.join(', ')}`)) return
    const r = await send<{ domains: string[]; removedVisits: number }>({
      type: 'exclude-domains-batch',
      domains: p.domains,
      purge: true,
    })
    flashToast(`已屏蔽「${p.label}」（${r.domains.length} 个域名，清理 ${r.removedVisits} 条访问）`)
    reload()
  }

  const onSearchChange = (val: string) => {
    setQ(val)
    setChecked(new Set())
    if (selected) select(undefined)
  }

  const onFilterChange = (val: SiteFilter) => {
    setFilter(val)
    setChecked(new Set())
    if (selected) select(undefined)
  }

  return (
    <>
      <div className="toolbar">
        <input placeholder="搜索域名、标题或备注" value={q} onChange={(e) => onSearchChange(e.target.value)} style={{ minWidth: 230 }} />
        {q && <button className="small" onClick={() => onSearchChange('')}>清空</button>}
        <select value={sort} onChange={(e) => setSort(e.target.value as SiteSort)} title="排序方式">
          <option value="lastSeen">按最近访问</option>
          <option value="visitCount">按访问次数最多</option>
          <option value="analyzedCount">按工具分析最多</option>
          <option value="dwell">按研究时长最久</option>
          <option value="firstSeen">按首次发现最新</option>
        </select>
        <button onClick={() => setShowNoise((v) => !v)} title="一键批量屏蔽常见日常噪音网站">
          🧹 一键清噪音
        </button>
        {checked.size > 0 && (
          <button className="danger" onClick={() => void excludeChecked()}>
            批量排除所选（{checked.size}）
          </button>
        )}
        <span className="muted small">共 {list.length} / {all.websites.length} 个网站</span>
      </div>

      <div className="toolbar">
        {(
          [
            ['all', '全部'],
            ['research', `仅看调研相关（${researchSet.size}）`],
            ['analyzed', `工具分析过（${analyzedCount}）`],
            ['unopened', `已分析未打开（${unopenedCount}）`],
            ['noted', '机会池 / 有备注'],
          ] as [SiteFilter, string][]
        ).map(([val, label]) => (
          <button key={val} className={filter === val ? 'primary' : ''} onClick={() => onFilterChange(val)}>
            {label}
          </button>
        ))}
      </div>

      {showNoise && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <b className="grow">一键屏蔽常见日常噪音域名</b>
            <button className="small" onClick={() => setShowNoise(false)}>收起</button>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {NOISE_PRESETS.map((p) => (
              <button key={p.id} className="small" title={p.domains.join(', ')} onClick={() => void applyNoisePreset(p.id)}>
                + {p.label}（{p.domains.length}）
              </button>
            ))}
          </div>
        </div>
      )}

      {toast && <div className="card toast-bar small" style={{ marginBottom: 12 }}>{toast}</div>}

      {selected && (
        <SiteDetail
          domain={selected}
          all={all}
          dwellMs={dwellMap.get(selected) ?? 0}
          reload={reload}
          onClose={() => select(undefined)}
          onExclude={() => void excludeSiteDomain(selected, reload, () => select(undefined))}
          goKeyword={goKeyword}
        />
      )}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 32 }}>
                <input type="checkbox" checked={allVisibleChecked} onChange={toggleAllVisible} title="全选当前列表" />
              </th>
              <th style={{ width: 44 }}></th>
              <th>网站</th>
              <th className="num">访问</th>
              <th className="num">分析</th>
              <th className="num">研究时长</th>
              <th>首次</th>
              <th>最近</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {list.map((w) => {
              const fav = favMap.get(w.domain)
              const dwell = dwellMap.get(w.domain) ?? 0
              return (
                <tr key={w.domain} className="clickable" onClick={() => select(w.domain)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={checked.has(w.domain)} onChange={() => toggleOne(w.domain)} />
                  </td>
                  <td>
                    <Star id={`site:${w.domain}`} on={all.favIds.has(`site:${w.domain}`)} onChange={reload} make={() => favoriteWebsite(w)} />
                  </td>
                  <td>
                    <b>{w.domain}</b>
                    {fav && (
                      <>
                        {' '}<span className={`badge ${STATUS_META[fav.status ?? 'inbox'].cls}`}>{STATUS_META[fav.status ?? 'inbox'].label}</span>
                        {fav.note && <div className="small" style={{ color: 'var(--accent)', marginTop: 2 }}>备注：{fav.note}</div>}
                      </>
                    )}
                    <div className="muted small ellipsis" style={{ maxWidth: 420 }}>{w.homepageTitle || w.title}</div>
                  </td>
                  <td className="num">{w.visitCount || <span className="muted small">未打开</span>}</td>
                  <td className="num">{w.analyzedCount || <span className="muted">—</span>}</td>
                  <td className="num small muted">{formatDwell(dwell)}</td>
                  <td className="small muted">{fmtDate(w.firstSeen)}</td>
                  <td className="small muted">{fmtDate(w.lastSeen)}</td>
                  <td style={{ width: 64, textAlign: 'right' }}>
                    <button
                      className="small"
                      style={{ padding: '2px 8px' }}
                      title={`一键把 ${w.domain} 加入排除域名并清理历史记录`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void excludeSingleFast(w.domain)
                      }}
                    >
                      排除
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty">没有符合条件的网站。</div>}
      </div>
    </>
  )
}

function SiteDetail({ domain, all, dwellMs, reload, onClose, onExclude, goKeyword }: {
  domain: string
  all: AllData
  dwellMs: number
  reload: () => void
  onClose: () => void
  onExclude: () => void
  goKeyword: (k: string) => void
}) {
  const [visits, setVisits] = useState<Visit[] | null>(null)
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
    void visitsByDomain(domain).then((v) => setVisits(v.filter((x) => !x.query && !x.tool).sort((a, b) => b.ts - a.ts)))
  }, [domain])
  const w = all.websites.find((x) => x.domain === domain)
  const fav = all.favorites.find((f) => f.id === `site:${domain}`)
  const via = new Map<string, LinkConfidence>()
  for (const v of visits ?? []) {
    if (v.viaQuery && v.viaConfidence !== 'none' && via.get(v.viaQuery) !== 'confirmed') via.set(v.viaQuery, v.viaConfidence)
  }
  const discoveredKeywords = all.keywords
    .filter((k) => k.fromDomain === domain)
    .sort((a, b) => b.lastSeen - a.lastSeen)
  return (
    <div className="card detail" style={{ marginBottom: 14 }}>
      <div className="row">
        <h2 className="grow" style={{ margin: 0 }}>
          <a href={`https://${domain}/`} target="_blank" rel="noreferrer">{domain}</a>{' '}
          <span className="muted small">{w?.homepageTitle || w?.title}</span>
        </h2>
        <button className="danger" onClick={onExclude} title="加入排除域名并清理历史记录">排除域名</button>
        <button onClick={onClose}>关闭</button>
      </div>
      <QuickLinks links={siteShortcuts(domain)} />
      <InlineOpportunityPanel
        fav={fav}
        reload={reload}
        ensureFavorite={(patch) =>
          putFavorite({
            id: `site:${domain}`,
            kind: 'site',
            key: domain,
            title: w?.homepageTitle || w?.title || domain,
            url: `https://${domain}/`,
            ts: Date.now(),
            context: {},
            status: patch.status ?? 'inbox',
            note: patch.note,
            tags: patch.tags,
          })
        }
      />
      <div className="small muted" style={{ marginTop: 8 }}>
        累计研究时长：<b>{formatDwell(dwellMs)}</b>
        {!!w?.analyzedCount && (
          <>
            {' · '}在研究工具里分析过 {w.analyzedCount} 次
            {w.firstAnalyzed && <>，首次 {fmtDate(w.firstAnalyzed)}</>}
            {w.analyzedVia && (
              <>，首次来自关键词 <a href="#" onClick={(e) => { e.preventDefault(); goKeyword(w.analyzedVia!) }}>{all.keywordMap.get(w.analyzedVia)?.display ?? w.analyzedVia}</a></>
            )}
            {w.visitCount === 0 && '；还没有实际打开过'}
          </>
        )}
      </div>
      <div className="section">
        <div className="small muted" style={{ marginBottom: 6 }}>通过这些关键词到达</div>
        {via.size === 0 ? <span className="muted small">无关键词关联</span> : (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {[...via].map(([k, c]) => <span className="chip" key={k} onClick={() => goKeyword(k)}>{all.keywordMap.get(k)?.display ?? k} <Badge c={c} /></span>)}
          </div>
        )}
      </div>
      {discoveredKeywords.length > 0 && (
        <div className="section">
          <div className="small muted" style={{ marginBottom: 6 }}>从这个网站发现的关键词（{discoveredKeywords.length}）</div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {discoveredKeywords.map((k) => (
              <span className="chip" key={k.key} onClick={() => goKeyword(k.key)}>
                {k.display}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="section">
        <div className="small muted" style={{ marginBottom: 6 }}>访问记录（{visits?.length ?? '…'}）</div>
        <div className="list">
          {(visits ?? []).slice(0, 30).map((v) => (
            <div className="item row small" key={v.id}>
              <span className="muted" style={{ width: 90 }}>{fmtDate(v.ts)}</span>
              <a className="grow ellipsis" href={v.url} target="_blank" rel="noreferrer">{v.title || v.url}</a>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ---------- 关键词 ----------

type KwSort = 'lastSeen' | 'searchCount' | 'toolCount' | 'children'
type KwFilter = 'all' | 'seeds' | 'tool' | 'noted'

export function Keywords({ all, allVisits, focusDay, selected, select, reload, goSite }: {
  all: AllData
  allVisits: Visit[]
  focusDay?: number
  selected?: string
  select: (k?: string) => void
  reload: () => void
  goSite: (d: string) => void
}) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<KwFilter>('all')
  const [sort, setSort] = useState<KwSort>('lastSeen')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [toast, setToast] = useState('')

  const flashToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200)
  }

  const favMap = useMemo(() => new Map(all.favorites.filter((f) => f.kind === 'keyword').map((f) => [f.key, f])), [all.favorites])
  const childCountMap = useMemo(() => {
    const m = new Map<string, number>()
    for (const k of all.keywords) {
      if (k.parentKey) m.set(k.parentKey, (m.get(k.parentKey) ?? 0) + 1)
    }
    return m
  }, [all.keywords])

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return all.keywords
      .filter((k) => {
        if (filter === 'seeds' && (childCountMap.get(k.key) ?? 0) === 0) return false
        if (filter === 'tool' && (k.toolCount ?? 0) === 0) return false
        if (filter === 'noted' && !favMap.has(k.key)) return false
        if (!needle) return true
        const note = favMap.get(k.key)?.note ?? ''
        const parent = parentKeyOf(k)
        return (
          k.key.includes(needle) ||
          k.display.toLowerCase().includes(needle) ||
          (parent?.toLowerCase().includes(needle) ?? false) ||
          (k.fromDomain?.toLowerCase().includes(needle) ?? false) ||
          note.toLowerCase().includes(needle)
        )
      })
      .sort((a, b) => {
        if (sort === 'searchCount') return b.searchCount - a.searchCount || b.lastSeen - a.lastSeen
        if (sort === 'toolCount') return (b.toolCount ?? 0) - (a.toolCount ?? 0) || b.lastSeen - a.lastSeen
        if (sort === 'children') return (childCountMap.get(b.key) ?? 0) - (childCountMap.get(a.key) ?? 0) || b.lastSeen - a.lastSeen
        return b.lastSeen - a.lastSeen
      })
  }, [all.keywords, q, filter, sort, childCountMap, favMap])

  const onSearchChange = (val: string) => {
    setQ(val)
    setChecked(new Set())
    if (selected) select(undefined)
  }

  const onFilterChange = (val: KwFilter) => {
    setFilter(val)
    setChecked(new Set())
    if (selected) select(undefined)
  }

  const allVisibleChecked = list.length > 0 && list.every((k) => checked.has(k.key))
  const toggleAllVisible = () => {
    setChecked(allVisibleChecked ? new Set() : new Set(list.map((k) => k.key)))
  }
  const toggleOne = (key: string) => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const deleteKeywords = async (keys: string[]) => {
    if (!keys.length) return
    const removed = await send<number>({ type: 'delete-keywords', keys })
    setChecked((prev) => {
      const next = new Set(prev)
      for (const k of keys) next.delete(k)
      return next
    })
    if (selected && keys.includes(selected)) select(undefined)
    flashToast(
      keys.length === 1
        ? `已删除关键词「${keys[0]}」（清理 ${removed} 条记录）`
        : `已批量删除 ${keys.length} 个关键词（清理 ${removed} 条记录）`,
    )
    reload()
  }

  return (
    <>
      <div className="toolbar">
        <input placeholder="搜索关键词或备注" value={q} onChange={(e) => onSearchChange(e.target.value)} style={{ minWidth: 240 }} />
        {q && <button className="small" onClick={() => onSearchChange('')}>清空</button>}
        <select value={sort} onChange={(e) => setSort(e.target.value as KwSort)} title="排序方式">
          <option value="lastSeen">按最近研究</option>
          <option value="searchCount">按 Google 搜索最多</option>
          <option value="toolCount">按工具查询最多</option>
          <option value="children">按衍生词最多</option>
        </select>
        {checked.size > 0 && (
          <button className="danger" onClick={() => void deleteKeywords([...checked])}>
            批量删除所选（{checked.size}）
          </button>
        )}
        <span className="muted small">共 {list.length} / {all.keywords.length} 个关键词</span>
      </div>
      <div className="toolbar">
        {(
          [
            ['all', '全部'],
            ['seeds', `种子词（${childCountMap.size}）`],
            ['tool', '工具查词'],
            ['noted', '机会池 / 有备注'],
          ] as [KwFilter, string][]
        ).map(([val, label]) => (
          <button key={val} className={filter === val ? 'primary' : ''} onClick={() => onFilterChange(val)}>
            {label}
          </button>
        ))}
      </div>
      {toast && <div className="card toast-bar small" style={{ marginBottom: 12 }}>{toast}</div>}
      {selected && (
        <KeywordDetail
          k={all.keywordMap.get(selected)}
          keyName={selected}
          all={all}
          allVisits={allVisits}
          focusDay={focusDay}
          reload={reload}
          onClose={() => select(undefined)}
          goSite={goSite}
          goKeyword={select}
        />
      )}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 32 }}>
                <input type="checkbox" checked={allVisibleChecked} onChange={toggleAllVisible} title="全选当前列表" />
              </th>
              <th style={{ width: 44 }}></th>
              <th>关键词</th>
              <th className="num">Google 搜索</th>
              <th className="num">工具查询</th>
              <th>搜索前在研究（推测）</th>
              <th>首次</th>
              <th>最近</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {list.map((k) => (
              <tr key={k.key} className="clickable" onClick={() => select(k.key)}>
                <td style={{ width: 32 }} onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={checked.has(k.key)} onChange={() => toggleOne(k.key)} />
                </td>
                <td style={{ width: 44 }}>
                  <Star
                    id={`keyword:${k.key}`}
                    on={all.favIds.has(`keyword:${k.key}`)}
                    onChange={reload}
                    make={() => send({ type: 'favorite-keyword', query: k.display, url: `https://www.google.com/search?q=${encodeURIComponent(k.display)}` })}
                  />
                </td>
                <td>
                  <b>{k.display}</b>
                  {k.tools?.map((t) => <span key={t}> <ToolTag id={t} /></span>)}
                  {(() => {
                    const parent = parentKeyOf(k)
                    return parent ? (
                      <span className="small muted" style={{ marginLeft: 10 }}>
                        衍生自：
                        <a
                          href="#"
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            select(parent)
                          }}
                        >
                          {all.keywordMap.get(parent)?.display ?? parent}
                        </a>
                      </span>
                    ) : null
                  })()}
                  {k.fromDomain && (
                    <span className="small muted" style={{ marginLeft: 10 }}>
                      首次搜索前在研究：
                      <a
                        href="#"
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          goSite(k.fromDomain!)
                        }}
                      >
                        {k.fromDomain}
                      </a>
                    </span>
                  )}
                  {(() => {
                    const fav = favMap.get(k.key)
                    return fav ? (
                      <>
                        {' '}<span className={`badge ${STATUS_META[fav.status ?? 'inbox'].cls}`}>{STATUS_META[fav.status ?? 'inbox'].label}</span>
                        {fav.note && <div className="small" style={{ color: 'var(--accent)', marginTop: 2 }}>备注：{fav.note}</div>}
                      </>
                    ) : null
                  })()}
                </td>
                <td className="num">{k.searchCount || <span className="muted">—</span>}</td>
                <td className="num">{k.toolCount || <span className="muted">—</span>}</td>
                <td className="small muted">{k.fromDomain ?? '—'}</td>
                <td className="small muted">{fmtDate(k.firstSeen)}</td>
                <td className="small muted">{fmtDate(k.lastSeen)}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <button className="small" title="删除该关键词及其搜索记录" onClick={() => void deleteKeywords([k.key])}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty">还没有记录到关键词（Google 搜索或研究工具查词）。</div>}
      </div>
    </>
  )
}

function KeywordDetail({ k, keyName, all, allVisits, focusDay, reload, onClose, goSite, goKeyword }: {
  k?: Keyword
  keyName: string
  all: AllData
  allVisits: Visit[]
  focusDay?: number
  reload: () => void
  onClose: () => void
  goSite: (d: string) => void
  goKeyword: (k: string) => void
}) {
  const parent = parentKeyOf(k)
  const fav = all.favorites.find((f) => f.id === `keyword:${keyName}`)
  const children = all.keywords.filter((x) => parentKeyOf(x) === keyName).sort((a, b) => b.lastSeen - a.lastSeen)
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const [copiedMd, setCopiedMd] = useState(false)
  const [showTree, setShowTree] = useState(false)
  const todayStart = startOfDay(Date.now())
  const targetDay = focusDay ?? todayStart
  const targetDayEnd = nextDay(targetDay)
  const targetDayLabel = targetDay === todayStart ? '今天' : formatShortDay(targetDay)
  const [scope, setScope] = useState<'day' | 'all'>(() => (focusDay !== undefined ? 'day' : 'all'))

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
    setScope(focusDay !== undefined ? 'day' : 'all')
  }, [keyName, focusDay])

  useEffect(() => {
    void visitsViaQuery(keyName).then(setVisits)
  }, [keyName])

  const childSitesMap = useMemo(() => {
    const childKeys = new Set(children.map((c) => c.key))
    const map = new Map<string, Set<string>>()
    for (const v of allVisits) {
      if (!v.viaQuery || v.viaConfidence === 'none' || !childKeys.has(v.viaQuery)) continue
      const d = v.tool ? v.toolDomain : !v.query ? v.domain : undefined
      if (!d) continue
      let set = map.get(v.viaQuery)
      if (!set) {
        set = new Set()
        map.set(v.viaQuery, set)
      }
      set.add(d)
    }
    return map
  }, [allVisits, children])

  const copyTopicMarkdown = async () => {
    const md = keywordTreeToMarkdown(keyName, all.keywords, all.favorites, allVisits)
    await navigator.clipboard.writeText(md)
    setCopiedMd(true)
    window.setTimeout(() => setCopiedMd(false), 2000)
  }
  const inTargetDay = (ts: number) => ts >= targetDay && ts < targetDayEnd

  const buildMaps = (list: Visit[]) => {
    const siteMap = new Map<string, { title: string; c: LinkConfidence; n: number; viaTool?: string; lastTs: number; inDay: boolean }>()
    const analyzedMap = new Map<string, { tools: Set<string>; c: LinkConfidence; n: number; lastTs: number; inDay: boolean }>()
    for (const v of list) {
      if (v.viaConfidence === 'none') continue
      const isDay = inTargetDay(v.ts)
      if (v.tool) {
        if (!v.toolDomain) continue
        const a = analyzedMap.get(v.toolDomain)
        if (a) {
          a.n++
          a.tools.add(v.tool)
          if (v.viaConfidence === 'confirmed') a.c = 'confirmed'
          if (v.ts > a.lastTs) a.lastTs = v.ts
          if (isDay) a.inDay = true
        } else {
          analyzedMap.set(v.toolDomain, { tools: new Set([v.tool]), c: v.viaConfidence, n: 1, lastTs: v.ts, inDay: isDay })
        }
        continue
      }
      if (v.query) continue
      const s = siteMap.get(v.domain)
      if (s) {
        s.n++
        if (v.viaConfidence === 'confirmed') s.c = 'confirmed'
        if (!s.title) s.title = v.title
        if (!s.viaTool && v.viaTool) s.viaTool = v.viaTool
        if (v.ts > s.lastTs) s.lastTs = v.ts
        if (isDay) s.inDay = true
      } else {
        siteMap.set(v.domain, { title: v.title, c: v.viaConfidence, n: 1, viaTool: v.viaTool, lastTs: v.ts, inDay: isDay })
      }
    }
    return { siteMap, analyzedMap }
  }

  const allMaps = buildMaps(visits ?? [])
  const dayMaps = buildMaps((visits ?? []).filter((v) => inTargetDay(v.ts)))
  const { siteMap: sites, analyzedMap: analyzed } = scope === 'day' ? dayMaps : allMaps
  const sortedSites = [...sites].sort((a, b) => Number(b[1].inDay) - Number(a[1].inDay) || b[1].lastTs - a[1].lastTs)
  const sortedAnalyzed = [...analyzed].sort((a, b) => Number(b[1].inDay) - Number(a[1].inDay) || b[1].lastTs - a[1].lastTs)
  return (
    <div className="card detail" style={{ marginBottom: 14 }}>
      <div className="row">
        <h2 className="grow" style={{ margin: 0 }}>
          🔍 <a href={`https://www.google.com/search?q=${encodeURIComponent(k?.display ?? keyName)}`} target="_blank" rel="noreferrer">{k?.display ?? keyName}</a>
        </h2>
        <button className="small" onClick={() => void copyTopicMarkdown()} title="复制该词、衍生词与关联网站的 Markdown 专题，直接喂给 AI">
          {copiedMd ? '✓ 已复制 Markdown' : '复制 Markdown'}
        </button>
        <button onClick={onClose}>关闭</button>
      </div>
      <QuickLinks links={keywordShortcuts(k?.display ?? keyName)} />
      <InlineOpportunityPanel
        fav={fav}
        reload={reload}
        ensureFavorite={(patch) =>
          putFavorite({
            id: `keyword:${keyName}`,
            kind: 'keyword',
            key: keyName,
            title: k?.display ?? keyName,
            url: `https://www.google.com/search?q=${encodeURIComponent(k?.display ?? keyName)}`,
            ts: Date.now(),
            context: { fromDomain: k?.fromDomain },
            status: patch.status ?? 'inbox',
            note: patch.note,
            tags: patch.tags,
          })
        }
      />
      {k && (
        <div className="small muted" style={{ marginTop: 8 }}>
          Google 搜索 {k.searchCount} 次
          {!!k.toolCount && <> · 在 {(k.tools ?? []).map(toolName).join('、') || '研究工具'} 查询 {k.toolCount} 次</>}
        </div>
      )}
      {parent && (
        <div className="small muted" style={{ marginTop: 8 }}>
          衍生自 <a href="#" onClick={(e) => { e.preventDefault(); goKeyword(parent) }}>{all.keywordMap.get(parent)?.display ?? parent}</a>（在工具的关键词列表里发现）
        </div>
      )}
      {children.length > 0 && (
        <div className="section">
          <div className="row" style={{ marginBottom: 6 }}>
            <span className="small muted">从它的关键词列表衍生的关键词（{children.length}）</span>
            <button className="small" style={{ padding: '2px 8px' }} onClick={() => setShowTree((v) => !v)}>
              {showTree ? '收起树状脉络' : '展开树状脉络'}
            </button>
          </div>
          {!showTree ? (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {children.map((c) => (
                <span className="chip" key={c.key} onClick={() => goKeyword(c.key)}>{c.display}</span>
              ))}
            </div>
          ) : (
            <div className="trail-tree">
              {children.map((c) => {
                const cSites = [...(childSitesMap.get(c.key) ?? [])]
                return (
                  <div key={c.key} className="tree-branch">
                    <div className="row">
                      <a href="#" onClick={(e) => { e.preventDefault(); goKeyword(c.key) }}><b>{c.display}</b></a>
                      <span className="small muted">Google {c.searchCount} · 工具 {c.toolCount ?? 0}</span>
                    </div>
                    {cSites.length > 0 && (
                      <div className="tree-leaves">
                        {cSites.map((d) => {
                          const reverseKws = all.keywords.filter((x) => x.fromDomain === d && x.key !== c.key && x.key !== keyName).slice(0, 4)
                          return (
                            <div key={d} className="tree-leaf small">
                              <span className="chip" onClick={() => goSite(d)}>{d}</span>
                              {reverseKws.length > 0 && (
                                <span className="muted">
                                  {' → 反挖新词：'}
                                  {reverseKws.map((rk, idx) => (
                                    <span key={rk.key}>
                                      {idx > 0 && '、'}
                                      <a href="#" onClick={(e) => { e.preventDefault(); goKeyword(rk.key) }}>{rk.display}</a>
                                    </span>
                                  ))}
                                </span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      {k?.fromDomain && (
        <div className="small muted" style={{ marginTop: 8 }}>
          首次搜索前在研究：<a href="#" onClick={(e) => { e.preventDefault(); goSite(k.fromDomain!) }}>{k.fromDomain}</a> <Badge c="inferred" />
        </div>
      )}
      <div className="section">
        <div className="row" style={{ marginBottom: 8 }}>
          <div className="small muted grow">由这个关键词带来的网站（{sites.size}）</div>
          <button className={`small ${scope === 'day' ? 'primary' : ''}`} style={{ padding: '2px 10px' }} onClick={() => setScope('day')}>
            仅看{targetDayLabel}（{dayMaps.siteMap.size}）
          </button>
          <button className={`small ${scope === 'all' ? 'primary' : ''}`} style={{ padding: '2px 10px' }} onClick={() => setScope('all')}>
            全部历史（{allMaps.siteMap.size}）
          </button>
        </div>
        <div className="list">
          {sortedSites.map(([d, s]) => (
            <div className="item row" key={d}>
              <a className="grow ellipsis" href="#" onClick={(e) => { e.preventDefault(); goSite(d) }}><b>{d}</b> <span className="muted">{s.title}</span></a>
              {s.inDay ? (
                <span className="badge tool">{targetDayLabel}</span>
              ) : (
                <span className="muted small">{formatShortDay(s.lastTs)}</span>
              )}
              {s.viaTool && <span className="muted small">经 {toolName(s.viaTool)} 分析</span>}
              <span className="muted small">{s.n} 次</span>
              <Badge c={s.c} />
            </div>
          ))}
          {sortedSites.length === 0 && <div className="muted small">{scope === 'day' ? `${targetDayLabel}暂无通过这个关键词打开的网站` : '暂无'}</div>}
        </div>
      </div>
      {sortedAnalyzed.length > 0 && (
        <div className="section">
          <div className="small muted" style={{ marginBottom: 6 }}>在研究工具里经这个关键词分析的网站（{sortedAnalyzed.length}）</div>
          <div className="list">
            {sortedAnalyzed.map(([d, a]) => (
              <div className="item row" key={d}>
                <a className="grow ellipsis" href="#" onClick={(e) => { e.preventDefault(); goSite(d) }}><b>{d}</b></a>
                {a.inDay ? <span className="badge tool">{targetDayLabel}</span> : <span className="muted small">{formatShortDay(a.lastTs)}</span>}
                {[...a.tools].map((t) => <ToolTag key={t} id={t} />)}
                <span className="muted small">分析 {a.n} 次</span>
                {sites.has(d) ? <span className="badge confirmed">已打开</span> : <span className="badge neutral">未打开</span>}
                <Badge c={a.c} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ---------- 机会池（原收藏） ----------

function OpportunityRow({
  f,
  reload,
  goSite,
  goKeyword,
}: {
  f: Favorite
  reload: () => void
  goSite: (d: string) => void
  goKeyword: (k: string) => void
}) {
  const [note, setNote] = useState(f.note ?? '')
  const [tagsText, setTagsText] = useState((f.tags ?? []).join(', '))
  useEffect(() => {
    setNote(f.note ?? '')
    setTagsText((f.tags ?? []).join(', '))
  }, [f.id, f.note, f.tags])

  const status: OpportunityStatus = f.status ?? 'inbox'
  const saveNote = async () => {
    if (note === (f.note ?? '')) return
    await patchFavorite(f.id, { note: note.trim() })
    reload()
  }
  const saveTags = async () => {
    const parsed = [...new Set(tagsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean))]
    if (parsed.join(',') === (f.tags ?? []).join(',')) return
    await patchFavorite(f.id, { tags: parsed })
    reload()
  }

  return (
    <div className="item opp-row">
      <div className="row">
        <div className="grow" style={{ minWidth: 0 }}>
          <a href="#" onClick={(e) => { e.preventDefault(); if (f.kind === 'site') goSite(f.key); else goKeyword(f.key) }}>
            <b>{f.kind === 'site' ? f.key : `🔍 ${f.title}`}</b>
          </a>
          {f.kind === 'site' && f.title && f.title !== f.key && <span className="muted"> {f.title}</span>}{' '}
          <span className={`badge ${STATUS_META[status].cls}`}>{STATUS_META[status].label}</span>
          <div className="small muted" style={{ marginTop: 2 }}>
            {fmtDate(f.ts)}
            {f.context.viaQuery && <> · 来自关键词「{f.context.viaQuery}」 {f.context.viaConfidence && <Badge c={f.context.viaConfidence} />}</>}
            {f.context.fromDomain && <> · 搜索前在研究 {f.context.fromDomain} <Badge c="inferred" /></>}
          </div>
        </div>
        <select
          className="small"
          value={status}
          onChange={async (e) => {
            await patchFavorite(f.id, { status: e.target.value as OpportunityStatus })
            reload()
          }}
        >
          {ALL_STATUSES.map((st) => (
            <option key={st} value={st}>{STATUS_META[st].label}</option>
          ))}
        </select>
        <button onClick={async () => { await send({ type: 'unfavorite', id: f.id }); reload() }}>移除</button>
      </div>
      <div className="row opp-fields">
        <input
          className="grow small"
          placeholder="一句话备注（痛点 / KD / 变现思路 / 放弃原因…）"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => void saveNote()}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
        <input
          className="small"
          style={{ width: 180 }}
          placeholder="标签（逗号分隔，如 AI视频,低KD）"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          onBlur={() => void saveTags()}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
      </div>
      <QuickLinks links={f.kind === 'site' ? siteShortcuts(f.key) : keywordShortcuts(f.title || f.key)} />
    </div>
  )
}

export function Favorites({ all, reload, goSite, goKeyword }: {
  all: AllData
  reload: () => void
  goSite: (d: string) => void
  goKeyword: (k: string) => void
}) {
  const [kind, setKind] = useState<'all' | 'site' | 'keyword'>('all')
  const [statusFilter, setStatusFilter] = useState<OpportunityStatus | 'all'>('all')
  const [q, setQ] = useState('')
  const [copiedTip, setCopiedTip] = useState(false)

  const websiteMap = useMemo(() => new Map(all.websites.map((w) => [w.domain, w])), [all.websites])
  const ofKind = useMemo(() => (kind === 'all' ? all.favorites : all.favorites.filter((f) => f.kind === kind)), [all.favorites, kind])
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return ofKind
      .filter((f) => statusFilter === 'all' || (f.status ?? 'inbox') === statusFilter)
      .filter(
        (f) =>
          !needle ||
          f.key.toLowerCase().includes(needle) ||
          f.title.toLowerCase().includes(needle) ||
          (f.note ?? '').toLowerCase().includes(needle) ||
          (f.tags ?? []).some((t) => t.toLowerCase().includes(needle)),
      )
      .sort((a, b) => b.ts - a.ts)
  }, [ofKind, statusFilter, q])

  const countStatus = (st: OpportunityStatus) => ofKind.filter((f) => (f.status ?? 'inbox') === st).length

  const copyMarkdown = async () => {
    const md = opportunitiesToMarkdown(list, websiteMap, all.keywordMap)
    await navigator.clipboard.writeText(md)
    setCopiedTip(true)
    window.setTimeout(() => setCopiedTip(false), 2000)
  }

  const downloadCsv = () => {
    const csv = opportunitiesToCsv(list)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `signaltrail-opportunities-${formatDay(Date.now())}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <>
      <div className="toolbar">
        <button className={kind === 'all' ? 'primary' : ''} onClick={() => setKind('all')}>
          全部（{all.favorites.length}）
        </button>
        <button className={kind === 'site' ? 'primary' : ''} onClick={() => setKind('site')}>
          网站（{all.favorites.filter((f) => f.kind === 'site').length}）
        </button>
        <button className={kind === 'keyword' ? 'primary' : ''} onClick={() => setKind('keyword')}>
          关键词（{all.favorites.filter((f) => f.kind === 'keyword').length}）
        </button>
        <input
          placeholder="搜索域名、关键词、备注或标签"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ minWidth: 220 }}
        />
        {q && <button className="small" onClick={() => setQ('')}>清空</button>}
        <span className="grow" />
        <button disabled={list.length === 0} onClick={() => void copyMarkdown()} title="复制当前筛选结果为 Markdown 表格，直接粘贴给 AI">
          {copiedTip ? '✓ 已复制 Markdown' : '复制 Markdown'}
        </button>
        <button disabled={list.length === 0} onClick={downloadCsv} title="导出当前筛选结果为 CSV，可直接导入 Excel / 飞书多维表格">
          导出 CSV
        </button>
      </div>

      <div className="toolbar">
        <button className={statusFilter === 'all' ? 'primary' : ''} onClick={() => setStatusFilter('all')}>
          全部（{ofKind.length}）
        </button>
        {ALL_STATUSES.map((st) => (
          <button key={st} className={statusFilter === st ? 'primary' : ''} onClick={() => setStatusFilter(st)}>
            {STATUS_META[st].label}（{countStatus(st)}）
          </button>
        ))}
      </div>

      <div className="card">
        {list.length === 0 ? (
          <div className="empty">还没有符合条件的机会记录。在任意网站点扩展图标加入机会池或标记放弃；在 Google 结果页点右下角 ☆ 收藏关键词。</div>
        ) : (
          <div className="list">
            {list.map((f) => (
              <OpportunityRow key={f.id} f={f} reload={reload} goSite={goSite} goKeyword={goKeyword} />
            ))}
          </div>
        )}
      </div>
    </>
  )
}
