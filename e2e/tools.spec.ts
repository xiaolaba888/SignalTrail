/**
 * 端到端：研究工具 sim.3ue.co（Similarweb 镜像，hash 路由单页应用）。
 * 在工具里查关键词 → 点进网站分析 → 打开被分析的网站 → 再去 Google 搜索，断言各步的关联。
 * 独立的浏览器与全新 profile（数据库从空开始），全程离线。
 */
import { expect, test, type Page } from '@playwright/test'
import { formatVisits, launchExtension, type ExtensionEnv, type Visit } from './fixtures/browser'
import { SIM } from './fixtures/server'

interface Website {
  domain: string
  title: string
  visitCount: number
  analyzedCount?: number
  analyzedVia?: string
}
interface Keyword {
  key: string
  searchCount: number
  fromDomain?: string
  toolCount?: number
  tools?: string[]
}

let env: ExtensionEnv
let simTab: Page

const KW = 'ai video generator'
const KW_URL = SIM.origin + '/' + SIM.keywordHash
const G_OVERVIEW = SIM.origin + '/' + SIM.siteOverviewHash('example-g.com')
const G_TRAFFIC = SIM.origin + '/' + SIM.siteTrafficHash('example-g.com')
const H_OVERVIEW = SIM.origin + '/' + SIM.siteOverviewHash('example-h.com')

test.describe.configure({ mode: 'serial' })

const website = async (domain: string) => (await env.readStore<Website>('websites')).find((w) => w.domain === domain)
const keyword = async (key: string) => (await env.readStore<Keyword>('keywords')).find((k) => k.key === key)
const toolVisits = async () => (await env.readStore<Visit>('visits')).filter((v) => v.tool)

test.beforeAll(async () => {
  env = await launchExtension()
})

test.afterAll(async () => {
  await env?.close()
})

test('T1. 打开 sim.3ue.co 关键词页 → 记录工具关键词，不建 3ue.co 网站档案', async () => {
  simTab = await env.context.newPage()
  const res = await simTab.goto(KW_URL)
  // 确认假站点是本地服务返回的
  expect(res?.headers()['x-signaltrail-e2e']).toBe('1')
  const v = await env.pollVisit(KW_URL)
  expect(v).toMatchObject({ tool: 'sim3ue', toolKeyword: KW })
  await expect.poll(() => keyword(KW)).toMatchObject({ key: KW, toolCount: 1, searchCount: 0 })
  expect((await keyword(KW))?.tools).toContain('sim3ue')
  expect(await website('3ue.co')).toBeUndefined()
})

test('T2. 页内点击 hash 链接进入网站分析 → 分析记录 confirmed，网站档案 analyzedCount=1', async () => {
  await simTab.click('#sim-g')
  await simTab.waitForURL(G_OVERVIEW)
  const v = await env.pollVisit(G_OVERVIEW)
  expect(v).toMatchObject({ tool: 'sim3ue', toolDomain: 'example-g.com', viaQuery: KW, viaConfidence: 'confirmed' })
  await expect
    .poll(() => website('example-g.com'))
    .toMatchObject({ domain: 'example-g.com', analyzedCount: 1, visitCount: 0, analyzedVia: KW })
  expect(await website('3ue.co')).toBeUndefined()
})

test('T3. 切换同一网站的分析子页 → 不新增分析，analyzedCount 仍为 1', async () => {
  await simTab.click('#sim-g-traffic')
  await simTab.waitForURL(G_TRAFFIC)
  // 子页切换不一定产生记录，没有可等的信号：给后台一点时间，再确认计数没变
  await simTab.waitForTimeout(1500)
  expect(await website('example-g.com')).toMatchObject({ analyzedCount: 1 })
  const sub = await env.lastVisit(G_TRAFFIC)
  console.log('traffic-channels sub-page visit:', sub ? JSON.stringify(sub) : 'none')
  expect((await toolVisits()).filter((v) => v.toolDomain === 'example-g.com' && v.url !== G_TRAFFIC)).toHaveLength(1)
})

test('T4. 新标签手动输入被分析过的网站 → inferred，viaTool=sim3ue', async () => {
  const tab = await env.context.newPage()
  await tab.goto('https://www.example-g.com/')
  const v = await env.pollVisit('https://www.example-g.com/')
  expect(v).toMatchObject({ domain: 'example-g.com', viaQuery: KW, viaConfidence: 'inferred', viaTool: 'sim3ue' })
  await expect.poll(() => website('example-g.com')).toMatchObject({ visitCount: 1, analyzedCount: 1 })
  await tab.close()
})

test('T5. 分析页上点「访问网站」（新标签）→ confirmed，viaTool=sim3ue', async () => {
  await simTab.bringToFront()
  await simTab.click('#sim-kw')
  await simTab.waitForURL(KW_URL)
  await simTab.click('#sim-h')
  await simTab.waitForURL(H_OVERVIEW)
  await expect
    .poll(async () => (await env.lastVisit(H_OVERVIEW))?.toolDomain, { message: 'example-h.com analysis recorded' })
    .toBe('example-h.com')
  const [popup] = await Promise.all([env.context.waitForEvent('page'), simTab.click('#sim-visit-h')])
  await popup.waitForURL('https://www.example-h.com/')
  const v = await env.pollVisit('https://www.example-h.com/')
  expect(v).toMatchObject({ domain: 'example-h.com', viaQuery: KW, viaConfidence: 'confirmed', viaTool: 'sim3ue' })
  await expect.poll(() => website('example-h.com')).toMatchObject({ title: 'Example H Home', visitCount: 1 })
})

test('T6. 之后 Google 搜索新关键词 → fromDomain 是最后打开的网站，不是 3ue.co', async () => {
  const tab = await env.context.newPage()
  await tab.goto('https://www.google.com/search?q=ai+lip+sync')
  await expect.poll(() => keyword('ai lip sync')).toMatchObject({ searchCount: 1 })
  const kw = await keyword('ai lip sync')
  expect(kw?.fromDomain).not.toBe('3ue.co')
  expect(kw?.fromDomain).toBe('example-h.com')
})

test('T7. 关键词表格里点相关词那一行的领先者 → 分析归到相关词，相关词 parentKey 为种子词', async () => {
  const I_OVERVIEW = SIM.origin + '/' + SIM.siteOverviewHash('example-i.com')
  // 新标签打开种子词页，等 load（内容脚本在 document_idle 注入）
  const tab = await env.context.newPage()
  await tab.goto(KW_URL, { waitUntil: 'load' })
  await env.pollVisit(KW_URL)
  await tab.waitForTimeout(500)
  await tab.locator('#row-sora a.leader').click()
  await tab.waitForURL(I_OVERVIEW)
  await expect
    .poll(async () => (await env.lastVisit(I_OVERVIEW))?.viaQuery, { message: 'example-i.com viaQuery patched to row keyword' })
    .toBe('sora ai video generator')
  const v = (await env.lastVisit(I_OVERVIEW))!
  expect(v).toMatchObject({
    tool: 'sim3ue',
    toolDomain: 'example-i.com',
    viaQuery: 'sora ai video generator',
    viaConfidence: 'confirmed',
  })
  await expect
    .poll(async () => (await env.readStore<Keyword & { parentKey?: string }>('keywords')).find((k) => k.key === 'sora ai video generator'))
    .toMatchObject({ key: 'sora ai video generator', parentKey: KW })
  expect((await keyword('sora ai video generator'))?.tools).toContain('sim3ue')
  await expect.poll(() => website('example-i.com')).toMatchObject({ analyzedVia: 'sora ai video generator' })
  await tab.close()
})

interface KeywordP extends Keyword { parentKey?: string }
const keywordP = async (key: string) => (await env.readStore<KeywordP>('keywords')).find((k) => k.key === key)

/** 与真实 sim.3ue 同构的列式表格（data-table-row，没有 <tr>） */
test.describe('真实结构的关键词表格', () => {
  let tab: Page

  test.beforeAll(async () => {
    tab = await env.context.newPage()
    await tab.goto(KW_URL, { waitUntil: 'load' })
    await env.pollVisit(KW_URL)
    await tab.waitForTimeout(500) // 内容脚本 document_idle 注入
  })

  test('T8. 点某行的领先者（站内分析链接）→ 分析归到那一行的关键词，衍生自种子词', async () => {
    const J = SIM.origin + '/' + SIM.siteOverviewHash('example-j.com')
    await tab.locator('#col-lead-0').click()
    await tab.waitForURL(J)
    await expect.poll(async () => (await env.lastVisit(J))?.viaQuery).toBe('veo video generator')
    expect(await env.lastVisit(J)).toMatchObject({ tool: 'sim3ue', toolDomain: 'example-j.com', viaConfidence: 'confirmed' })
    await expect.poll(() => keywordP('veo video generator')).toMatchObject({ parentKey: KW })
  })

  test('T9. 点某行的外链图标（新标签打开网站）→ 确认，经由工具，归到那一行的关键词', async () => {
    await tab.locator('#sim-kw').click()
    await tab.waitForURL(KW_URL)
    const [site] = await Promise.all([env.context.waitForEvent('page'), tab.locator('#col-out-1 svg').click()])
    await site.waitForURL('https://www.example-k.com/')
    await expect.poll(async () => (await env.lastVisit('https://www.example-k.com/'))?.viaQuery).toBe('runway ai video')
    expect(await env.lastVisit('https://www.example-k.com/')).toMatchObject({ viaConfidence: 'confirmed', viaTool: 'sim3ue' })
    await expect.poll(() => keywordP('runway ai video')).toMatchObject({ parentKey: KW })
    await site.close()
  })

  test('T10. 点某行的关键词（新标签打开关键词分析）→ 记为工具关键词，衍生自种子词', async () => {
    const [kwTab] = await Promise.all([env.context.waitForEvent('page'), tab.locator('#col-kw-2').click()])
    await kwTab.waitForLoadState('load')
    await expect.poll(() => keywordP('kling ai video')).toMatchObject({ parentKey: KW, tools: ['sim3ue'] })
    await kwTab.close()
  })

  test('T11. 镜像站代理的 Google 搜索（sim.3ue.co/search?q=）→ 记为 Google 搜索，不是工具页', async () => {
    const url = 'https://sim.3ue.co/search?q=pika%20ai'
    const g = await env.context.newPage()
    await g.goto(url, { waitUntil: 'load' })
    await expect.poll(async () => (await env.lastVisit(url))?.query).toBe('pika ai')
    expect((await env.lastVisit(url))?.tool).toBeUndefined()
    expect(await keyword('pika ai')).toMatchObject({ searchCount: 1 })
    await g.close()
  })

  test('T12. 自然搜索着陆页 / 页面关键词（organicsearch/pageAnalysis）→ 正确记入工具分析网站，且排除 3ue.co 不误伤 sim.3ue.co', async () => {
    const landingUrl =
      'https://sim.3ue.co/#/organicsearch/pageAnalysis/landing-pages-v2/*/999/2026.03-2026.03?key=qooly.com&pageFilter=%5B%7B%22url%22%3A%22qooly.com%22%2C%22searchType%22%3A%22domain%22%7D%5D&webSource=Total&selectedPageTab=Organic'
    const kwPageUrl =
      'https://sim.3ue.co/#/organicsearch/pageAnalysis/website-keyword-v2/*/999/2026.03-2026.03?key=picsart.com&pageFilter=%5B%7B%22url%22%3A%22picsart.com%22%2C%22searchType%22%3A%22domain%22%7D%5D&webSource=Total&selectedPageTab=Total&comparedDuration='

    const p = await env.context.newPage()
    await p.goto(landingUrl, { waitUntil: 'load' })
    await expect.poll(async () => (await env.lastVisit(landingUrl))?.toolDomain).toBe('qooly.com')
    await expect.poll(() => website('qooly.com')).toMatchObject({ domain: 'qooly.com', analyzedCount: 1 })

    // 模拟 SPA 内通过 hash 切换到另一个网站分析页
    await p.evaluate((u) => {
      location.hash = new URL(u).hash
    }, kwPageUrl)
    await expect.poll(async () => (await env.lastVisit(kwPageUrl))?.toolDomain).toBe('picsart.com')
    await expect.poll(() => website('picsart.com')).toMatchObject({ domain: 'picsart.com', analyzedCount: 1 })

    // 即使排除列表包含主域 3ue.co，sim.3ue.co 依然正常记录
    await env.dbPage.evaluate(async () => {
      const { settings } = (await chrome.storage.local.get('settings')) as { settings?: Record<string, unknown> }
      await chrome.storage.local.set({ settings: { ...(settings ?? {}), excludeDomains: ['3ue.co'] } })
    })
    const canvaUrl = 'https://sim.3ue.co/#/organicsearch/pageAnalysis/landing-pages-v2/*/999/2026.03-2026.03?key=canva.com'
    await p.evaluate((u) => {
      location.hash = new URL(u).hash
    }, canvaUrl)
    await expect.poll(async () => (await env.lastVisit(canvaUrl))?.toolDomain).toBe('canva.com')
    await expect.poll(() => website('canva.com')).toMatchObject({ domain: 'canva.com', analyzedCount: 1 })

    // T12b: 从已打开的网站关键词页（即便扩展重载导致该标签 session 清空）新标签打开关键词分析 → 来源域名正确归到 iloveimg.com
    const iloveUrl =
      'https://sim.3ue.co/#/organicsearch/pageAnalysis/website-keyword-v2/*/999/2026.03-2026.03?key=iloveimg.com&pageFilter=%5B%7B%22url%22%3A%22iloveimg.com%22%2C%22searchType%22%3A%22domain%22%7D%5D&webSource=Total&selectedPageTab=Total&comparedDuration='
    const resizeKwUrl =
      'https://sim.3ue.co/#/digitalsuite/acquisition/keyword/organic/search/999/2026.03-2026.03/keywordAnalysis_2?keyword=resize%20image&mtd=false&webSource=Total&selectedPageTab=Total'
    await p.goto(iloveUrl, { waitUntil: 'load' })
    await expect.poll(() => website('iloveimg.com')).toMatchObject({ domain: 'iloveimg.com', analyzedCount: 1 })
    // 模拟扩展刚重载完（清空 session storage）后直接 Ctrl+Click 新标签打开关键词
    await env.dbPage.evaluate(async () => {
      await chrome.storage.session.clear()
    })
    const [kwNewTab] = await Promise.all([
      env.context.waitForEvent('page'),
      p.evaluate((u) => {
        const a = document.createElement('a')
        a.href = u
        a.target = '_blank'
        a.textContent = 'resize image'
        document.body.appendChild(a)
        a.click()
      }, resizeKwUrl),
    ])
    await kwNewTab.waitForLoadState('load')
    await expect.poll(() => keyword('resize image')).toMatchObject({
      key: 'resize image',
      fromDomain: 'iloveimg.com',
      tools: ['sim3ue'],
    })
    await kwNewTab.close()
    await p.close()
  })

  test.afterAll(async () => {
    await tab?.close()
  })
})

test('汇总：打印记录；所有请求都到了本地', async () => {
  const hosts = new Set(env.server.requests.map((r) => r.split('/')[0]))
  for (const h of ['sim.3ue.co', 'www.example-g.com', 'www.example-h.com', 'www.google.com']) {
    expect(hosts, `request to ${h} served locally`).toContain(h)
  }
  console.log(formatVisits(await env.readStore<Visit>('visits')))
  console.log(JSON.stringify(await env.readStore('keywords'), null, 1))
  console.log(JSON.stringify(await env.readStore('websites'), null, 1))
})
