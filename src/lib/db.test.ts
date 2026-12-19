import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  addVisit, allKeywords, allWebsites, clearAll, exportAll, getDB, getFavorite, importAll,
  mergeKeyword, mergeWebsite, parseBackup, patchFavorite, planVisits, purgeDomainRecords, putFavorite, upsertWebsite,
} from './db'
import type { Keyword, Visit, Website } from './types'

const v = (p: Partial<Visit>): Visit => ({
  url: 'https://a.com/', normUrl: 'https://a.com/', domain: 'a.com', hostname: 'a.com', title: '', ts: 1,
  tabId: 1, transition: 'link', transitionQualifiers: [], viaConfidence: 'none', ...p,
})
const w = (p: Partial<Website>): Website => ({ domain: 'a.com', title: '', firstSeen: 10, lastSeen: 20, visitCount: 1, ...p })
const k = (p: Partial<Keyword>): Keyword => ({ key: 'ai', display: 'AI', firstSeen: 10, lastSeen: 20, searchCount: 1, ...p })

describe('合并规则（纯函数）', () => {
  it('parseBackup 拒绝非本应用的文件', () => {
    expect(() => parseBackup({ app: 'other' })).toThrow()
    expect(() => parseBackup(null)).toThrow()
    expect(() => parseBackup({ app: 'signaltrail', dbVersion: 999 })).toThrow()
    expect(() => parseBackup({ app: 'signaltrail', visits: 'x' })).toThrow()
    const b = parseBackup({ app: 'signaltrail', visits: [v({}), { bad: 1 }] })
    expect(b.visits).toHaveLength(1)
    expect(b.keywords).toEqual([])
  })

  it('网站：最早首见、最晚末见、计数取较大值、保留现有标题', () => {
    const m = mergeWebsite(w({ title: 'Cur', firstSeen: 5, lastSeen: 20, visitCount: 3 }),
      w({ title: 'Inc', homepageTitle: 'Home', firstSeen: 8, lastSeen: 30, visitCount: 2 }))
    expect(m).toMatchObject({ title: 'Cur', homepageTitle: 'Home', firstSeen: 5, lastSeen: 30, visitCount: 3 })
    expect(mergeWebsite(undefined, w({ title: 'X' })).title).toBe('X')
    expect(mergeWebsite(w({ title: '' }), w({ title: 'Y' })).title).toBe('Y')
  })

  it('关键词：display / fromDomain 跟随更早的一方，计数取较大值', () => {
    const m = mergeKeyword(k({ display: 'ai', firstSeen: 10, searchCount: 5, fromDomain: 'b.com' }),
      k({ display: 'AI', firstSeen: 3, lastSeen: 50, searchCount: 2, fromDomain: 'c.com' }))
    expect(m).toMatchObject({ display: 'AI', fromDomain: 'c.com', firstSeen: 3, lastSeen: 50, searchCount: 5 })
  })

  it('访问按 url+ts 去重（含备份内部重复）', () => {
    const { toAdd, skipped } = planVisits([{ id: 7, url: 'u1', ts: 1 }], [
      v({ id: 1, url: 'u1', ts: 1 }), v({ id: 2, url: 'u2', ts: 2 }), v({ id: 3, url: 'u2', ts: 2 }),
    ])
    expect(toAdd.map((x) => x.id)).toEqual([2])
    expect(skipped.get(1)).toBe(7)
  })
})

describe('importAll（fake-indexeddb）', () => {
  beforeEach(async () => {
    await clearAll()
  })

  it('重复导入不重复计数，sourceVisitId 重映射', async () => {
    const backup = {
      app: 'signaltrail',
      dbVersion: 1,
      visits: [v({ id: 100, url: 'https://g.com/s', ts: 1 }), v({ id: 101, url: 'https://a.com/', ts: 2, sourceVisitId: 100 })],
      websites: [w({ visitCount: 4 })],
      keywords: [k({ searchCount: 2 })],
      favorites: [{ id: 'site:a.com', kind: 'site', key: 'a.com', title: 'A', url: 'https://a.com/', ts: 3, context: {} }],
    }
    const r1 = await importAll(backup)
    expect(r1.visitsAdded).toBe(2)
    const r2 = await importAll(backup)
    expect(r2).toMatchObject({ visitsAdded: 0, visitsSkipped: 2 })

    const data = await exportAll()
    expect(data.visits).toHaveLength(2)
    const [src, dst] = data.visits.sort((a, b) => a.ts - b.ts)
    expect(dst.sourceVisitId).toBe(src.id)
    expect((await allWebsites())[0].visitCount).toBe(4)
    expect((await allKeywords())[0].searchCount).toBe(2)
    expect(data.favorites).toHaveLength(1)
  })

  it('replace 模式先清空', async () => {
    await addVisit(v({ url: 'https://old.com/', ts: 9 }))
    await importAll({ app: 'signaltrail', visits: [v({ id: 1, ts: 5 })] }, 'replace')
    const all = await (await getDB()).getAll('visits')
    expect(all.map((x) => x.url)).toEqual(['https://a.com/'])
  })

  it('多设备合并导入时按合并后的 visits 重算计数下限', async () => {
    await importAll({
      app: 'signaltrail',
      visits: [
        v({ id: 1, url: 'https://a.com/1', domain: 'a.com', ts: 10 }),
        v({ id: 2, url: 'https://a.com/2', domain: 'a.com', ts: 20 }),
        v({ id: 3, url: 'https://www.google.com/search?q=ai', domain: 'google.com', query: 'ai', ts: 30 }),
      ],
      websites: [w({ domain: 'a.com', visitCount: 2 })],
      keywords: [k({ key: 'ai', searchCount: 1 })],
    })
    await importAll({
      app: 'signaltrail',
      visits: [
        v({ id: 1, url: 'https://a.com/3', domain: 'a.com', ts: 40 }),
        v({ id: 2, url: 'https://www.google.com/search?q=ai&p=2', domain: 'google.com', query: 'ai', ts: 50 }),
      ],
      websites: [w({ domain: 'a.com', visitCount: 1 })],
      keywords: [k({ key: 'ai', searchCount: 1 })],
    })
    expect((await allWebsites())[0].visitCount).toBe(3)
    expect((await allKeywords())[0].searchCount).toBe(2)
  })

  it('拒绝其他应用的文件且不改动数据', async () => {
    await addVisit(v({}))
    await expect(importAll({ app: 'x' })).rejects.toThrow()
    expect(await (await getDB()).count('visits')).toBe(1)
  })

  it('patchFavorite 更新机会状态/备注/标签，purgeDomainRecords 清理噪音域名', async () => {
    await putFavorite({ id: 'site:noise.com', kind: 'site', key: 'noise.com', title: 'Noise', url: 'https://noise.com/', ts: 1, context: {} })
    await patchFavorite('site:noise.com', { status: 'candidate', note: '低KD', tags: ['AI视频'] })
    expect(await getFavorite('site:noise.com')).toMatchObject({ status: 'candidate', note: '低KD', tags: ['AI视频'] })

    await upsertWebsite('noise.com', 'Noise', true, 10)
    await addVisit(v({ url: 'https://noise.com/1', domain: 'noise.com', ts: 10 }))
    await addVisit(v({ url: 'https://noise.com/2', domain: 'noise.com', ts: 20 }))
    await addVisit(v({ url: 'https://keep.com/', domain: 'keep.com', ts: 30 }))
    const removed = await purgeDomainRecords('noise.com')
    expect(removed).toBe(2)
    expect((await allWebsites()).map((x) => x.domain)).toEqual([])
    expect(await getFavorite('site:noise.com')).toBeUndefined()
    expect(await (await getDB()).count('visits')).toBe(1)
  })
})
