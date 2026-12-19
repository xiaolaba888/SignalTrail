import { useMemo, useState } from 'react'
import { computeProgress, dailyTrends, startOfDay, weeklyTrends, type DailyTrend, type PeriodMetric } from '../lib/stats'
import type { Visit } from '../lib/types'
import type { AllData } from './data'

type RangeOption = 7 | 14 | 30 | 'all'
type ChartMode = 'total' | 'keywords' | 'sites'
type Granularity = 'day' | 'week'

const RANGES: [RangeOption, string][] = [
  [7, '近 7 天'],
  [14, '近 14 天'],
  [30, '近 30 天'],
  ['all', '全部历史'],
]

const CHART_MODES: [ChartMode, string][] = [
  ['total', '关键词 vs 网站（去重）'],
  ['keywords', '关键词拆解（Google vs 工具）'],
  ['sites', '网站拆解（访问 vs 工具分析）'],
]

function DeltaBadge({ m }: { m: PeriodMetric }) {
  if (m.previous === 0 && m.current === 0) return <span className="delta flat">持平</span>
  if (m.pct === null) return <span className="delta up">+{m.current} 新增</span>
  if (m.diff > 0) return <span className="delta up">↑ {m.pct}%（+{m.diff}）</span>
  if (m.diff < 0) return <span className="delta down">↓ {Math.abs(m.pct)}%（{m.diff}）</span>
  return <span className="delta flat">→ 持平</span>
}

function seriesOf(mode: ChartMode): {
  aLabel: string
  bLabel: string
  aColor: string
  bColor: string
  pickA: (t: DailyTrend) => number
  pickB: (t: DailyTrend) => number
} {
  if (mode === 'keywords') {
    return {
      aLabel: 'Google 搜索词',
      bLabel: '工具查词',
      aColor: 'var(--accent)',
      bColor: 'var(--star)',
      pickA: (t) => t.googleKeywords,
      pickB: (t) => t.toolKeywords,
    }
  }
  if (mode === 'sites') {
    return {
      aLabel: '访问网站',
      bLabel: '工具分析网站',
      aColor: 'var(--confirmed)',
      bColor: 'var(--accent)',
      pickA: (t) => t.visitedSites,
      pickB: (t) => t.toolSites,
    }
  }
  return {
    aLabel: '研究关键词',
    bLabel: '研究网站',
    aColor: 'var(--accent)',
    bColor: 'var(--confirmed)',
    pickA: (t) => t.totalKeywords,
    pickB: (t) => t.totalSites,
  }
}

function TrendChart({
  data,
  mode,
  goalValue,
  goalLabel,
  onSelectDay,
}: {
  data: DailyTrend[]
  mode: ChartMode
  goalValue?: number
  goalLabel?: string
  onSelectDay: (dayStart: number) => void
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const cfg = seriesOf(mode)

  const padL = 36
  const padR = 14
  const padT = 18
  const padB = 30
  // 超长历史跨度时动态拉宽 SVG 并启用横向滚动，避免柱子重叠
  const W = Math.max(920, padL + padR + data.length * 18)
  const H = 230
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const maxVal = Math.max(
    4,
    goalValue ?? 0,
    ...data.map((d) => Math.max(cfg.pickA(d), cfg.pickB(d))),
  )
  // 取 4 的倍数作为纵轴上限，确保 4 等分网格线均为精确整数且间距均匀
  const niceMax = Math.max(4, Math.ceil(maxVal / 4) * 4)
  const yOf = (v: number) => padT + plotH - (v / niceMax) * plotH

  const avgA = data.length ? data.reduce((s, d) => s + cfg.pickA(d), 0) / data.length : 0
  const avgB = data.length ? data.reduce((s, d) => s + cfg.pickB(d), 0) / data.length : 0

  const step = plotW / Math.max(1, data.length)
  const barW = Math.max(2, Math.min(18, step * 0.34))
  const gap = Math.max(1, Math.min(4, step * 0.08))
  const labelEvery = data.length <= 10 ? 1 : data.length <= 20 ? 2 : Math.max(3, Math.ceil(data.length / 10))

  const safeHover = hoverIdx !== null && hoverIdx < data.length ? hoverIdx : null
  const active = safeHover !== null ? data[safeHover] : data[data.length - 1]

  return (
    <div className="card">
      <div className="row trend-chart-head">
        <div className="legend small">
          <span><i className="swatch" style={{ background: cfg.aColor }} />{cfg.aLabel}（日均 {avgA.toFixed(1)}）</span>
          <span><i className="swatch" style={{ background: cfg.bColor }} />{cfg.bLabel}（日均 {avgB.toFixed(1)}）</span>
        </div>
        {active && (
          <div className="small muted trend-hover-info">
            <b>{active.date}</b>：关键词 {active.totalKeywords}（Google {active.googleKeywords} / 工具 {active.toolKeywords}）·
            网站 {active.totalSites}（访问 {active.visitedSites} / 工具 {active.toolSites} / 新发现 {active.newSites}）
          </div>
        )}
      </div>

      <div className="chart-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="trend-svg"
          style={W > 920 ? { minWidth: W } : undefined}
          role="img"
          aria-label="每日关键词与网站研究趋势图"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((r) => {
            const val = Math.round(niceMax * r)
            const y = yOf(val)
            return (
              <g key={r}>
                <line x1={padL} x2={W - padR} y1={y} y2={y} className="grid-line" />
                <text x={padL - 8} y={y + 4} textAnchor="end" className="axis-text">{val}</text>
              </g>
            )
          })}

          {avgA > 0 && (
            <line x1={padL} x2={W - padR} y1={yOf(avgA)} y2={yOf(avgA)} stroke={cfg.aColor} className="avg-line" />
          )}
          {avgB > 0 && (
            <line x1={padL} x2={W - padR} y1={yOf(avgB)} y2={yOf(avgB)} stroke={cfg.bColor} className="avg-line" />
          )}
          {goalValue && goalValue > 0 && (
            <g>
              <line x1={padL} x2={W - padR} y1={yOf(goalValue)} y2={yOf(goalValue)} className="goal-line" />
              {goalLabel && (
                <text x={W - padR - 4} y={yOf(goalValue) - 4} textAnchor="end" className="axis-text" style={{ fill: 'var(--star)' }}>
                  {goalLabel}
                </text>
              )}
            </g>
          )}

          {data.map((d, i) => {
            const cx = padL + i * step + step / 2
            const aVal = cfg.pickA(d)
            const bVal = cfg.pickB(d)
            const aH = (aVal / niceMax) * plotH
            const bH = (bVal / niceMax) * plotH
            const isHover = safeHover === i
            // 避免倒数第二个标签与最后一个日期标签紧挨重叠
            const showLabel = i === data.length - 1 || (i % labelEvery === 0 && data.length - 1 - i >= labelEvery)
            return (
              <g
                key={d.date}
                className="bar-group"
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                onClick={() => onSelectDay(d.dayStart)}
              >
                <rect
                  x={padL + i * step}
                  y={padT}
                  width={step}
                  height={plotH}
                  className={isHover ? 'bar-hit active' : 'bar-hit'}
                />
                <rect
                  x={cx - barW - gap / 2}
                  y={padT + plotH - aH}
                  width={barW}
                  height={Math.max(0, aH)}
                  rx={2}
                  fill={cfg.aColor}
                  opacity={safeHover === null || isHover ? 0.92 : 0.45}
                />
                <rect
                  x={cx + gap / 2}
                  y={padT + plotH - bH}
                  width={barW}
                  height={Math.max(0, bH)}
                  rx={2}
                  fill={cfg.bColor}
                  opacity={safeHover === null || isHover ? 0.92 : 0.45}
                />
                {showLabel && (
                  <text x={cx} y={H - 8} textAnchor="middle" className="axis-text">{d.label}</text>
                )}
              </g>
            )
          })}
        </svg>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        提示：悬停查看当天拆解，点击任意一天柱子可跳转查看当天概览；虚线为区间日均线。
      </div>
    </div>
  )
}

export function Trends({
  all,
  allVisits,
  goDay,
}: {
  all: AllData
  allVisits: Visit[]
  goDay: (dayStart: number) => void
}) {
  const [range, setRange] = useState<RangeOption>(14)
  const [mode, setMode] = useState<ChartMode>('total')
  const [granularity, setGranularity] = useState<Granularity>('day')
  const [onlyActive, setOnlyActive] = useState(true)

  const todayStart = startOfDay(Date.now())
  const trends = useMemo(() => dailyTrends(allVisits, all.websites, range, todayStart), [allVisits, all.websites, range, todayStart])
  const chartData = useMemo(() => (granularity === 'week' ? weeklyTrends(trends) : trends), [trends, granularity])
  const progressDays = range === 'all' ? 7 : range
  const progress = useMemo(
    () => computeProgress(allVisits, all.websites, progressDays, todayStart),
    [allVisits, all.websites, progressDays, todayStart],
  )

  const goalKw = all.settings.dailyGoalKeywords ?? 10
  const goalSites = all.settings.dailyGoalSites ?? 5
  const todayPoint = trends[trends.length - 1]
  const goalDaysHit = trends.filter((d) => d.totalKeywords >= goalKw && d.totalSites >= goalSites).length
  const chartGoal =
    granularity === 'day'
      ? mode === 'sites'
        ? { val: goalSites, label: `日目标 ${goalSites} 站` }
        : { val: goalKw, label: `日目标 ${goalKw} 词` }
      : undefined

  const tableRows = useMemo(() => {
    const rev = [...trends].reverse()
    return onlyActive ? rev.filter((d) => d.totalKeywords > 0 || d.totalSites > 0 || d.pageViews > 0) : rev
  }, [trends, onlyActive])

  const totalRangeKw = trends.reduce((s, d) => s + d.totalKeywords, 0)
  const totalRangeSites = trends.reduce((s, d) => s + d.totalSites, 0)
  const allActiveDays = trends.filter((d) => d.totalKeywords > 0 || d.totalSites > 0).length
  const totalToolKeywords = useMemo(() => all.keywords.filter((k) => (k.toolCount ?? 0) > 0).length, [all.keywords])
  const totalAnalyzedSites = useMemo(() => all.websites.filter((w) => (w.analyzedCount ?? 0) > 0).length, [all.websites])

  const verdict = (() => {
    const c = progress.combined
    const label = `近 ${progress.days} 天`
    if (c.current === 0 && c.previous === 0) return `${label}还没有研究记录，开始查几个关键词或分析几个网站吧。`
    if (c.pct === null) return `${label}共研究 ${progress.keywords.current} 个关键词、${progress.sites.current} 个网站，比前 ${progress.days} 天从零起步，状态很好！`
    if (c.diff > 0) return `有进步！${label}共研究 ${progress.keywords.current} 个关键词、${progress.sites.current} 个网站，综合产出较前 ${progress.days} 天提升 ${c.pct}%。`
    if (c.diff === 0) return `${label}研究节奏稳定：共 ${progress.keywords.current} 个关键词、${progress.sites.current} 个网站，与前 ${progress.days} 天持平。`
    return `${label}共研究 ${progress.keywords.current} 个关键词、${progress.sites.current} 个网站，较前 ${progress.days} 天回落 ${Math.abs(c.pct)}%，可以再加把劲。`
  })()

  const verdictTone = progress.combined.diff > 0 ? 'up' : progress.combined.diff < 0 ? 'down' : 'flat'

  return (
    <>
      <div className="toolbar">
        {RANGES.map(([val, label]) => (
          <button key={String(val)} className={range === val ? 'primary' : ''} onClick={() => setRange(val)}>
            {label}
          </button>
        ))}
        <span className="grow" />
        <span className="small muted">
          历史累计：{all.keywords.length} 个关键词 · {all.websites.length} 个网站
        </span>
      </div>

      <div className={`card progress-banner ${verdictTone}`}>
        <div className="row">
          <div className="grow">
            <div className="progress-title">{verdict}</div>
            <div className="small muted" style={{ marginTop: 4 }}>
              已连续研究 <b>{progress.streak}</b> 天 · 近 {progress.days} 天活跃 <b>{progress.activeDays}/{progress.days}</b> 天 ·
              日均 <b>{progress.avgKeywords}</b> 个关键词 / <b>{progress.avgSites}</b> 个网站 ·
              今日目标：关键词 <b>{todayPoint?.totalKeywords ?? 0}/{goalKw}</b>、网站 <b>{todayPoint?.totalSites ?? 0}/{goalSites}</b>
              （区间达标 <b>{goalDaysHit}</b> 天）
            </div>
          </div>
        </div>
      </div>

      <div className="stats" style={{ marginTop: 12 }}>
        {range === 'all' ? (
          <>
            <div className="card stat">
              <div className="num">{all.keywords.length}</div>
              <div className="lbl">历史去重关键词</div>
              <span className="small muted">按日累计 {totalRangeKw} 次</span>
            </div>
            <div className="card stat">
              <div className="num">{all.websites.length}</div>
              <div className="lbl">历史去重网站</div>
              <span className="small muted">按日累计 {totalRangeSites} 次</span>
            </div>
            <div className="card stat">
              <div className="num">{totalToolKeywords}</div>
              <div className="lbl">历史工具查词</div>
              <span className="small muted">去重独立关键词</span>
            </div>
            <div className="card stat">
              <div className="num">{totalAnalyzedSites}</div>
              <div className="lbl">历史工具分析</div>
              <span className="small muted">去重独立网站</span>
            </div>
            <div className="card stat">
              <div className="num">{progress.streak}</div>
              <div className="lbl">连续研究天数</div>
              <span className="small muted">历史活跃 {allActiveDays}/{trends.length} 天</span>
            </div>
          </>
        ) : (
          <>
            <div className="card stat">
              <div className="num">{progress.keywords.current}</div>
              <div className="lbl">近 {progress.days} 天关键词</div>
              <DeltaBadge m={progress.keywords} />
            </div>
            <div className="card stat">
              <div className="num">{progress.sites.current}</div>
              <div className="lbl">近 {progress.days} 天网站</div>
              <DeltaBadge m={progress.sites} />
            </div>
            <div className="card stat">
              <div className="num">{progress.toolKeywords.current}</div>
              <div className="lbl">近 {progress.days} 天工具查词</div>
              <DeltaBadge m={progress.toolKeywords} />
            </div>
            <div className="card stat">
              <div className="num">{progress.toolSites.current}</div>
              <div className="lbl">近 {progress.days} 天工具分析</div>
              <DeltaBadge m={progress.toolSites} />
            </div>
            <div className="card stat">
              <div className="num">{progress.streak}</div>
              <div className="lbl">连续研究天数</div>
              <span className="small muted">近 {progress.days} 天活跃 {progress.activeDays} 天</span>
            </div>
          </>
        )}
      </div>

      <div className="section">
        <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
          <h2 className="grow" style={{ margin: 0 }}>{granularity === 'week' ? '每周研究趋势' : '每日研究趋势'}</h2>
          <div className="row">
            <button className={granularity === 'day' ? 'primary' : ''} onClick={() => setGranularity('day')}>按天</button>
            <button className={granularity === 'week' ? 'primary' : ''} onClick={() => setGranularity('week')}>按周</button>
            {CHART_MODES.map(([val, label]) => (
              <button key={val} className={mode === val ? 'primary' : ''} onClick={() => setMode(val)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <TrendChart
          data={chartData}
          mode={mode}
          goalValue={chartGoal?.val}
          goalLabel={chartGoal?.label}
          onSelectDay={goDay}
        />
      </div>

      <div className="section">
        <div className="row" style={{ marginBottom: 10 }}>
          <h2 className="grow" style={{ margin: 0 }}>每日历史统计（{tableRows.length} 天）</h2>
          <label className="small muted row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} />
            仅显示有记录的日期
          </label>
        </div>
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>日期</th>
                <th className="num">总关键词</th>
                <th className="num">Google 搜索</th>
                <th className="num">工具查词</th>
                <th className="num">总网站</th>
                <th className="num">访问网站</th>
                <th className="num">工具分析</th>
                <th className="num">新发现</th>
                <th className="num">页面浏览</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((d) => (
                <tr key={d.date} className="clickable" onClick={() => goDay(d.dayStart)}>
                  <td><b>{d.date}</b></td>
                  <td className="num"><b>{d.totalKeywords}</b></td>
                  <td className="num">{d.googleKeywords || <span className="muted">—</span>}</td>
                  <td className="num">{d.toolKeywords || <span className="muted">—</span>}</td>
                  <td className="num"><b>{d.totalSites}</b></td>
                  <td className="num">{d.visitedSites || <span className="muted">—</span>}</td>
                  <td className="num">{d.toolSites || <span className="muted">—</span>}</td>
                  <td className="num">{d.newSites || <span className="muted">—</span>}</td>
                  <td className="num">{d.pageViews || <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {tableRows.length === 0 && <div className="empty">这个时间段内还没有研究记录。</div>}
        </div>
      </div>
    </>
  )
}
