/**
 * Google 结果页脚本：
 * 1. 右下角悬浮栏（Shadow DOM 隔离）：一键收藏关键词 + 快捷侦察跳转（Trends / Semrush / Reddit 痛点）。
 * 2. SERP 结果页去重高亮：自动给已看过/已分析/已收藏/已放弃的域名打轻量徽章，避免重复调研。
 */
import { send } from '../lib/messaging'
import { normalizeQuery } from '../lib/query'
import { keywordShortcuts } from '../lib/shortcuts'
import type { LookupStatusResult, OpportunityStatus } from '../lib/types'

const host = document.createElement('div')
host.id = 'signaltrail-root'
const shadow = host.attachShadow({ mode: 'open' })
shadow.innerHTML = `
<style>
  :host { all: initial; }
  .bar {
    position: fixed; right: 20px; bottom: 20px; z-index: 2147483647;
    display: flex; align-items: center; gap: 6px;
    font: 500 12px/1.3 system-ui, -apple-system, "Segoe UI", "PingFang SC", sans-serif;
  }
  button, a.quick {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 7px 11px; border-radius: 999px; cursor: pointer; text-decoration: none;
    font: inherit; border: 1px solid #d0d5dd; background: #fff; color: #1f2937;
    box-shadow: 0 2px 10px rgba(0,0,0,.12);
  }
  button.fav { max-width: 260px; padding: 7px 13px; font-size: 13px; }
  button:hover, a.quick:hover { border-color: #4f46e5; color: #4f46e5; }
  button.fav:hover { border-color: #f59e0b; color: #1f2937; }
  button.on { background: #fff7e6; border-color: #f59e0b; color: #92400e; }
  .star { font-size: 14px; }
  .q { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (prefers-color-scheme: dark) {
    button, a.quick { background: #1f2937; color: #e5e7eb; border-color: #374151; }
    button:hover, a.quick:hover { border-color: #8b8cf8; color: #a5b4fc; }
    button.on { background: #3b2a0a; color: #fcd34d; border-color: #b45309; }
  }
</style>
<div class="bar">
  <span class="quicks" style="display:inline-flex;gap:5px;"></span>
  <button type="button" class="fav" title="SignalTrail：收藏这个关键词">
    <span class="star">☆</span><span class="q"></span>
  </button>
</div>`
const btn = shadow.querySelector('button.fav')!
const star = shadow.querySelector('.star')!
const label = shadow.querySelector('.q')!
const quicks = shadow.querySelector('.quicks')!

let query = ''
let favorited = false

function render() {
  btn.classList.toggle('on', favorited)
  star.textContent = favorited ? '★' : '☆'
  label.textContent = favorited ? `已收藏「${query}」` : `收藏「${query}」`
  quicks.innerHTML = ''
  if (query) {
    // 右下角保留 3 个最高频侦察入口：Trends / Semrush / Reddit 痛点
    for (const item of keywordShortcuts(query).filter((x) => x.label !== 'Similarweb')) {
      const a = document.createElement('a')
      a.className = 'quick'
      a.href = item.url
      a.target = '_blank'
      a.rel = 'noreferrer'
      a.title = item.title
      a.textContent = item.label
      quicks.appendChild(a)
    }
  }
}

// ---------- SERP 结果页去重徽章 ----------

function ensureBadgeStyle() {
  if (document.getElementById('signaltrail-badge-style')) return
  const style = document.createElement('style')
  style.id = 'signaltrail-badge-style'
  style.textContent = `
    .st-seen-badge {
      display: inline-block; margin-left: 8px; padding: 1px 7px; border-radius: 999px;
      font: 600 11px/1.5 system-ui, -apple-system, "PingFang SC", sans-serif;
      vertical-align: middle; text-decoration: none; white-space: nowrap;
    }
    .st-seen-badge.seen { background: #eef2ff; color: #4338ca; border: 1px solid #c7d2fe; }
    .st-seen-badge.fav { background: #fff7e6; color: #b45309; border: 1px solid #fcd34d; }
    .st-seen-badge.ready { background: #ecfdf3; color: #067647; border: 1px solid #86efac; }
    .st-seen-badge.dropped { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
  `
  document.head.appendChild(style)
}

function badgeSpec(info: { visitCount: number; analyzedCount: number; favStatus?: OpportunityStatus }): { text: string; cls: string } | null {
  if (info.favStatus === 'dropped') return { text: '✗ 已放弃', cls: 'dropped' }
  if (info.favStatus === 'ready') return { text: '🚀 准备立项', cls: 'ready' }
  if (info.favStatus === 'candidate') return { text: '★ 候选', cls: 'fav' }
  if (info.favStatus === 'inbox') return { text: '★ 已收藏', cls: 'fav' }
  if (info.visitCount > 0) return { text: `已看 ${info.visitCount} 次`, cls: 'seen' }
  if (info.analyzedCount > 0) return { text: `已分析 ${info.analyzedCount} 次`, cls: 'seen' }
  return null
}

async function annotateSerpResults() {
  const root = document.querySelector('#search') ?? document.body
  const targets: { h3: HTMLElement; host: string }[] = []
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')) {
    const h3 = a.querySelector('h3')
    if (!h3 || h3.dataset.stChecked) continue
    let host = ''
    try {
      host = new URL(a.href).hostname.toLowerCase()
    } catch {
      continue
    }
    if (!host || host === location.hostname || host.endsWith('.google.com')) continue
    h3.dataset.stChecked = '1'
    targets.push({ h3, host })
  }
  if (!targets.length) return
  try {
    const res = await send<LookupStatusResult>({
      type: 'lookup-status',
      domains: [...new Set(targets.map((t) => t.host))],
    })
    ensureBadgeStyle()
    for (const { h3, host } of targets) {
      const info = res.domains[host]
      if (!info) continue
      const spec = badgeSpec(info)
      if (!spec) continue
      const span = document.createElement('span')
      span.className = `st-seen-badge ${spec.cls}`
      span.textContent = spec.text
      h3.appendChild(span)
    }
  } catch {
    /* 扩展重载后旧页面忽略 */
  }
}

function currentQuery(): string {
  return new URLSearchParams(location.search).get('q')?.trim() ?? ''
}

async function sync() {
  const q = currentQuery()
  if (!q) {
    host.remove()
    return
  }
  if (!host.isConnected) document.documentElement.appendChild(host)
  if (q === query) return
  query = q
  try {
    favorited = !!(await send({ type: 'is-favorite', id: `keyword:${normalizeQuery(q)}` }))
  } catch {
    favorited = false
  }
  render()
  void annotateSerpResults()
}

btn.addEventListener('click', async () => {
  try {
    if (favorited) {
      await send({ type: 'unfavorite', id: `keyword:${normalizeQuery(query)}` })
      favorited = false
    } else {
      await send({ type: 'favorite-keyword', query, url: location.href })
      favorited = true
    }
    render()
  } catch (e) {
    label.textContent = `出错：${e instanceof Error ? e.message : e}`
  }
})

void sync()
// 后退时页面从 bfcache 恢复，收藏状态可能已在弹窗里改过，重新查询
window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    query = ''
    void sync()
  }
})
// Google 有时用 history API 切换搜索词，不触发整页刷新
let lastHref = location.href
setInterval(() => {
  if (location.href !== lastHref) {
    lastHref = location.href
    void sync()
  }
}, 1000)
