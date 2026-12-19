import { useEffect, useState } from 'react'
import { allFavorites, allWebsites, getFavorite, putFavorite, visitsBetween } from '../lib/db'
import { send } from '../lib/messaging'
import { keywordShortcuts, siteShortcuts, type QuickLink } from '../lib/shortcuts'
import { dailySummary, nextDay, startOfDay, type DailySummary } from '../lib/stats'
import { parseToolUrl, type ToolHit } from '../lib/tools'
import { DEFAULT_SETTINGS, type Favorite, type LinkConfidence, type OpportunityStatus, type Settings } from '../lib/types'
import { getSiteDomain, isTrackable, normalizeQuery, parseGoogleSearch } from '../lib/url'

interface Current {
  tabId: number
  url: string
  title: string
  domain: string
  serp: { key: string; display: string } | null
  /** 当前页是研究工具页 */
  tool: ToolHit | null
}

/** 工具分析页：把被分析网站带过来的工具关键词（从今天本标签的访问记录里找） */
interface AnalyzedVia {
  viaQuery: string
  viaConfidence: LinkConfidence
}

const STATUS_OPTIONS: [OpportunityStatus, string][] = [
  ['inbox', '待验证'],
  ['candidate', '★ 高潜候选'],
  ['ready', '🚀 准备立项'],
  ['dropped', '✗ 已放弃'],
]

function QuickBar({ links }: { links: QuickLink[] }) {
  return (
    <div className="quick-bar">
      {links.map((l) => (
        <button
          key={l.label}
          className="quick-btn"
          title={l.title}
          onClick={() => void chrome.tabs.create({ url: l.url })}
        >
          {l.label}
        </button>
      ))}
    </div>
  )
}

function OpportunityEditor({
  fav,
  onSave,
}: {
  fav: Favorite
  onSave: (patch: { status?: OpportunityStatus; note?: string }) => Promise<void>
}) {
  const [note, setNote] = useState(fav.note ?? '')
  useEffect(() => {
    setNote(fav.note ?? '')
  }, [fav.id, fav.note])

  const status = fav.status ?? 'inbox'
  return (
    <div className="opp-box">
      <div className="row">
        <span className="small muted">状态</span>
        <select
          className="grow small"
          value={status}
          onChange={(e) => void onSave({ status: e.target.value as OpportunityStatus })}
        >
          {STATUS_OPTIONS.map(([val, label]) => (
            <option key={val} value={val}>{label}</option>
          ))}
        </select>
      </div>
      <input
        className="small"
        placeholder="一句话备注（痛点 / KD / 放弃原因…回车保存）"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => {
          if (note !== (fav.note ?? '')) void onSave({ note })
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
        }}
      />
    </div>
  )
}

export function App() {
  const [cur, setCur] = useState<Current | null>(null)
  const [siteFav, setSiteFav] = useState<Favorite | null>(null)
  const [kwFav, setKwFav] = useState<Favorite | null>(null)
  const [analyzedVia, setAnalyzedVia] = useState<AnalyzedVia | null>(null)
  const [summary, setSummary] = useState<DailySummary | null>(null)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
      let c: Current | null = null
      if (t?.id !== undefined && t.url && isTrackable(t.url)) {
        c = {
          tabId: t.id,
          url: t.url,
          title: t.title ?? '',
          domain: getSiteDomain(t.url),
          serp: parseGoogleSearch(t.url),
          tool: parseToolUrl(t.url),
        }
        setCur(c)
        // 工具分析页收藏的是被分析的网站，不是工具本身
        const favDomain = c.tool?.action === 'site' && c.tool.domain ? c.tool.domain : c.domain
        setSiteFav((await getFavorite(`site:${favDomain}`)) ?? null)
        const kwKey = c.serp?.key ?? (c.tool?.action === 'keyword' ? c.tool.keyword?.key : undefined)
        if (kwKey) setKwFav((await getFavorite(`keyword:${kwKey}`)) ?? null)
      }
      const day = startOfDay(Date.now())
      const [visits, websites, favs, rawSet] = await Promise.all([
        visitsBetween(day, nextDay(day)),
        allWebsites(),
        allFavorites(),
        chrome.storage.local.get('settings'),
      ])
      setSettings({ ...DEFAULT_SETTINGS, ...((rawSet.settings as Partial<Settings> | undefined) ?? {}) })
      setSummary(dailySummary(visits, websites, favs, day))
      if (c?.tool?.action === 'site' && c.tool.domain) {
        const d = c.tool.domain
        const tabId = c.tabId
        const last = visits
          .filter((v) => v.tool && v.tabId === tabId && v.toolDomain === d && v.viaQuery && v.viaConfidence !== 'none')
          .sort((a, b) => b.ts - a.ts)[0]
        if (last?.viaQuery) setAnalyzedVia({ viaQuery: last.viaQuery, viaConfidence: last.viaConfidence })
      }
    })().catch((e) => setError(String(e)))
  }, [])

  const patchFav = async (
    target: 'site' | 'kw',
    fav: Favorite,
    patch: { status?: OpportunityStatus; note?: string },
  ) => {
    try {
      const updated = await send<Favorite | null>({ type: 'patch-favorite', id: fav.id, ...patch })
      if (updated) {
        if (target === 'site') setSiteFav(updated)
        else setKwFav(updated)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  /** 收藏/放弃工具里被分析的网站 */
  const toggleAnalyzedSite = async (status?: OpportunityStatus) => {
    const domain = cur?.tool?.domain
    if (!domain) return
    try {
      if (siteFav && !status) {
        await send({ type: 'unfavorite', id: `site:${domain}` })
        setSiteFav(null)
      } else {
        const fav: Favorite = {
          id: `site:${domain}`,
          kind: 'site',
          key: domain,
          title: siteFav?.title ?? domain,
          url: `https://${domain}/`,
          ts: Date.now(),
          context: analyzedVia ? { viaQuery: analyzedVia.viaQuery, viaConfidence: analyzedVia.viaConfidence } : {},
          status: status ?? siteFav?.status ?? 'inbox',
          note: siteFav?.note,
          tags: siteFav?.tags,
        }
        await putFavorite(fav)
        setSiteFav(fav)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  const toggleToolKeyword = async (status?: OpportunityStatus) => {
    const kw = cur?.tool?.keyword
    if (!cur || !kw) return
    try {
      if (kwFav && !status) {
        await send({ type: 'unfavorite', id: `keyword:${kw.key}` })
        setKwFav(null)
      } else {
        const fav = await send<Favorite>({
          type: 'favorite-keyword',
          query: kw.display,
          url: cur.url,
          tabId: cur.tabId,
          status,
        })
        setKwFav(fav)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  const toggleSite = async (status?: OpportunityStatus) => {
    if (!cur) return
    try {
      if (siteFav && !status) {
        await send({ type: 'unfavorite', id: `site:${cur.domain}` })
        setSiteFav(null)
      } else {
        const fav = await send<Favorite>({ type: 'favorite-site', tabId: cur.tabId, status })
        setSiteFav(fav)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  const toggleKeyword = async (status?: OpportunityStatus) => {
    if (!cur?.serp) return
    try {
      if (kwFav && !status) {
        await send({ type: 'unfavorite', id: `keyword:${normalizeQuery(cur.serp.key)}` })
        setKwFav(null)
      } else {
        const fav = await send<Favorite>({
          type: 'favorite-keyword',
          query: cur.serp.display,
          url: cur.url,
          tabId: cur.tabId,
          status,
        })
        setKwFav(fav)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  const excludeCurrentDomain = async () => {
    if (!cur) return
    try {
      const r = await send<{ domain: string; removedVisits: number }>({
        type: 'exclude-domain',
        domain: cur.domain,
        purge: true,
      })
      setSiteFav(null)
      setNotice(`已排除 ${r.domain}（清理 ${r.removedVisits} 条记录）`)
    } catch (e) {
      setError(String(e))
    }
  }

  const isPaused = !!settings.pausedUntil && Date.now() < settings.pausedUntil
  const togglePause = async () => {
    try {
      const next = isPaused ? 0 : Date.now() + 60 * 60_000
      const r = await send<{ pausedUntil: number }>({ type: 'set-pause', pausedUntil: next })
      setSettings((s) => ({ ...s, pausedUntil: r.pausedUntil }))
      setNotice(r.pausedUntil > 0 ? '已暂停记录 1 小时（私事不计入调研）' : '已恢复记录')
    } catch (e) {
      setError(String(e))
    }
  }

  const openDashboard = (hash = '') => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('src/dashboard/index.html') + hash })
  }

  const goalKw = settings.dailyGoalKeywords ?? 10
  const goalSites = settings.dailyGoalSites ?? 5

  return (
    <div className="popup">
      <div className="row">
        <div className="brand grow">
          <span className="dot" style={isPaused ? { background: 'var(--inferred)' } : undefined} />
          SignalTrail <span className="muted small">{isPaused ? '已暂停' : '寻迹 · 记录中'}</span>
        </div>
        <button className="quick-btn" onClick={() => void togglePause()} title={isPaused ? '恢复后台自动记录' : '暂停后台记录 1 小时'}>
          {isPaused ? '▶ 恢复' : '⏸ 暂停1h'}
        </button>
      </div>

      {cur ? (
        <div className="card target">
          {cur.tool ? (
            <>
              <div className="section-title">当前研究工具</div>
              <div className="tool-line">
                <span className="badge tool">{cur.tool.tool.name}</span>
                <span className="title ellipsis">
                  {cur.tool.action === 'site' ? <>正在分析 {cur.tool.domain}</>
                    : cur.tool.action === 'keyword' ? <>查关键词 {cur.tool.keywords?.map((k) => k.display).join(' / ') ?? cur.tool.keyword?.display}</>
                    : '发现榜单 / 工具页'}
                </span>
              </div>
              {cur.tool.action === 'site' && cur.tool.domain && (
                <>
                  {analyzedVia && (
                    <div className="muted small">
                      来自工具关键词「{analyzedVia.viaQuery}」
                      {analyzedVia.viaConfidence !== 'confirmed' && <> <span className="badge inferred">推测</span></>}
                    </div>
                  )}
                  <div className="row">
                    <button className={`grow ${siteFav ? 'fav-on' : 'primary'}`} onClick={() => void toggleAnalyzedSite()}>
                      {siteFav ? `★ 已入机会池` : '☆ 加入机会池'}
                    </button>
                    {(!siteFav || siteFav.status !== 'dropped') && (
                      <button className="danger" onClick={() => void toggleAnalyzedSite('dropped')} title="标记已放弃，后续列表自动提示">
                        ✗ 放弃
                      </button>
                    )}
                  </div>
                  {siteFav && <OpportunityEditor fav={siteFav} onSave={(p) => patchFav('site', siteFav, p)} />}
                  <QuickBar links={siteShortcuts(cur.tool.domain)} />
                  <button onClick={() => openDashboard(`#websites/${encodeURIComponent(cur.tool!.domain!)}`)}>在看板查看档案</button>
                </>
              )}
              {cur.tool.action === 'keyword' && cur.tool.keyword && (
                <>
                  <div className="row">
                    <button className={`grow ${kwFav ? 'fav-on' : 'primary'}`} onClick={() => void toggleToolKeyword()}>
                      {kwFav ? '★ 已入机会池' : '☆ 加入机会池'}
                    </button>
                    {(!kwFav || kwFav.status !== 'dropped') && (
                      <button className="danger" onClick={() => void toggleToolKeyword('dropped')} title="标记已放弃，后续列表自动提示">
                        ✗ 放弃
                      </button>
                    )}
                  </div>
                  {kwFav && <OpportunityEditor fav={kwFav} onSave={(p) => patchFav('kw', kwFav, p)} />}
                  <QuickBar links={keywordShortcuts(cur.tool.keyword.display)} />
                </>
              )}
            </>
          ) : cur.serp ? (
            <>
              <div className="section-title">当前 Google 搜索</div>
              <div className="title">{cur.serp.display}</div>
              <div className="row">
                <button className={`grow ${kwFav ? 'fav-on' : 'primary'}`} onClick={() => void toggleKeyword()}>
                  {kwFav ? '★ 已入机会池' : '☆ 加入机会池'}
                </button>
                {(!kwFav || kwFav.status !== 'dropped') && (
                  <button className="danger" onClick={() => void toggleKeyword('dropped')} title="标记已放弃，后续自动提示">
                    ✗ 放弃
                  </button>
                )}
              </div>
              {kwFav && <OpportunityEditor fav={kwFav} onSave={(p) => patchFav('kw', kwFav, p)} />}
              <QuickBar links={keywordShortcuts(cur.serp.display)} />
            </>
          ) : (
            <>
              <div className="section-title">当前网站</div>
              <div className="title ellipsis" title={cur.title}>
                {cur.title || cur.domain}
              </div>
              <div className="row">
                <span className="muted small grow">{cur.domain}</span>
                <button
                  className="quick-btn"
                  title="把此域名加入排除名单并清理历史记录，不再统计"
                  onClick={() => void excludeCurrentDomain()}
                >
                  屏蔽域名
                </button>
              </div>
              <div className="row">
                <button className={`grow ${siteFav ? 'fav-on' : 'primary'}`} onClick={() => void toggleSite()}>
                  {siteFav ? '★ 已入机会池' : '☆ 加入机会池'}
                </button>
                {(!siteFav || siteFav.status !== 'dropped') && (
                  <button className="danger" onClick={() => void toggleSite('dropped')} title="标记已放弃，后续 SERP 自动标红">
                    ✗ 放弃
                  </button>
                )}
              </div>
              {siteFav && <OpportunityEditor fav={siteFav} onSave={(p) => patchFav('site', siteFav, p)} />}
              <QuickBar links={siteShortcuts(cur.domain)} />
            </>
          )}
        </div>
      ) : (
        <div className="card muted small">当前页面不会被记录（非网页或浏览器内部页面）。</div>
      )}

      {notice && <div className="small" style={{ color: 'var(--confirmed)' }}>{notice}</div>}

      {summary && (
        <div>
          <div className="row" style={{ marginBottom: 6 }}>
            <span className="section-title grow" style={{ marginBottom: 0 }}>今日</span>
            <span className="small muted">
              目标：词 {summary.keywords + summary.toolKeywords}/{goalKw} · 站 {summary.sites + summary.toolSites}/{goalSites}
            </span>
          </div>
          <div className="stats">
            <div className="card stat">
              <div className="num">{summary.keywords}</div>
              <div className="lbl">Google 搜索</div>
            </div>
            <div className="card stat">
              <div className="num">{summary.toolKeywords}</div>
              <div className="lbl">工具查词</div>
            </div>
            <div className="card stat">
              <div className="num">{summary.sites}</div>
              <div className="lbl">访问网站</div>
            </div>
            <div className="card stat">
              <div className="num">{summary.newSites}</div>
              <div className="lbl">新发现网站</div>
            </div>
            <div className="card stat">
              <div className="num">{summary.toolSites}</div>
              <div className="lbl">工具分析</div>
            </div>
            <div className="card stat">
              <div className="num">{summary.pageViews}</div>
              <div className="lbl">页面浏览</div>
            </div>
          </div>
        </div>
      )}

      {error && <div className="small" style={{ color: 'var(--inferred)' }}>{error}</div>}

      <div className="footer">
        <button onClick={() => openDashboard()}>打开看板</button>
        <button onClick={() => openDashboard('#favorites')}>机会池</button>
        <button onClick={() => void chrome.runtime.openOptionsPage()}>设置</button>
      </div>
    </div>
  )
}
