/**
 * 端到端：把构建好的扩展（dist/）加载进 Chromium，在本地假站点上走一遍
 * docs/roadmap.md 的实测场景，直接读扩展的 IndexedDB 断言采集结果。
 * 全程离线：所有域名都被 --host-resolver-rules 映射到本地 HTTPS 服务。
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { formatVisits, launchExtension, type ExtensionEnv, type Visit } from './fixtures/browser'
import type { FakeServer } from './fixtures/server'

let env: ExtensionEnv
let server: FakeServer
let context: BrowserContext
let extId: string
let dbPage: Page
let serpTab: Page

test.describe.configure({ mode: 'serial' })

const readStore = <T>(store: 'visits' | 'websites' | 'keywords' | 'favorites') => env.readStore<T>(store)
const lastVisit = (url: string) => env.lastVisit(url)
const pollVisit = (url: string) => env.pollVisit(url)

test.beforeAll(async () => {
  env = await launchExtension()
  ;({ server, context, extId, dbPage } = env)
})

test.afterAll(async () => {
  await env?.close()
})

test('1. Google 搜索 → 记录关键词', async () => {
  serpTab = await context.newPage()
  await serpTab.goto('https://www.google.com/search?q=AI+Video++Generator')
  await expect
    .poll(async () => (await readStore<{ key: string }>('keywords')).find((k) => k.key === 'ai video generator'))
    .toMatchObject({ key: 'ai video generator', display: 'AI Video Generator', searchCount: 1 })
  const v = await pollVisit('https://www.google.com/search?q=AI+Video++Generator')
  expect(v).toMatchObject({ query: 'ai video generator', domain: 'google.com', viaConfidence: 'none' })
})

test('2. SERP 收藏按钮（Shadow DOM）→ favorite keyword:<key>', async () => {
  const btn = serpTab.locator('#signaltrail-root button')
  await expect(btn).toBeVisible()
  await expect(btn).toContainText('☆')
  await expect(btn).toContainText('AI Video  Generator'.replace(/\s+/g, ' '))
  await btn.click()
  await expect(btn).toContainText('★')
  await expect
    .poll(async () => (await readStore<{ id: string }>('favorites')).find((f) => f.id === 'keyword:ai video generator'))
    .toMatchObject({ kind: 'keyword', key: 'ai video generator', title: 'AI Video Generator' })
})

test('3. SERP 同标签点击结果 → confirmed，网站档案有 Title', async () => {
  await serpTab.click('#r-same')
  await serpTab.waitForURL('https://www.example-a.com/')
  const v = await pollVisit('https://www.example-a.com/')
  expect(v).toMatchObject({ domain: 'example-a.com', viaQuery: 'ai video generator', viaConfidence: 'confirmed' })
  await expect
    .poll(async () => (await readStore<{ domain: string }>('websites')).find((w) => w.domain === 'example-a.com'))
    .toMatchObject({ title: 'Example A Home', homepageTitle: 'Example A Home', visitCount: 1 })
  await expect.poll(async () => (await lastVisit('https://www.example-a.com/'))?.title).toBe('Example A Home')
})

test('4. 新搜索 → 关键词 fromDomain 推测为上一个网站；上一页补写停留时长', async () => {
  await serpTab.goto('https://www.google.com/search?q=AI+avatar+generator')
  await expect
    .poll(async () => (await readStore<{ key: string }>('keywords')).find((k) => k.key === 'ai avatar generator'))
    .toMatchObject({ fromDomain: 'example-a.com' })
  await expect.poll(async () => (await lastVisit('https://www.example-a.com/'))?.dwellMs).toBeGreaterThan(0)
})

let tabB: Page

test('5. SERP target=_blank 新标签 → confirmed', async () => {
  const [popup] = await Promise.all([context.waitForEvent('page'), serpTab.click('#r-blank')])
  tabB = popup
  await tabB.waitForURL('https://www.example-b.com/')
  const v = await pollVisit('https://www.example-b.com/')
  expect(v).toMatchObject({ domain: 'example-b.com', viaQuery: 'ai avatar generator', viaConfidence: 'confirmed' })
  await expect
    .poll(async () => (await readStore<{ domain: string }>('websites')).find((w) => w.domain === 'example-b.com'))
    .toMatchObject({ title: 'Example B Home' })
})

test('6. confirmed 网站内继续点击 → 保持 confirmed', async () => {
  await tabB.click('#same-site')
  await tabB.waitForURL('https://www.example-b.com/about')
  const v = await pollVisit('https://www.example-b.com/about')
  expect(v).toMatchObject({ viaQuery: 'ai avatar generator', viaConfidence: 'confirmed' })
})

test('7. 从 confirmed 网站点到另一个网站 → inferred', async () => {
  await tabB.click('#to-c')
  await tabB.waitForURL('https://www.example-c.com/page')
  const v = await pollVisit('https://www.example-c.com/page')
  expect(v).toMatchObject({ domain: 'example-c.com', viaQuery: 'ai avatar generator', viaConfidence: 'inferred' })
})

test('8. 新标签直接输入网址（窗口内有搜索）→ inferred', async () => {
  const tabE = await context.newPage()
  await tabE.goto('https://www.example-e.com/')
  const v = await pollVisit('https://www.example-e.com/')
  expect(v).toMatchObject({ domain: 'example-e.com', viaQuery: 'ai avatar generator', viaConfidence: 'inferred' })
  await tabE.close()
})

test('9. 经 Google /url 跳转页 → 落地页仍为 confirmed，/url 本身不记录', async () => {
  await serpTab.click('#r-redirect')
  await serpTab.waitForURL('https://www.example-f.com/landing')
  const v = await pollVisit('https://www.example-f.com/landing')
  expect(v).toMatchObject({ viaQuery: 'ai avatar generator', viaConfidence: 'confirmed' })
  const visits = await readStore<Visit>('visits')
  expect(visits.filter((x) => x.url.startsWith('https://www.google.com/url'))).toHaveLength(0)
})

test('9b. 后退回到 SERP → 复用原搜索，不新增访问、不增加搜索次数', async () => {
  type Kw = { key: string; lastSeen: number; searchCount: number }
  const kwBefore = (await readStore<Kw>('keywords')).find((k) => k.key === 'ai avatar generator')!
  const serpVisitsBefore = (await readStore<Visit>('visits')).filter((v) => v.query === 'ai avatar generator').length
  await serpTab.goBack()
  await serpTab.waitForURL(/\/search\?q=AI\+avatar/)
  // 后退会刷新关键词的 lastSeen，以此确认事件已处理
  await expect
    .poll(async () => (await readStore<Kw>('keywords')).find((k) => k.key === 'ai avatar generator')?.lastSeen)
    .toBeGreaterThan(kwBefore.lastSeen)
  const kwAfter = (await readStore<Kw>('keywords')).find((k) => k.key === 'ai avatar generator')!
  expect(kwAfter.searchCount).toBe(kwBefore.searchCount)
  const serpVisitsAfter = (await readStore<Visit>('visits')).filter((v) => v.query === 'ai avatar generator').length
  expect(serpVisitsAfter).toBe(serpVisitsBefore)
})

test('10. Service Worker 被停止后继续浏览 → 关联不断', async () => {

  // 用 CDP 的 ServiceWorker 域停掉扩展的 worker，并跟踪它的运行状态
  const cdp = await context.newCDPSession(dbPage)
  let status = 'unknown'
  const history: string[] = []
  cdp.on('ServiceWorker.workerVersionUpdated', (e) => {
    for (const v of e.versions) {
      if (v.scriptURL.startsWith(`chrome-extension://${extId}/`)) {
        status = v.runningStatus
        history.push(status)
      }
    }
  })
  await cdp.send('ServiceWorker.enable')
  await expect.poll(() => status).toBe('running')
  await cdp.send('ServiceWorker.stopAllWorkers')
  await expect.poll(() => status, { message: 'service worker stopped' }).toBe('stopped')
  history.length = 0

  // 导航事件应唤醒 worker，并从 storage.session 读回 SERP 状态
  await serpTab.click('#r-d')
  await serpTab.waitForURL('https://www.example-d.com/')
  await expect.poll(() => history.includes('running'), { message: 'service worker restarted' }).toBe(true)
  const v = await pollVisit('https://www.example-d.com/')
  expect(v).toMatchObject({ domain: 'example-d.com', viaQuery: 'ai avatar generator', viaConfidence: 'confirmed' })
  await expect
    .poll(async () => (await readStore<{ domain: string }>('websites')).find((w) => w.domain === 'example-d.com'))
    .toMatchObject({ title: 'Example D Home' })
})

test('汇总：打印全部访问记录；所有请求都到了本地', async () => {
  expect(server.requests.some((r) => r.startsWith('www.google.com/search'))).toBe(true)
  const visits = await readStore<Visit>('visits')
  console.log(formatVisits(visits))
  console.log(JSON.stringify(await readStore('keywords'), null, 1))
  console.log(JSON.stringify(await readStore('websites'), null, 1))
  expect(visits.length).toBeGreaterThan(0)
})
