/**
 * 研究工具（sim.3ue / Similarweb / sem.3ue / Semrush）页面上的交互上下文。
 *
 * 1. Similarweb 关键词列表点击某行域名时：读取同一行的关键词，发 `tool-row-click` 给后台。
 * 2. Semrush / Similarweb 列表里复制关键词（Ctrl+C / 右键复制 / 点复制按钮）或右键选中去 Google 搜索时：
 *    读取关键词文本，发 `tool-keyword-copy` 给后台，以便后续新标签 Google 搜索自动关联回当前种子词或分析网站。
 *
 * 只读取被点击/复制的那一行或选中文字，不读整页内容。不要引用 src/lib/url.ts（会带上 tldts）。
 */
import { send } from '../lib/messaging'
import type { LookupStatusResult, OpportunityStatus } from '../lib/types'

/** 在页面控制台（F12）里输出，方便在真实页面上排查行关键词是否读到 */
function debug(...args: unknown[]): void {
  console.info('[SignalTrail]', ...args)
}

const DOMAIN_RE = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/?$/i

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** 从链接里取域名：Similarweb 带 key=，Semrush 站内网站分析带 q=，外链直接指向目标网站 */
function domainFromLink(a: HTMLAnchorElement): string | undefined {
  const href = a.getAttribute('href') ?? ''
  if (!href || href.startsWith('javascript:')) return undefined
  const key = /[?&]key=([^&#]+)/.exec(href)
  if (key) {
    const d = decodeURIComponent(key[1]).split(',')[0].trim().toLowerCase()
    return DOMAIN_RE.test(d) ? d.replace(/^www\./, '') : undefined
  }
  if (href.startsWith('#')) return undefined
  try {
    const u = new URL(href, location.href)
    const host = u.hostname.toLowerCase()
    // Semrush 站内网站分析链接（如自然排名列表里的 URL 概览链接）
    if (
      (host === location.hostname || host.endsWith('.semrush.com')) &&
      /^\/analytics\/(overview|organic|toppages|backlinks|refdomains|traffic)/.test(u.pathname)
    ) {
      const q = u.searchParams.get('q')
      if (q) {
        const inner = /^https?:\/\//i.test(q) ? new URL(q).hostname : q.split('/')[0]
        const clean = inner.trim().toLowerCase().replace(/^www\./, '')
        if (DOMAIN_RE.test(clean)) return clean
      }
    }
    // 指向外部网站的外链（排除工具自身及其官方主域）
    const isToolHost =
      host === location.hostname ||
      host.endsWith('.3ue.co') ||
      host.endsWith('.semrush.com') ||
      host === 'semrush.com' ||
      host.endsWith('.similarweb.com') ||
      host === 'similarweb.com'
    if (!isToolHost && (u.protocol === 'http:' || u.protocol === 'https:')) {
      return host.replace(/^www\./, '')
    }
  } catch {
    /* 忽略 */
  }
  return undefined
}

/** 被点击的是不是一个网站（领先者列、网站列） */
function clickedDomain(target: Element, cell: Element): string | undefined {
  const a = target.closest('a')
  if (a && cell.contains(a)) {
    const d = domainFromLink(a)
    if (d) return d
  }
  // 后备：单元格里的网站文字
  const m = DOMAIN_RE.exec(textOf(cell.querySelector('.core-website-cell--text-container') ?? cell))
  return m ? m[1].toLowerCase().replace(/^www\./, '') : undefined
}

/** Similarweb 列式表格：同一张表、同一行号的 keyword 列 */
function keywordFromColumnTable(cell: Element): string | undefined {
  const row = cell.getAttribute('data-table-row')
  if (row === null) return undefined
  // 关键词列可能是冻结在左侧的单独容器（与领先者列不在同一个表格容器里），
  // 所以从被点单元格向上逐层找，取离它最近的、包含同一行号关键词单元格的祖先
  // 不同页面关键词列的列键可能不同，后备：同一行号里带 .search-keyword 的单元格
  const r = CSS.escape(row)
  const selectors = [
    `[data-table-row="${r}"][data-automation-column-key="keyword"]`,
    `[data-table-row="${r}"][data-automation-column-key*="eyword" i]`,
    `[data-table-row="${r}"]:has(.search-keyword)`,
  ]
  let kwCell: Element | null = null
  for (let el = cell.parentElement; el && !kwCell; el = el.parentElement) {
    for (const s of selectors) {
      kwCell = el.querySelector(s)
      if (kwCell) break
    }
  }
  if (!kwCell) {
    debug('没找到同一行的关键词单元格', { row, column: cell.getAttribute('data-automation-column-key') })
    return undefined
  }
  return textOf(kwCell.querySelector('.search-keyword, .swTable-content') ?? kwCell) || undefined
}

/** 普通 <tr> / [role="row"] 表格（含 Semrush）：同一行里提取关键词 */
function keywordFromRow(row: Element, domain?: string): string | undefined {
  // Semrush 关键词魔法工具 / 自然排名里的关键词链接
  const semLink = row.querySelector('a.sm-cell-phrase__link, a[href*="/analytics/keywordoverview/"]')
  if (semLink) {
    const t = textOf(semLink)
    if (t && t.length <= 120) return t
  }
  for (const c of row.querySelectorAll('a, [role="gridcell"], td')) {
    const t = textOf(c)
    if (!t || t.length > 120) continue
    if (DOMAIN_RE.test(t) || (domain && t.toLowerCase().includes(domain))) continue
    if (!/[a-z一-鿿]/i.test(t)) continue
    if (/^(info|nav|com|trans|local|i|n|c|t|ic|in|cn)$/i.test(t)) continue
    return t
  }
  return undefined
}

/** 清理并验证像关键词的文本（过滤纯数字、URL、过长段落） */
function cleanKeywordText(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const t = raw.replace(/\s+/g, ' ').trim()
  if (!t || t.length > 120) return undefined
  if (/^https?:\/\//i.test(t) || DOMAIN_RE.test(t)) return undefined
  if (!/[a-z一-鿿]/i.test(t)) return undefined
  return t
}

function reportCopiedKeyword(raw: string | undefined, source: string): void {
  const keyword = cleanKeywordText(raw)
  if (!keyword) return
  debug(`捕获关键词(${source})`, { keyword })
  void send({ type: 'tool-keyword-copy', keyword }).catch((err) => debug('发送失败（扩展刷新后需刷新本页）', err))
}

/** 从事件目标所在行/单元格读取关键词（点击复制按钮或选中行内文字时用） */
function keywordNearTarget(target: Element | null): string | undefined {
  if (!target) return undefined
  const cell = target.closest('[data-table-row]')
  if (cell) {
    if (cell.getAttribute('data-automation-column-key') === 'keyword') {
      return textOf(cell.querySelector('.search-keyword, .swTable-content') ?? cell) || undefined
    }
    return keywordFromColumnTable(cell)
  }
  const row = target.closest('tr, [role="row"]')
  if (row) return keywordFromRow(row)
  return undefined
}

document.addEventListener(
  'click',
  (e) => {
    const target = e.target instanceof Element ? e.target : null
    if (!target) return

    // 点击复制按钮（如表格行里的“复制”图标）：记录同一行的关键词
    const btn = target.closest('button, [role="button"]')
    if (btn) {
      const label = `${btn.getAttribute('aria-label') ?? ''} ${btn.getAttribute('title') ?? ''} ${btn.textContent ?? ''}`.toLowerCase()
      if (label.includes('copy') || label.includes('复制')) {
        const kw = keywordNearTarget(btn)
        if (kw) reportCopiedKeyword(kw, 'copy-btn')
      }
    }

    let keyword: string | undefined
    let domain: string | undefined

    const cell = target.closest('[data-table-row]')
    if (cell) {
      // 点的就是关键词那一列：交给网址识别（关键词链接本身带 keyword=），这里不处理
      if (cell.getAttribute('data-automation-column-key') === 'keyword') return
      domain = clickedDomain(target, cell)
      if (domain) keyword = keywordFromColumnTable(cell)
    } else {
      const row = target.closest('tr, [role="row"]')
      if (!row) return
      domain = clickedDomain(target, row)
      if (domain) keyword = keywordFromRow(row, domain)
    }

    if (!domain || !keyword) {
      if (domain) debug('点了网站但没读到行关键词', { domain })
      return
    }
    debug('行点击', { keyword, domain })
    void send({ type: 'tool-row-click', keyword, domain }).catch((err) => debug('发送失败（扩展刷新后需刷新本页）', err))
  },
  // 捕获阶段：页面自己的路由处理器可能阻止冒泡
  true,
)

// 捕获 Ctrl+C / 右键复制 / 页面复制触发的 copy 事件
document.addEventListener(
  'copy',
  (e) => {
    const sel = window.getSelection()?.toString()
    if (cleanKeywordText(sel)) {
      reportCopiedKeyword(sel, 'copy')
      return
    }
    const target = e.target instanceof Element ? e.target : null
    const kw = keywordNearTarget(target)
    if (kw) reportCopiedKeyword(kw, 'copy-row')
  },
  true,
)

// 捕获右键菜单（例如选中关键词后直接点 Chrome 右键「使用 Google 搜索 …」）
document.addEventListener(
  'contextmenu',
  (e) => {
    const sel = window.getSelection()?.toString()
    if (cleanKeywordText(sel)) {
      reportCopiedKeyword(sel, 'contextmenu')
      return
    }
    const target = e.target instanceof Element ? e.target : null
    const kwLink = target?.closest('a.sm-cell-phrase__link, .search-keyword')
    if (kwLink) reportCopiedKeyword(textOf(kwLink), 'contextmenu-link')
  },
  true,
)

// ---------- 工具列表内「已研究 / 已收藏 / 已放弃」去重徽章 ----------

function ensureToolBadgeStyle() {
  if (document.getElementById('signaltrail-tool-badge-style')) return
  const style = document.createElement('style')
  style.id = 'signaltrail-tool-badge-style'
  style.textContent = `
    .st-seen-badge {
      display: inline-block; margin-left: 5px; padding: 0 5px; border-radius: 999px;
      font: 600 10px/1.55 system-ui, -apple-system, "PingFang SC", sans-serif;
      vertical-align: middle; white-space: nowrap;
    }
    .st-seen-badge.seen { background: #eef2ff; color: #4338ca; border: 1px solid #c7d2fe; }
    .st-seen-badge.fav { background: #fff7e6; color: #b45309; border: 1px solid #fcd34d; }
    .st-seen-badge.ready { background: #ecfdf3; color: #067647; border: 1px solid #86efac; }
    .st-seen-badge.dropped { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
  `
  document.head.appendChild(style)
}

function favBadge(status: OpportunityStatus | undefined): { text: string; cls: string } | null {
  if (status === 'dropped') return { text: '✗ 放弃', cls: 'dropped' }
  if (status === 'ready') return { text: '🚀 立项', cls: 'ready' }
  if (status === 'candidate') return { text: '★ 候选', cls: 'fav' }
  if (status === 'inbox') return { text: '★ 收藏', cls: 'fav' }
  return null
}

let scanTimer: number | undefined
function scheduleAnnotateToolTable() {
  if (scanTimer !== undefined) window.clearTimeout(scanTimer)
  scanTimer = window.setTimeout(() => {
    scanTimer = undefined
    void annotateToolTable()
  }, 600)
}

async function annotateToolTable() {
  const kwEls: { el: HTMLElement; text: string }[] = []
  const siteEls: { el: HTMLElement; domain: string }[] = []
  const isSidebarNav = (el: Element) => Boolean(el.closest('.snav-sidebar-list-item__link, nav, [role="navigation"]'))

  // 1. Semrush & Similarweb 表格里的关键词节点（兼容无尾斜杠 /analytics/keywordoverview?q= 与新版 website-keyword-v2 的 .search-keyword a.swTable-content）
  for (const el of document.querySelectorAll<HTMLElement>(
    'a.sm-cell-phrase__link, a[href*="/analytics/keywordoverview"], a[href*="/analytics/keywordmagic"], .search-keyword a.swTable-content, .search-keyword, a.swTable-content[href*="keyword="]',
  )) {
    if (el.dataset.stChecked || isSidebarNav(el)) continue
    // 若同时匹配了 .search-keyword 容器和内部的 a.swTable-content，只标记内部链接避免重复打标
    if (el.classList.contains('search-keyword') && el.querySelector('a.swTable-content')) continue
    el.dataset.stChecked = '1'
    // Semrush 链接若不带 q=/phrase=/keyword= 参数（如侧栏/工具入口链接），跳过
    if (el instanceof HTMLAnchorElement) {
      const href = el.getAttribute('href') ?? ''
      if (href.includes('/analytics/keyword') && !/[?&](?:q|phrase|keyword)=/i.test(href)) continue
    }
    const t = cleanKeywordText(textOf(el))
    if (t) kwEls.push({ el, text: t })
  }

  // 2. Similarweb & Semrush 表格里的网站/域名节点（旧版领先者列 + 新版 website-keyword-v2 / landing-pages-v2 + Semrush 域名列表）
  for (const el of document.querySelectorAll<HTMLElement>(
    '.core-website-cell--text-container, a.swTable-content[href*="key="], a[href*="/analytics/overview"], a[href*="/analytics/organic/overview"], a[href*="/analytics/backlinks/overview"]',
  )) {
    if (el.dataset.stChecked || isSidebarNav(el)) continue
    el.dataset.stChecked = '1'
    let domain: string | undefined
    if (el instanceof HTMLAnchorElement) {
      domain = domainFromLink(el)
    }
    if (!domain) {
      const m = DOMAIN_RE.exec(textOf(el))
      if (m) domain = m[1].toLowerCase().replace(/^www\./, '')
    }
    if (domain) siteEls.push({ el, domain })
  }

  if (!kwEls.length && !siteEls.length) return
  try {
    const res = await send<LookupStatusResult>({
      type: 'lookup-status',
      keywords: [...new Set(kwEls.map((x) => x.text))],
      domains: [...new Set(siteEls.map((x) => x.domain))],
    })
    ensureToolBadgeStyle()

    for (const { el, text } of kwEls) {
      const info = res.keywords[text]
      if (!info) continue
      const spec =
        favBadge(info.favStatus) ??
        (info.searchCount + info.toolCount > 0 ? { text: `已查 ${info.searchCount + info.toolCount}`, cls: 'seen' } : null)
      if (!spec) continue
      const span = document.createElement('span')
      span.className = `st-seen-badge ${spec.cls}`
      span.textContent = spec.text
      el.insertAdjacentElement('afterend', span)
    }

    for (const { el, domain } of siteEls) {
      const info = res.domains[domain]
      if (!info) continue
      const spec =
        favBadge(info.favStatus) ??
        (info.visitCount > 0
          ? { text: `已看 ${info.visitCount}`, cls: 'seen' }
          : info.analyzedCount > 0
            ? { text: `已分析 ${info.analyzedCount}`, cls: 'seen' }
            : null)
      if (!spec) continue
      const span = document.createElement('span')
      span.className = `st-seen-badge ${spec.cls}`
      span.textContent = spec.text
      el.insertAdjacentElement('afterend', span)
    }
  } catch {
    /* 扩展重载后旧页面忽略 */
  }
}

const mo = new MutationObserver((records) => {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n instanceof Element && !n.classList.contains('st-seen-badge')) {
        scheduleAnnotateToolTable()
        return
      }
    }
  }
})
if (document.body) {
  mo.observe(document.body, { childList: true, subtree: true })
  scheduleAnnotateToolTable()
}
