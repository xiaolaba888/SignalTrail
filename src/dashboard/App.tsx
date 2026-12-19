import { useCallback, useEffect, useRef, useState } from 'react'
import { exportAll, importAll } from '../lib/db'
import { addDays, DAY_MS, formatDay, startOfDay } from '../lib/stats'
import { DEFAULT_SETTINGS, type Settings } from '../lib/types'
import { useAllData, useAllVisits, useDayVisits } from './data'
import { GlobalSearchModal } from './globalSearch'
import { ShareCardModal } from './shareModal'
import { Trends } from './trends'
import { Favorites, Keywords, Overview, Timeline, Websites, type TrailSource } from './views'

type Tab = 'overview' | 'keywords' | 'websites' | 'favorites' | 'trends'
type DailySub = 'trails' | 'timeline'

const TABS: [Tab, string][] = [
  ['overview', '概览'],
  ['keywords', '关键词'],
  ['websites', '网站'],
  ['favorites', '机会池'],
  ['trends', '趋势'],
]

interface RouteState {
  tab: Tab
  sub: DailySub
  trailSource?: TrailSource
  sel?: string
}

/** 路由放在 hash：#tab 或 #tab/选中项，兼容历史 #timeline / #tools 书签与弹窗跳转 */
function parseHash(): RouteState {
  const [t, ...rest] = location.hash.replace(/^#/, '').split('/')
  const sel = rest.length ? decodeURIComponent(rest.join('/')) : undefined
  if (t === 'timeline') return { tab: 'overview', sub: 'timeline' }
  if (t === 'tools') return { tab: 'overview', sub: 'trails', trailSource: 'tool' }
  const tab = (TABS.find(([k]) => k === t)?.[0] ?? 'overview') as Tab
  return { tab, sub: 'trails', sel }
}

function go(hash: string, sel?: string) {
  location.hash = sel ? `${hash}/${encodeURIComponent(sel)}` : hash
}

async function downloadBackup(): Promise<{ visits: number; websites: number; keywords: number; favorites: number }> {
  const data = await exportAll()
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `signaltrail-${formatDay(Date.now())}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  // 记录最近导出时间，消除 7 天未备份提醒
  const r = await chrome.storage.local.get('settings')
  const cur: Settings = { ...DEFAULT_SETTINGS, ...((r.settings as Partial<Settings> | undefined) ?? {}) }
  await chrome.storage.local.set({ settings: { ...cur, lastExportedAt: Date.now() } })
  return {
    visits: data.visits.length,
    websites: data.websites.length,
    keywords: data.keywords.length,
    favorites: data.favorites.length,
  }
}

export function App() {
  const [route, setRoute] = useState(parseHash)
  const [day, setDay] = useState(() => startOfDay(Date.now()))
  const [kwFocusDay, setKwFocusDay] = useState<number | undefined>(undefined)
  const [searchOpen, setSearchOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [dismissBackupTip, setDismissBackupTip] = useState(false)
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferNotice, setTransferNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const importFileRef = useRef<HTMLInputElement>(null)
  const { data, reload } = useAllData()
  const { visits, reload: reloadDayVisits } = useDayVisits(day)
  const needsAllVisits =
    route.tab === 'trends' || route.tab === 'websites' || route.tab === 'keywords' || searchOpen || shareOpen
  const { visits: allVisits, reload: reloadAllVisits } = useAllVisits(needsAllVisits)

  const refreshAll = useCallback(() => {
    void reload()
    void reloadDayVisits()
    if (needsAllVisits) void reloadAllVisits()
  }, [reload, reloadDayVisits, reloadAllVisits, needsAllVisits])

  const handleExport = async () => {
    if (transferBusy) return
    setTransferBusy(true)
    setTransferNotice(null)
    try {
      const counts = await downloadBackup()
      refreshAll()
      setTransferNotice({
        kind: 'ok',
        text: `已导出 JSON 备份：访问 ${counts.visits} 条，网站 ${counts.websites}，关键词 ${counts.keywords}，机会池 ${counts.favorites}（含排除域名与目标设置）`,
      })
    } catch (e) {
      setTransferNotice({ kind: 'err', text: `导出失败：${(e as Error).message}` })
    } finally {
      setTransferBusy(false)
    }
  }

  const handleImportFile = async (file: File) => {
    if (transferBusy) return
    setTransferBusy(true)
    setTransferNotice(null)
    try {
      const raw: unknown = JSON.parse(await file.text())
      const r = await importAll(raw, 'merge')
      refreshAll()
      setTransferNotice({
        kind: 'ok',
        text: `导入完成（幂等合并）：新增访问 ${r.visitsAdded} 条（跳过重复 ${r.visitsSkipped} 条），网站 ${r.websites}，关键词 ${r.keywords}，机会池 ${r.favorites}${r.settingsImported ? '，已合并设置' : ''}`,
      })
    } catch (e) {
      const msg = e instanceof SyntaxError ? '文件不是有效的 JSON' : (e as Error).message
      setTransferNotice({ kind: 'err', text: `导入失败：${msg}` })
    } finally {
      setTransferBusy(false)
      if (importFileRef.current) importFileRef.current.value = ''
    }
  }

  useEffect(() => {
    const onHash = () => {
      const next = parseHash()
      setRoute(next)
      void reload()
      void reloadDayVisits()
      if (next.tab === 'trends' || next.tab === 'websites' || next.tab === 'keywords') {
        void reloadAllVisits()
      }
    }
    const onVis = () => {
      if (document.visibilityState === 'visible') refreshAll()
    }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(true)
      } else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/') {
        e.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('hashchange', onHash)
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('keydown', onKey)
    }
  }, [reload, reloadDayVisits, reloadAllVisits, refreshAll])

  const goSite = (d: string) => go('websites', d)
  const goKeyword = (k: string, fromDay?: number) => {
    setKwFocusDay(fromDay)
    go('keywords', k)
  }
  const goKeywordFromDay = (k: string) => goKeyword(k, day)
  const goDay = (dayStart: number, sub: DailySub = 'trails') => {
    setDay(dayStart)
    go(sub === 'timeline' ? 'timeline' : 'overview')
  }
  const needsDay = route.tab === 'overview'
  const blockForAllVisits = route.tab === 'trends' || route.tab === 'websites'
  const todayStart = startOfDay(Date.now())
  const activeOppCount = data ? data.favorites.filter((f) => f.status !== 'dropped').length : 0

  const showBackupTip =
    !!data &&
    !dismissBackupTip &&
    data.websites.length + data.keywords.length >= 10 &&
    (!data.settings.lastExportedAt || Date.now() - data.settings.lastExportedAt > 7 * DAY_MS)

  return (
    <div className="shell">
      <header className="top">
        <div className="row top-bar">
          <h1 className="grow">
            SignalTrail<span className="muted">寻迹 · Follow every discovery</span>
          </h1>
          <div className="row top-actions">
            <button onClick={() => setShareOpen(true)} title="生成今日研究打卡卡片，分享到群里互相激励">🎴 晒战绩</button>
            <button onClick={() => setSearchOpen(true)} title="跨天全局搜索（按 / 或 Ctrl+Shift+K）">🔍 搜索</button>
            <button onClick={refreshAll} title="刷新最新统计数据">刷新</button>
            <button disabled={transferBusy} onClick={() => importFileRef.current?.click()} title="从 JSON 备份幂等合并导入（重复导入不会翻倍；替换模式请前往设置页）">导入</button>
            <input
              ref={importFileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void handleImportFile(f)
              }}
            />
            <button disabled={transferBusy} onClick={() => void handleExport()} title="导出全部数据与设置为 JSON 备份">导出</button>
            <button onClick={() => void chrome.runtime.openOptionsPage()} title="排除域名、推测窗口、导入与清空数据">设置</button>
          </div>
        </div>
        <nav className="tabs">
          {TABS.map(([k, label]) => (
            <a key={k} href={`#${k}`} className={route.tab === k ? 'active' : ''}>
              {label}
              {k === 'favorites' && activeOppCount > 0 && <span className="tab-count">{activeOppCount}</span>}
            </a>
          ))}
        </nav>
      </header>

      {transferNotice && (
        <div
          className="card row"
          style={{
            marginBottom: 14,
            borderLeft: `4px solid ${transferNotice.kind === 'ok' ? 'var(--confirmed)' : 'var(--inferred)'}`,
          }}
        >
          <span className="grow small">{transferNotice.text}</span>
          <button className="small" onClick={() => setTransferNotice(null)}>知道了</button>
        </div>
      )}

      {showBackupTip && (
        <div className="card backup-banner row" style={{ marginBottom: 14 }}>
          <span className="grow small">
            {data!.settings.lastExportedAt
              ? `距离上次备份已超过 7 天（上次：${formatDay(data!.settings.lastExportedAt)}），数据仅存在本地浏览器，建议导出 JSON 备份。`
              : '你的调研数据仅保存在本地浏览器，建议定期导出 JSON 备份以防清理缓存丢失。'}
          </span>
          <button className="primary small" disabled={transferBusy} onClick={() => void handleExport()}>立即备份</button>
          <button className="small" onClick={() => setDismissBackupTip(true)}>稍后</button>
        </div>
      )}

      {needsDay && (
        <div className="toolbar">
          <button onClick={() => setDay(addDays(day, -1))} title="查看前一天">← 前一天</button>
          <input
            type="date"
            value={formatDay(day)}
            max={formatDay(todayStart)}
            onChange={(e) => {
              if (!e.target.value) return
              const [y, m, d] = e.target.value.split('-').map(Number)
              setDay(new Date(y, m - 1, d).getTime())
            }}
          />
          <button disabled={day >= todayStart} onClick={() => setDay(addDays(day, 1))} title="查看后一天">后一天 →</button>
          <button
            onClick={() => {
              if (day === todayStart) refreshAll()
              else setDay(todayStart)
            }}
          >
            今天
          </button>
          <span className="grow" />
          <div className="segmented" role="tablist" aria-label="概览视图">
            <button
              role="tab"
              aria-selected={route.sub === 'trails'}
              className={route.sub === 'trails' ? 'active' : ''}
              onClick={() => go('overview')}
            >
              线索概览
            </button>
            <button
              role="tab"
              aria-selected={route.sub === 'timeline'}
              className={route.sub === 'timeline' ? 'active' : ''}
              onClick={() => go('timeline')}
            >
              时间线
            </button>
          </div>
        </div>
      )}

      {!data || (needsDay && !visits) || (blockForAllVisits && !allVisits) ? (
        <div className="empty">加载中…</div>
      ) : route.tab === 'overview' ? (
        route.sub === 'timeline' ? (
          <Timeline visits={visits!} goKeyword={goKeywordFromDay} goSite={goSite} />
        ) : (
          <Overview
            all={data}
            visits={visits!}
            dayStart={day}
            initialSource={route.trailSource}
            goKeyword={goKeywordFromDay}
            goSite={goSite}
          />
        )
      ) : route.tab === 'trends' ? (
        <Trends all={data} allVisits={allVisits!} goDay={goDay} />
      ) : route.tab === 'websites' ? (
        <Websites all={data} allVisits={allVisits ?? []} selected={route.sel} select={(d) => go('websites', d)} reload={refreshAll} goKeyword={goKeyword} />
      ) : route.tab === 'keywords' ? (
        <Keywords all={data} allVisits={allVisits ?? []} focusDay={kwFocusDay} selected={route.sel} select={(k) => { setKwFocusDay(undefined); go('keywords', k) }} reload={refreshAll} goSite={goSite} />
      ) : (
        <Favorites all={data} reload={refreshAll} goSite={goSite} goKeyword={goKeyword} />
      )}

      {data && (
        <GlobalSearchModal
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          all={data}
          allVisits={allVisits}
          goSite={goSite}
          goKeyword={goKeyword}
          goDay={(d) => goDay(d, 'timeline')}
          goFavorites={() => go('favorites')}
        />
      )}

      {data && (
        <ShareCardModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          all={data}
          allVisits={allVisits}
          dayStart={day}
        />
      )}
    </div>
  )
}
