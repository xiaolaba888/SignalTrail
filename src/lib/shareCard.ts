import { formatDay, formatDwell, formatShortDay, type DailyTrend } from './stats'

export type ShareTheme = 'dark' | 'light'

export interface ShareCardData {
  dayStart: number
  totalKeywords: number
  googleKeywords: number
  toolKeywords: number
  totalSites: number
  visitedSites: number
  toolSites: number
  newSites: number
  pageViews: number
  dwellMs: number
  streak: number
  recent7: DailyTrend[]
  slogan: string
  theme: ShareTheme
}

export function defaultSlogan(d: Pick<ShareCardData, 'totalKeywords' | 'totalSites' | 'streak'>): string {
  const total = d.totalKeywords + d.totalSites
  if (total === 0) return '新的一天开始了，去发现下一个好词和好站！'
  if (d.streak >= 7) return `已连续坚持调研 ${d.streak} 天，复利正在悄悄发生！`
  if (total >= 20) return '今天火力全开，又向下一个爆款产品迈进了一步！'
  return '日拱一卒，功不唐捐——持续调研，稳步进步！'
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/**
 * 在 Canvas 上绘制 2x 高清打卡分享卡片（880x520 逻辑尺寸，输出 1760x1040 锐利 PNG）。
 * 隐私友好：只展示汇总战绩、连续天数与近 7 天趋势柱，不暴露具体关键词和域名。
 */
export function renderShareCard(canvas: HTMLCanvasElement, data: ShareCardData): void {
  const W = 880
  const H = 520
  const dpr = 2
  canvas.width = W * dpr
  canvas.height = H * dpr
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(dpr, dpr)

  const dark = data.theme === 'dark'
  const fontBase = 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'

  // 1. 背景渐变
  const bg = ctx.createLinearGradient(0, 0, W, H)
  if (dark) {
    bg.addColorStop(0, '#0f172a')
    bg.addColorStop(0.55, '#171a38')
    bg.addColorStop(1, '#1e1b4b')
  } else {
    bg.addColorStop(0, '#f8fafc')
    bg.addColorStop(1, '#eef2ff')
  }
  roundRect(ctx, 0, 0, W, H, 24)
  ctx.fillStyle = bg
  ctx.fill()

  // 装饰光晕
  const glow = ctx.createRadialGradient(W - 120, 70, 10, W - 120, 70, 260)
  glow.addColorStop(0, dark ? 'rgba(99, 102, 241, 0.28)' : 'rgba(79, 70, 229, 0.10)')
  glow.addColorStop(1, 'rgba(99, 102, 241, 0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  // 外边框
  roundRect(ctx, 1, 1, W - 2, H - 2, 23)
  ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(79, 70, 229, 0.14)'
  ctx.lineWidth = 1.5
  ctx.stroke()

  const textMain = dark ? '#f8fafc' : '#0f172a'
  const textSub = dark ? '#94a3b8' : '#64748b'
  const cardBg = dark ? 'rgba(30, 41, 59, 0.65)' : 'rgba(255, 255, 255, 0.92)'
  const cardBorder = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(203, 213, 225, 0.7)'
  const accent = dark ? '#818cf8' : '#4f46e5'
  const green = dark ? '#4ade80' : '#059669'
  const amber = dark ? '#fbbf24' : '#d97706'

  // 2. 顶部品牌 + 日期 + 连续打卡胶囊
  ctx.fillStyle = accent
  roundRect(ctx, 44, 38, 14, 14, 7)
  ctx.fill()

  ctx.fillStyle = textMain
  ctx.font = `700 22px ${fontBase}`
  ctx.fillText('SignalTrail 寻迹', 68, 52)

  ctx.fillStyle = textSub
  ctx.font = `500 14px ${fontBase}`
  ctx.fillText('每日出海调研打卡', 246, 51)

  // 右侧胶囊：日期 + 连续天数
  const dateText = formatDay(data.dayStart)
  const pillText = data.streak > 0 ? `${dateText}  ·  🔥 连续 ${data.streak} 天` : dateText
  ctx.font = `600 14px ${fontBase}`
  const pillW = ctx.measureText(pillText).width + 28
  roundRect(ctx, W - 44 - pillW, 30, pillW, 32, 16)
  ctx.fillStyle = dark ? 'rgba(99, 102, 241, 0.22)' : 'rgba(79, 70, 229, 0.10)'
  ctx.fill()
  ctx.fillStyle = dark ? '#c7d2fe' : '#4338ca'
  ctx.fillText(pillText, W - 44 - pillW + 14, 51)

  // 3. 打卡激励语
  ctx.fillStyle = textMain
  ctx.font = `600 24px ${fontBase}`
  const slogan = data.slogan.trim() || defaultSlogan(data)
  ctx.fillText(slogan.slice(0, 34), 44, 108)

  // 4. 核心 4 张战绩卡片
  const cards = [
    {
      num: String(data.totalKeywords),
      label: '研究关键词',
      sub: `Google ${data.googleKeywords} · 工具 ${data.toolKeywords}`,
      color: accent,
    },
    {
      num: String(data.totalSites),
      label: '研究网站',
      sub: `访问 ${data.visitedSites} · 工具分析 ${data.toolSites}`,
      color: green,
    },
    {
      num: String(data.newSites),
      label: '新发现网站',
      sub: `页面浏览 ${data.pageViews} 次`,
      color: amber,
    },
    {
      num: data.dwellMs >= 60_000 ? formatDwell(data.dwellMs) : `${data.pageViews} 页`,
      label: data.dwellMs >= 60_000 ? '专注研究时长' : '页面浏览量',
      sub: data.dwellMs >= 60_000 ? '单页上限 30 分钟' : '持续深挖中',
      color: dark ? '#38bdf8' : '#0284c7',
    },
  ]

  const gap = 16
  const cardW = (W - 88 - gap * 3) / 4
  const cardY = 136
  const cardH = 148

  cards.forEach((c, idx) => {
    const x = 44 + idx * (cardW + gap)
    roundRect(ctx, x, cardY, cardW, cardH, 16)
    ctx.fillStyle = cardBg
    ctx.fill()
    ctx.strokeStyle = cardBorder
    ctx.lineWidth = 1
    ctx.stroke()

    // 顶部细色条
    roundRect(ctx, x + 18, cardY + 18, 28, 4, 2)
    ctx.fillStyle = c.color
    ctx.fill()

    ctx.fillStyle = textMain
    ctx.font = `700 36px ${fontBase}`
    ctx.fillText(c.num, x + 18, cardY + 76)

    ctx.fillStyle = textMain
    ctx.font = `600 15px ${fontBase}`
    ctx.fillText(c.label, x + 18, cardY + 106)

    ctx.fillStyle = textSub
    ctx.font = `400 12.5px ${fontBase}`
    ctx.fillText(c.sub, x + 18, cardY + 128)
  })

  // 5. 底部近 7 天趋势小柱图区域
  const chartX = 44
  const chartY = 308
  const chartW = W - 88
  const chartH = 144
  roundRect(ctx, chartX, chartY, chartW, chartH, 16)
  ctx.fillStyle = cardBg
  ctx.fill()
  ctx.strokeStyle = cardBorder
  ctx.lineWidth = 1
  ctx.stroke()

  ctx.fillStyle = textSub
  ctx.font = `600 13px ${fontBase}`
  ctx.fillText('近 7 天研究节奏（关键词 + 网站）', chartX + 20, chartY + 28)

  const recent = data.recent7.slice(-7)
  const totals = recent.map((d) => d.totalKeywords + d.totalSites)
  const maxBar = Math.max(4, ...totals)
  const plotX = chartX + 24
  const plotW = chartW - 48
  const plotBottom = chartY + chartH - 28
  const plotMaxH = 68
  const step = plotW / Math.max(1, recent.length)
  const barW = Math.min(34, step * 0.42)

  recent.forEach((d, i) => {
    const val = totals[i]
    const h = Math.max(val > 0 ? 6 : 2, (val / maxBar) * plotMaxH)
    const cx = plotX + i * step + step / 2
    const isTarget = d.dayStart === data.dayStart

    roundRect(ctx, cx - barW / 2, plotBottom - h, barW, h, 6)
    ctx.fillStyle = isTarget ? accent : dark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(148, 163, 184, 0.45)'
    ctx.fill()

    // 柱顶数字
    if (val > 0) {
      ctx.fillStyle = isTarget ? textMain : textSub
      ctx.font = `${isTarget ? 700 : 500} 12px ${fontBase}`
      ctx.textAlign = 'center'
      ctx.fillText(String(val), cx, plotBottom - h - 6)
    }

    // 日期标签
    ctx.fillStyle = isTarget ? accent : textSub
    ctx.font = `${isTarget ? 700 : 500} 12px ${fontBase}`
    ctx.textAlign = 'center'
    ctx.fillText(isTarget ? '今天' : formatShortDay(d.dayStart), cx, plotBottom + 18)
  })
  ctx.textAlign = 'left'

  // 6. 底部水印
  ctx.fillStyle = textSub
  ctx.font = `500 13px ${fontBase}`
  ctx.fillText('仅展示汇总数据，已自动隐藏具体关键词与竞品域名', 44, H - 24)
  ctx.textAlign = 'right'
  ctx.fillText('SignalTrail · Follow every discovery', W - 44, H - 24)
  ctx.textAlign = 'left'
}
