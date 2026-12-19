import { useEffect, useMemo, useRef, useState } from 'react'
import { startOfDay } from '../lib/stats'
import type { Visit } from '../lib/types'
import { fmtDate, type AllData } from './data'

export function GlobalSearchModal({
  open,
  onClose,
  all,
  allVisits,
  goSite,
  goKeyword,
  goDay,
  goFavorites,
}: {
  open: boolean
  onClose: () => void
  all: AllData
  allVisits: Visit[] | null
  goSite: (d: string) => void
  goKeyword: (k: string) => void
  goDay: (dayStart: number) => void
  goFavorites: () => void
}) {
  const [q, setQ] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setQ('')
    setTimeout(() => inputRef.current?.focus(), 20)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const needle = q.trim().toLowerCase()

  const results = useMemo(() => {
    if (!needle) return null
    const favs = all.favorites
      .filter(
        (f) =>
          f.key.toLowerCase().includes(needle) ||
          f.title.toLowerCase().includes(needle) ||
          (f.note ?? '').toLowerCase().includes(needle) ||
          (f.tags ?? []).some((t) => t.toLowerCase().includes(needle)),
      )
      .slice(0, 6)

    const sites = all.websites
      .filter((w) => w.domain.includes(needle) || (w.homepageTitle || w.title).toLowerCase().includes(needle))
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, 6)

    const keywords = all.keywords
      .filter(
        (k) =>
          k.key.includes(needle) ||
          k.display.toLowerCase().includes(needle) ||
          (k.fromDomain ?? '').includes(needle) ||
          (k.parentKey ?? '').includes(needle),
      )
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, 6)

    const pages = (allVisits ?? [])
      .filter(
        (v) =>
          !v.tool &&
          !v.query &&
          (v.title.toLowerCase().includes(needle) || v.url.toLowerCase().includes(needle)),
      )
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 12)

    return { favs, sites, keywords, pages }
  }, [needle, all, allVisits])

  if (!open) return null

  const total = results ? results.favs.length + results.sites.length + results.keywords.length + results.pages.length : 0

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 10 }}>
          <input
            ref={inputRef}
            className="grow"
            placeholder="跨天全局搜索：内页标题、URL、域名、关键词、备注或标签… (Esc 关闭)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button onClick={onClose}>关闭</button>
        </div>

        {!needle ? (
          <div className="empty small">输入任意词即可同时检索机会池备注、网站档案、关键词以及所有历史访问内页标题。</div>
        ) : total === 0 ? (
          <div className="empty small">{allVisits === null ? '正在加载历史访问记录…' : '没有找到匹配的记录。'}</div>
        ) : (
          <div className="modal-body">
            {results!.favs.length > 0 && (
              <div className="gsearch-group">
                <div className="small muted">机会池（备注 / 标签）</div>
                <div className="list">
                  {results!.favs.map((f) => (
                    <div
                      key={f.id}
                      className="item row clickable-item"
                      onClick={() => {
                        onClose()
                        if (f.kind === 'site') goSite(f.key)
                        else goKeyword(f.key)
                      }}
                    >
                      <span className="grow ellipsis">
                        <b>{f.kind === 'site' ? f.key : `🔍 ${f.title}`}</b>
                        {f.note && <span className="muted"> · {f.note}</span>}
                      </span>
                      <button
                        className="small"
                        onClick={(e) => {
                          e.stopPropagation()
                          onClose()
                          goFavorites()
                        }}
                      >
                        机会池
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results!.keywords.length > 0 && (
              <div className="gsearch-group">
                <div className="small muted">关键词</div>
                <div className="list">
                  {results!.keywords.map((k) => (
                    <div
                      key={k.key}
                      className="item row clickable-item"
                      onClick={() => {
                        onClose()
                        goKeyword(k.key)
                      }}
                    >
                      <span className="grow ellipsis">🔍 <b>{k.display}</b></span>
                      <span className="small muted">Google {k.searchCount} · 工具 {k.toolCount ?? 0}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results!.sites.length > 0 && (
              <div className="gsearch-group">
                <div className="small muted">网站档案</div>
                <div className="list">
                  {results!.sites.map((w) => (
                    <div
                      key={w.domain}
                      className="item row clickable-item"
                      onClick={() => {
                        onClose()
                        goSite(w.domain)
                      }}
                    >
                      <span className="grow ellipsis">
                        <b>{w.domain}</b> <span className="muted">{w.homepageTitle || w.title}</span>
                      </span>
                      <span className="small muted">{fmtDate(w.lastSeen)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results!.pages.length > 0 && (
              <div className="gsearch-group">
                <div className="small muted">跨天历史访问内页</div>
                <div className="list">
                  {results!.pages.map((v) => (
                    <div key={v.id} className="item row">
                      <span className="small muted" style={{ width: 98 }}>{fmtDate(v.ts)}</span>
                      <a className="grow ellipsis" href={v.url} target="_blank" rel="noreferrer" title={v.url}>
                        <b>{v.domain}</b> · {v.title || v.url}
                      </a>
                      <button
                        className="small"
                        onClick={() => {
                          onClose()
                          goDay(startOfDay(v.ts))
                        }}
                      >
                        看当天
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
