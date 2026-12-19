import { useEffect, useMemo, useRef, useState } from 'react'
import { defaultSlogan, renderShareCard, type ShareCardData, type ShareTheme } from '../lib/shareCard'
import { dailyTrends, formatDay, nextDay, researchDwellMs, researchStreak } from '../lib/stats'
import type { Visit } from '../lib/types'
import type { AllData } from './data'

export function ShareCardModal({
  open,
  onClose,
  all,
  allVisits,
  dayStart,
}: {
  open: boolean
  onClose: () => void
  all: AllData
  allVisits: Visit[] | null
  dayStart: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [theme, setTheme] = useState<ShareTheme>('dark')
  const [slogan, setSlogan] = useState('')
  const [statusTip, setStatusTip] = useState('')

  const cardData = useMemo<ShareCardData | null>(() => {
    if (!allVisits) return null
    const recent7 = dailyTrends(allVisits, all.websites, 7, dayStart)
    const target = recent7[recent7.length - 1]
    const dayEnd = nextDay(dayStart)
    const dayVisits = allVisits.filter((v) => v.ts >= dayStart && v.ts < dayEnd)
    const streak = researchStreak(allVisits, dayStart)
    const base = {
      dayStart,
      totalKeywords: target?.totalKeywords ?? 0,
      googleKeywords: target?.googleKeywords ?? 0,
      toolKeywords: target?.toolKeywords ?? 0,
      totalSites: target?.totalSites ?? 0,
      visitedSites: target?.visitedSites ?? 0,
      toolSites: target?.toolSites ?? 0,
      newSites: target?.newSites ?? 0,
      pageViews: target?.pageViews ?? 0,
      dwellMs: researchDwellMs(dayVisits, all.websites, all.favorites, allVisits),
      streak,
      recent7,
      theme,
      slogan: '',
    }
    return { ...base, slogan: slogan || defaultSlogan(base) }
  }, [allVisits, all.websites, all.favorites, dayStart, theme, slogan])

  useEffect(() => {
    if (!open) return
    setStatusTip('')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  useEffect(() => {
    if (!open || !cardData || !canvasRef.current) return
    renderShareCard(canvasRef.current, cardData)
  }, [open, cardData])

  if (!open) return null

  const copyImage = async () => {
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('图片生成失败')
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      setStatusTip('✓ 已复制图片，直接去微信群 / 推特 Ctrl+V 即可发送！')
    } catch {
      setStatusTip('当前环境不支持直接复制图片，请点「下载 PNG」保存后发送')
    }
  }

  const downloadImage = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const a = document.createElement('a')
    a.href = canvas.toDataURL('image/png')
    a.download = `signaltrail-checkin-${formatDay(dayStart)}.png`
    a.click()
    setStatusTip(`✓ 已下载 signaltrail-checkin-${formatDay(dayStart)}.png`)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 12 }}>
          <b className="grow">🎴 今日出海调研打卡卡片</b>
          <button className={theme === 'dark' ? 'primary small' : 'small'} onClick={() => setTheme('dark')}>深色极客</button>
          <button className={theme === 'light' ? 'primary small' : 'small'} onClick={() => setTheme('light')}>简约浅色</button>
          <button className="small" onClick={onClose}>关闭</button>
        </div>

        <div className="row" style={{ marginBottom: 12 }}>
          <input
            className="grow small"
            placeholder="自定义一句打卡激励语（留空自动生成）"
            value={slogan}
            maxLength={34}
            onChange={(e) => setSlogan(e.target.value)}
          />
          {slogan && <button className="small" onClick={() => setSlogan('')}>恢复默认</button>}
        </div>

        {!cardData ? (
          <div className="empty">正在生成打卡卡片…</div>
        ) : (
          <div style={{ textAlign: 'center' }}>
            <canvas
              ref={canvasRef}
              style={{ width: '100%', maxWidth: 760, height: 'auto', borderRadius: 16, display: 'block', margin: '0 auto' }}
            />
          </div>
        )}

        <div className="row" style={{ marginTop: 14, flexWrap: 'wrap' }}>
          <button className="primary" disabled={!cardData} onClick={() => void copyImage()}>
            📋 复制图片（直接粘贴到群里）
          </button>
          <button disabled={!cardData} onClick={downloadImage}>
            ⬇ 下载 PNG 图片
          </button>
          {statusTip && <span className="small" style={{ color: 'var(--confirmed)' }}>{statusTip}</span>}
        </div>
      </div>
    </div>
  )
}
