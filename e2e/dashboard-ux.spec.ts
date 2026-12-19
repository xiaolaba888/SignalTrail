import { expect, test } from '@playwright/test'
import { launchExtension, type ExtensionEnv } from './fixtures/browser'

let env: ExtensionEnv

test.beforeAll(async () => {
  env = await launchExtension()
})

test.afterAll(async () => {
  await env.close()
})

test('用户视角全流程试用看板：概览 / 关键词搜索收起旧详情 / 网站过滤排除 / 时间线 / 趋势 / 全局搜索 / 设置返回', async () => {
  const page = env.dbPage
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  // 注入跨天模拟数据（今天 + 昨天）
  const now = Date.now()
  const yesterday = now - 24 * 60 * 60_000
  await page.evaluate(
    async ({ now, yesterday }) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('signaltrail', 1)
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction(['visits', 'websites', 'keywords', 'favorites'], 'readwrite')
          const visits = tx.objectStore('visits')
          const websites = tx.objectStore('websites')
          const keywords = tx.objectStore('keywords')
          const favorites = tx.objectStore('favorites')

          visits.add({ url: 'https://www.google.com/search?q=ai+video', normUrl: 'https://www.google.com/search?q=ai+video', domain: 'google.com', hostname: 'www.google.com', title: 'ai video - Google', ts: yesterday, tabId: 1, transition: 'typed', transitionQualifiers: [], query: 'ai video', viaConfidence: 'none' })
          visits.add({ url: 'https://kling.ai/', normUrl: 'https://kling.ai/', domain: 'kling.ai', hostname: 'kling.ai', title: 'Kling AI Pricing', ts: yesterday + 1000, dwellMs: 180_000, tabId: 1, transition: 'link', transitionQualifiers: [], viaQuery: 'ai video', viaConfidence: 'confirmed' })
          visits.add({ url: 'https://www.google.com/search?q=ai+video', normUrl: 'https://www.google.com/search?q=ai+video', domain: 'google.com', hostname: 'www.google.com', title: 'ai video - Google', ts: now - 60_000, tabId: 2, transition: 'typed', transitionQualifiers: [], query: 'ai video', viaConfidence: 'none' })
          visits.add({ url: 'https://invideo.io/', normUrl: 'https://invideo.io/', domain: 'invideo.io', hostname: 'invideo.io', title: 'Invideo AI Studio', ts: now - 50_000, dwellMs: 300_000, tabId: 2, transition: 'link', transitionQualifiers: [], viaQuery: 'ai video', viaConfidence: 'confirmed' })
          visits.add({ url: 'https://chatgpt.com/', normUrl: 'https://chatgpt.com/', domain: 'chatgpt.com', hostname: 'chatgpt.com', title: 'ChatGPT', ts: now - 40_000, dwellMs: 60_000, tabId: 3, transition: 'typed', transitionQualifiers: [], viaConfidence: 'none' })
          visits.add({ url: 'https://sem.3ue.co/analytics/keywordmagic/?q=moss+image', normUrl: 'https://sem.3ue.co/analytics/keywordmagic/?q=moss+image', domain: '3ue.co', hostname: 'sem.3ue.co', title: 'moss image', ts: now - 30_000, tabId: 4, transition: 'typed', transitionQualifiers: [], tool: 'sem3ue', toolKeyword: 'moss image', viaConfidence: 'none' })

          websites.put({ domain: 'kling.ai', title: 'Kling AI Pricing', firstSeen: yesterday + 1000, lastSeen: yesterday + 1000, visitCount: 1 })
          websites.put({ domain: 'invideo.io', title: 'Invideo AI Studio', firstSeen: now - 50_000, lastSeen: now - 50_000, visitCount: 1, analyzedCount: 1, firstAnalyzed: now - 50_000, lastAnalyzed: now - 50_000 })
          websites.put({ domain: 'chatgpt.com', title: 'ChatGPT', firstSeen: now - 40_000, lastSeen: now - 40_000, visitCount: 50 })

          keywords.put({ key: 'ai video', display: 'ai video', firstSeen: yesterday, lastSeen: now - 60_000, searchCount: 2 })
          keywords.put({ key: 'moss image', display: 'moss image', firstSeen: now - 30_000, lastSeen: now - 30_000, searchCount: 0, toolCount: 1, tools: ['sem3ue'], parentKey: 'ai video' })

          favorites.put({ id: 'site:invideo.io', kind: 'site', key: 'invideo.io', title: 'Invideo AI Studio', url: 'https://invideo.io/', ts: now - 10_000, context: { viaQuery: 'ai video', viaConfidence: 'confirmed' }, status: 'candidate', note: '视频剪辑头部竞品', tags: ['AI视频'] })

          tx.oncomplete = () => { db.close(); resolve() }
          tx.onerror = () => reject(tx.error)
        }
      })
    },
    { now, yesterday },
  )

  await page.reload()

  // 1. 今日复盘（默认线索概览）：合并展示 Google 与工具线索，点进 ai video → 默认仅看今天（1个站：invideo.io），切全部历史为 2 个站
  await expect(page.getByText('研究时长')).toBeVisible()
  await expect(page.getByRole('button', { name: '全部（2）' })).toHaveClass(/primary/)
  await expect(page.getByRole('button', { name: 'Google 搜索（1）' })).toBeVisible()
  await expect(page.getByRole('button', { name: '研究工具（1）' })).toBeVisible()
  await page.getByRole('link', { name: '🔍 ai video' }).click()
  await expect(page.getByRole('button', { name: '仅看今天（1）' })).toHaveClass(/primary/)
  await expect(page.locator('.detail')).toContainText('invideo.io')
  await expect(page.locator('.detail')).not.toContainText('kling.ai')
  await page.getByRole('button', { name: '全部历史（2）' }).click()
  await expect(page.locator('.detail')).toContainText('kling.ai')

  // 2. 关键词页：在详情展开状态下输入 moss 搜索 → 旧详情 ai video 必须自动收起！
  await page.getByPlaceholder('搜索关键词或备注').fill('moss')
  await expect(page.locator('.detail')).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('moss image')
  await page.getByRole('button', { name: '清空' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(2)

  // 3. 网站页：仅看调研相关过滤掉 chatgpt.com；展开详情后搜索自动收起；单行排除立即生效
  await page.getByRole('link', { name: '网站' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await page.getByRole('button', { name: /仅看调研相关/ }).click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await expect(page.locator('tbody')).not.toContainText('chatgpt.com')

  await page.getByRole('button', { name: '全部' }).click()
  await page.locator('tbody tr', { hasText: 'invideo.io' }).click()
  await expect(page.locator('.detail')).toContainText('invideo.io')
  await page.getByPlaceholder('搜索域名、标题或备注').fill('kling')
  await expect(page.locator('.detail')).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: '清空' }).click()

  // 单行免弹窗排除 chatgpt.com
  await page.locator('tbody tr', { hasText: 'chatgpt.com' }).getByRole('button', { name: '排除' }).click()
  await expect(page.locator('.toast-bar')).toContainText('已排除 chatgpt.com')
  await expect(page.locator('tbody')).not.toContainText('chatgpt.com')

  // 4. 概览 → 时间线子视图：默认倒序（最新在前），支持搜索与清空
  await page.getByRole('link', { name: '概览' }).click()
  await page.getByRole('tab', { name: '时间线' }).click()
  const times = await page.locator('.timeline .item .time').allInnerTexts()
  expect(times.length).toBeGreaterThanOrEqual(2)
  expect(times[0] >= times[times.length - 1]).toBe(true)
  await page.getByPlaceholder('搜索域名、标题、关键词或工具').fill('moss')
  await expect(page.locator('.timeline .item')).toHaveCount(1)
  await page.getByRole('button', { name: '清空' }).click()

  // 5. 趋势：按天 / 按周切换
  await page.getByRole('link', { name: '趋势' }).click()
  await expect(page.getByText('每日研究趋势')).toBeVisible()
  await page.getByRole('button', { name: '按周' }).click()
  await expect(page.getByText('每周研究趋势')).toBeVisible()

  // 6. 机会池：带活跃数量角标，默认全部，展示备注与导出按钮
  await page.getByRole('link', { name: /机会池/ }).click()
  await expect(page.getByRole('button', { name: '全部（1）' }).first()).toHaveClass(/primary/)
  await expect(page.locator('.opp-row')).toContainText('invideo.io')
  await expect(page.getByRole('button', { name: '复制 Markdown' })).toBeEnabled()

  // 7. 跨天全局搜索（Ctrl+K）：搜昨天的内页标题 Kling AI Pricing 并跳到当天时间线
  await page.getByRole('button', { name: /搜索/ }).click()
  await page.getByPlaceholder(/跨天全局搜索/).fill('Pricing')
  await expect(page.locator('.modal')).toContainText('Kling AI Pricing')
  await page.locator('.modal').getByRole('button', { name: '看当天' }).click()
  await expect(page.locator('.modal')).toHaveCount(0)
  await expect(page).toHaveURL(/#timeline$/)

  // 8. 晒战绩打卡卡片：打开弹窗、Canvas 正常绘制、切换主题与自定义激励语
  await page.getByRole('button', { name: /晒战绩/ }).click()
  const canvas = page.locator('.modal canvas')
  await expect(canvas).toBeVisible()
  const hasPixels = await canvas.evaluate((el: HTMLCanvasElement) => el.width === 1760 && el.height === 1040 && el.toDataURL('image/png').length > 5000)
  expect(hasPixels).toBe(true)
  await page.getByRole('button', { name: '简约浅色' }).click()
  await page.getByPlaceholder(/自定义一句打卡激励语/).fill('今天又深挖了 20 个新词，继续冲！')
  await page.locator('.modal').getByRole('button', { name: '关闭' }).click()
  await expect(page.locator('.modal')).toHaveCount(0)

  // 9. 设置页返回看板按钮
  await page.goto(`chrome-extension://${env.extId}/src/options/index.html`)
  await page.getByRole('button', { name: '← 返回看板' }).click()
  await expect(page).toHaveURL(/src\/dashboard\/index\.html/)

  expect(errors).toEqual([])
})
