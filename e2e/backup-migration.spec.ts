import { expect, test } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { launchExtension } from './fixtures/browser'

test('跨浏览器真实导出与幂等导入：浏览器 A 导出 JSON → 全新浏览器 B 重复导入不翻倍、不丢设置与新备注', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'signaltrail-e2e-'))
  const exportFile = path.join(tmpDir, 'backup.json')
  const envA = await launchExtension()
  const errorsA: string[] = []
  const errorsB: string[] = []

  try {
    const pageA = envA.dbPage
    pageA.on('pageerror', (e) => errorsA.push(String(e)))
    pageA.on('console', (m) => {
      if (m.type() === 'error') errorsA.push(m.text())
    })

    // 1. 在浏览器 A 写入真实数据（含访问、网站、关键词、机会池、自定义排除域名与目标）
    const now = Date.now()
    await pageA.evaluate(async (ts) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('signaltrail', 1)
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction(['visits', 'websites', 'keywords', 'favorites'], 'readwrite')
          tx.objectStore('visits').add({
            url: 'https://www.google.com/search?q=ai+music',
            normUrl: 'https://www.google.com/search?q=ai+music',
            domain: 'google.com',
            hostname: 'www.google.com',
            title: 'ai music - Google',
            ts: ts - 20_000,
            tabId: 1,
            transition: 'typed',
            transitionQualifiers: [],
            query: 'ai music',
            viaConfidence: 'none',
          })
          tx.objectStore('visits').add({
            url: 'https://suno.com/',
            normUrl: 'https://suno.com/',
            domain: 'suno.com',
            hostname: 'suno.com',
            title: 'Suno AI',
            ts: ts - 10_000,
            dwellMs: 95_000,
            tabId: 1,
            transition: 'link',
            transitionQualifiers: [],
            viaQuery: 'ai music',
            viaConfidence: 'confirmed',
          })
          tx.objectStore('websites').put({
            domain: 'suno.com',
            title: 'Suno AI',
            homepageTitle: 'Suno AI',
            firstSeen: ts - 10_000,
            lastSeen: ts - 10_000,
            visitCount: 1,
          })
          tx.objectStore('keywords').put({
            key: 'ai music',
            display: 'ai music',
            firstSeen: ts - 20_000,
            lastSeen: ts - 20_000,
            searchCount: 1,
          })
          tx.objectStore('favorites').put({
            id: 'site:suno.com',
            kind: 'site',
            key: 'suno.com',
            title: 'Suno AI',
            url: 'https://suno.com/',
            ts: ts - 5_000,
            context: { viaQuery: 'ai music', viaConfidence: 'confirmed' },
            status: 'candidate',
            note: '音乐生成头部',
            tags: ['AI音乐'],
          })
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      })
      await chrome.storage.local.set({
        settings: {
          excludeDomains: ['localhost', 'custom-noise.example'],
          inferWindowMinutes: 45,
          dailyGoalKeywords: 25,
          dailyGoalSites: 12,
          pausedUntil: Date.now() + 3600_000,
        },
      })
    }, now)

    await pageA.reload()

    // 2. 在浏览器 A 看板点击「导出」，真实落盘下载 JSON
    const [download] = await Promise.all([
      pageA.waitForEvent('download'),
      pageA.getByRole('button', { name: '导出', exact: true }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^signaltrail-\d{4}-\d{2}-\d{2}\.json$/)
    await download.saveAs(exportFile)
    await expect(pageA.getByText(/已导出 JSON 备份/)).toBeVisible()

    // 校验导出的 JSON 文件内容完整且不包含临时 pausedUntil
    const parsed = JSON.parse(await fs.readFile(exportFile, 'utf8'))
    expect(parsed.app).toBe('signaltrail')
    expect(parsed.visits).toHaveLength(2)
    expect(parsed.websites).toHaveLength(1)
    expect(parsed.keywords).toHaveLength(1)
    expect(parsed.favorites).toHaveLength(1)
    expect(parsed.settings).toEqual({
      excludeDomains: ['localhost', 'custom-noise.example'],
      inferWindowMinutes: 45,
      dailyGoalKeywords: 25,
      dailyGoalSites: 12,
    })
  } finally {
    await envA.close()
  }

  // 3. 启动全新的浏览器 B（独立空 Profile），测试真实导入与重复幂等导入
  const envB = await launchExtension()
  try {
    const pageB = envB.dbPage
    pageB.on('pageerror', (e) => errorsB.push(String(e)))
    pageB.on('console', (m) => {
      if (m.type() === 'error') errorsB.push(m.text())
    })

    expect(await envB.readStore('visits')).toHaveLength(0)

    // 首次导入：通过看板右上角「导入」按钮选择浏览器 A 导出的 JSON
    const [fc1] = await Promise.all([
      pageB.waitForEvent('filechooser'),
      pageB.getByRole('button', { name: '导入', exact: true }).click(),
    ])
    await fc1.setFiles(exportFile)
    await expect(pageB.getByText(/导入完成（幂等合并）：新增访问 2 条（跳过重复 0 条）.*已合并设置/)).toBeVisible()

    // 验证数据与设置都已迁移过来
    expect(await envB.readStore('visits')).toHaveLength(2)
    expect(await envB.readStore('websites')).toHaveLength(1)
    expect(await envB.readStore('keywords')).toHaveLength(1)
    expect(await envB.readStore('favorites')).toHaveLength(1)
    const settingsB = await pageB.evaluate(async () => (await chrome.storage.local.get('settings')).settings)
    expect(settingsB.excludeDomains).toContain('custom-noise.example')
    expect(settingsB.inferWindowMinutes).toBe(45)
    expect(settingsB.dailyGoalKeywords).toBe(25)
    expect(settingsB.dailyGoalSites).toBe(12)

    // 二次重复导入同一份备份：完全幂等，新增 0 条、跳过 2 条，计数不翻倍
    const [fc2] = await Promise.all([
      pageB.waitForEvent('filechooser'),
      pageB.getByRole('button', { name: '导入', exact: true }).click(),
    ])
    await fc2.setFiles(exportFile)
    await expect(pageB.getByText(/导入完成（幂等合并）：新增访问 0 条（跳过重复 2 条）/)).toBeVisible()
    expect(await envB.readStore('visits')).toHaveLength(2)
    const sitesAfter2 = await envB.readStore<{ domain: string; visitCount: number }>('websites')
    expect(sitesAfter2[0].visitCount).toBe(1)

    // 在浏览器 B 推进机会池状态并改备注，再导入旧备份，验证不会冲掉新备注与状态
    await pageB.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('signaltrail', 1)
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction('favorites', 'readwrite')
          const store = tx.objectStore('favorites')
          const g = store.get('site:suno.com')
          g.onsuccess = () => {
            store.put({
              ...g.result,
              ts: Date.now() + 10_000,
              status: 'ready',
              note: '已决定立项做细分版',
              tags: ['AI音乐', '高优先'],
            })
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      })
    })

    const [fc3] = await Promise.all([
      pageB.waitForEvent('filechooser'),
      pageB.getByRole('button', { name: '导入', exact: true }).click(),
    ])
    await fc3.setFiles(exportFile)
    await expect(pageB.getByText(/新增访问 0 条（跳过重复 2 条）/)).toBeVisible()

    const favsAfter3 = await envB.readStore<{ id: string; status: string; note: string; tags: string[] }>('favorites')
    expect(favsAfter3[0]).toMatchObject({
      status: 'ready',
      note: '已决定立项做细分版',
      tags: ['AI音乐', '高优先'],
    })

    expect(errorsA).toEqual([])
    expect(errorsB).toEqual([])
  } finally {
    await envB.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
