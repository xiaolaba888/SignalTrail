import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { DEFAULT_SETTINGS, type Favorite, type Keyword, type Settings, type Visit, type Website } from './types'

/**
 * IndexedDB 存储层。后台、弹窗、看板同属扩展源，共用这一个库。
 * 内容脚本不能直接访问，需通过消息让后台写入。
 * 结构变更时提升 DB_VERSION 并在 upgrade 里迁移，同时更新 docs/architecture.md。
 */

export const DB_NAME = 'signaltrail'
export const DB_VERSION = 1

interface SignalTrailDB extends DBSchema {
  visits: {
    key: number
    value: Visit
    indexes: { ts: number; domain: string; query: string; viaQuery: string }
  }
  websites: {
    key: string
    value: Website
    indexes: { firstSeen: number; lastSeen: number }
  }
  keywords: {
    key: string
    value: Keyword
    indexes: { firstSeen: number; lastSeen: number }
  }
  favorites: {
    key: string
    value: Favorite
    indexes: { ts: number; kind: string }
  }
}

let dbPromise: Promise<IDBPDatabase<SignalTrailDB>> | null = null

export function getDB(): Promise<IDBPDatabase<SignalTrailDB>> {
  // 打开失败时不缓存失败结果，下次调用重试；blocking 时主动关闭，避免阻塞升级
  dbPromise ??= openDB<SignalTrailDB>(DB_NAME, DB_VERSION, {
    blocking() {
      void dbPromise?.then((db) => db.close())
      dbPromise = null
    },
    upgrade(db) {
      const visits = db.createObjectStore('visits', { keyPath: 'id', autoIncrement: true })
      visits.createIndex('ts', 'ts')
      visits.createIndex('domain', 'domain')
      visits.createIndex('query', 'query')
      visits.createIndex('viaQuery', 'viaQuery')

      const websites = db.createObjectStore('websites', { keyPath: 'domain' })
      websites.createIndex('firstSeen', 'firstSeen')
      websites.createIndex('lastSeen', 'lastSeen')

      const keywords = db.createObjectStore('keywords', { keyPath: 'key' })
      keywords.createIndex('firstSeen', 'firstSeen')
      keywords.createIndex('lastSeen', 'lastSeen')

      const favorites = db.createObjectStore('favorites', { keyPath: 'id' })
      favorites.createIndex('ts', 'ts')
      favorites.createIndex('kind', 'kind')
    },
  })
  dbPromise.catch(() => {
    dbPromise = null
  })
  return dbPromise
}

// ---------- 写入 ----------

export async function addVisit(v: Visit): Promise<number> {
  const db = await getDB()
  return db.add('visits', v)
}

export async function patchVisit(id: number, patch: Partial<Visit>): Promise<Visit | undefined> {
  const db = await getDB()
  const tx = db.transaction('visits', 'readwrite')
  const v = await tx.store.get(id)
  if (v) {
    Object.assign(v, patch)
    await tx.store.put(v)
  }
  await tx.done
  return v
}

/** 每次访问更新网站档案（一个域名一份） */
export async function upsertWebsite(domain: string, title: string, isHome: boolean, ts: number): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('websites', 'readwrite')
  const w = await tx.store.get(domain)
  if (w) {
    w.firstSeen = Math.min(w.firstSeen, ts)
    w.lastSeen = Math.max(w.lastSeen, ts)
    w.visitCount += 1
    if (title && isHome) w.homepageTitle = title
    if (!w.title && title) w.title = title
    await tx.store.put(w)
  } else {
    await tx.store.put({
      domain,
      title,
      homepageTitle: isHome && title ? title : undefined,
      firstSeen: ts,
      lastSeen: ts,
      visitCount: 1,
    })
  }
  await tx.done
}

/** Title 往往在 commit 之后才就绪，补写到网站档案（不增加访问次数） */
export async function updateWebsiteTitle(domain: string, title: string, isHome: boolean): Promise<void> {
  if (!title) return
  const db = await getDB()
  const tx = db.transaction('websites', 'readwrite')
  const w = await tx.store.get(domain)
  if (w) {
    if (isHome) {
      w.homepageTitle = title
      w.title = title
    }
    if (!w.title) w.title = title
    await tx.store.put(w)
  }
  await tx.done
}

/** count=false：回到已有 SERP（后退、翻页、刷新）时只更新最近时间，不增加搜索次数 */
export async function upsertKeyword(
  key: string,
  display: string,
  ts: number,
  fromDomain?: string,
  count = true,
  parentKey?: string,
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('keywords', 'readwrite')
  const k = await tx.store.get(key)
  const validParent = parentKey && parentKey !== key ? parentKey : undefined
  if (k) {
    k.lastSeen = ts
    if (count) k.searchCount += 1
    if (fromDomain && !k.fromDomain) k.fromDomain = fromDomain
    if (validParent && !k.parentKey) k.parentKey = validParent
    await tx.store.put(k)
  } else {
    await tx.store.put({
      key,
      display,
      firstSeen: ts,
      lastSeen: ts,
      searchCount: 1,
      fromDomain,
      parentKey: validParent,
    })
  }
  await tx.done
}

/** 在研究工具里查询了一个关键词（不增加 Google 搜索次数） */
export async function upsertToolKeyword(
  key: string,
  display: string,
  ts: number,
  tool: string,
  fromDomain?: string,
  parentKey?: string,
): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('keywords', 'readwrite')
  const k = await tx.store.get(key)
  if (k) {
    k.lastSeen = ts
    k.toolCount = (k.toolCount ?? 0) + 1
    k.tools = [...new Set([...(k.tools ?? []), tool])]
    if (fromDomain && !k.fromDomain) k.fromDomain = fromDomain
    if (parentKey && parentKey !== key) k.parentKey ??= parentKey
    await tx.store.put(k)
  } else {
    await tx.store.put({ key, display, firstSeen: ts, lastSeen: ts, searchCount: 0, toolCount: 1, tools: [tool], fromDomain,
      parentKey: parentKey && parentKey !== key ? parentKey : undefined })
  }
  await tx.done
}

/** 补写关键词的衍生父词或来源网站（不增加查询次数） */
export async function setKeywordOrigin(key: string, parentKey?: string, fromDomain?: string): Promise<void> {
  const validParent = parentKey && parentKey !== key ? parentKey : undefined
  if (!validParent && !fromDomain) return
  const db = await getDB()
  const tx = db.transaction('keywords', 'readwrite')
  const k = await tx.store.get(key)
  if (k) {
    let changed = false
    if (validParent && !k.parentKey) {
      k.parentKey = validParent
      changed = true
    }
    if (fromDomain && !k.fromDomain) {
      k.fromDomain = fromDomain
      changed = true
    }
    if (changed) await tx.store.put(k)
  }
  await tx.done
}

/** 把网站的「首次分析来自关键词」从种子词改成更具体的行关键词 */
export async function refineAnalyzedVia(domain: string, from: string | undefined, to: string): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('websites', 'readwrite')
  const w = await tx.store.get(domain)
  if (w && (w.analyzedVia === undefined || w.analyzedVia === from)) {
    w.analyzedVia = to
    await tx.store.put(w)
  }
  await tx.done
}

/** 在研究工具里分析了一个网站：没打开过也建档，visitCount 为 0 */
export async function upsertAnalyzedSite(domain: string, ts: number, viaQuery?: string): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('websites', 'readwrite')
  const w = await tx.store.get(domain)
  if (w) {
    w.analyzedCount = (w.analyzedCount ?? 0) + 1
    w.firstAnalyzed ??= ts
    w.lastAnalyzed = ts
    w.analyzedVia ??= viaQuery
    w.firstSeen = Math.min(w.firstSeen, ts)
    w.lastSeen = Math.max(w.lastSeen, ts)
    await tx.store.put(w)
  } else {
    await tx.store.put({
      domain,
      title: '',
      firstSeen: ts,
      lastSeen: ts,
      visitCount: 0,
      analyzedCount: 1,
      firstAnalyzed: ts,
      lastAnalyzed: ts,
      analyzedVia: viaQuery,
    })
  }
  await tx.done
}

export async function putFavorite(f: Favorite): Promise<void> {
  const db = await getDB()
  await db.put('favorites', f)
}

/** 更新收藏/机会池条目的状态、备注或标签 */
export async function patchFavorite(
  id: string,
  patch: Partial<Pick<Favorite, 'status' | 'note' | 'tags'>>,
): Promise<Favorite | undefined> {
  const db = await getDB()
  const tx = db.transaction('favorites', 'readwrite')
  const f = await tx.store.get(id)
  if (f) {
    if (patch.status !== undefined) f.status = patch.status
    if (patch.note !== undefined) f.note = patch.note
    if (patch.tags !== undefined) f.tags = patch.tags
    await tx.store.put(f)
  }
  await tx.done
  return f
}

export async function deleteFavorite(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('favorites', id)
}

/** 删除某个域名的网站档案与历史访问记录（不含 SERP 和工具页），用于一键排除噪音域名 */
export async function purgeDomainRecords(domain: string): Promise<number> {
  return purgeDomainsBatch([domain])
}

/** 单事务批量删除多个噪音域名的网站档案与历史访问记录 */
export async function purgeDomainsBatch(domains: string[]): Promise<number> {
  const unique = [...new Set(domains.map((d) => d.trim().toLowerCase()).filter(Boolean))]
  if (!unique.length) return 0
  const db = await getDB()
  const tx = db.transaction(['visits', 'websites', 'favorites'], 'readwrite')
  const visitsStore = tx.objectStore('visits')
  const domainIndex = visitsStore.index('domain')
  let removed = 0
  for (const domain of unique) {
    await tx.objectStore('websites').delete(domain)
    await tx.objectStore('favorites').delete(`site:${domain}`)
    const matches = await domainIndex.getAll(domain)
    for (const v of matches) {
      if (!v.query && !v.tool && v.id !== undefined) {
        await visitsStore.delete(v.id)
        removed++
      }
    }
  }
  await tx.done
  return removed
}

/** 单事务批量删除杂词关键词档案、收藏及其搜索/查词访问记录 */
export async function purgeKeywordsBatch(keys: string[]): Promise<number> {
  const unique = new Set(keys.map((k) => k.trim().toLowerCase()).filter(Boolean))
  if (!unique.size) return 0
  const db = await getDB()
  const tx = db.transaction(['visits', 'keywords', 'favorites'], 'readwrite')
  const visitsStore = tx.objectStore('visits')
  for (const key of unique) {
    await tx.objectStore('keywords').delete(key)
    await tx.objectStore('favorites').delete(`keyword:${key}`)
  }
  let removed = 0
  const allVisits = await visitsStore.getAll()
  for (const v of allVisits) {
    if ((v.query && unique.has(v.query)) || (v.toolKeyword && unique.has(v.toolKeyword))) {
      if (v.id !== undefined) {
        await visitsStore.delete(v.id)
        removed++
      }
    } else if (v.viaQuery && unique.has(v.viaQuery)) {
      await visitsStore.put({ ...v, viaQuery: undefined, viaConfidence: 'none' })
    }
  }
  await tx.done
  return removed
}

// ---------- 读取 ----------

export async function getVisit(id: number): Promise<Visit | undefined> {
  return (await getDB()).get('visits', id)
}

export async function getWebsite(domain: string): Promise<Website | undefined> {
  return (await getDB()).get('websites', domain)
}

export async function getKeyword(key: string): Promise<Keyword | undefined> {
  return (await getDB()).get('keywords', key)
}

export async function getFavorite(id: string): Promise<Favorite | undefined> {
  return (await getDB()).get('favorites', id)
}

export async function visitsBetween(from: number, to: number): Promise<Visit[]> {
  return (await getDB()).getAllFromIndex('visits', 'ts', IDBKeyRange.bound(from, to, false, true))
}

export async function allVisits(): Promise<Visit[]> {
  return (await getDB()).getAll('visits')
}

export async function visitsByDomain(domain: string): Promise<Visit[]> {
  return (await getDB()).getAllFromIndex('visits', 'domain', domain)
}

export async function visitsViaQuery(key: string): Promise<Visit[]> {
  return (await getDB()).getAllFromIndex('visits', 'viaQuery', key)
}

export async function searchesOf(key: string): Promise<Visit[]> {
  return (await getDB()).getAllFromIndex('visits', 'query', key)
}

export async function allWebsites(): Promise<Website[]> {
  return (await getDB()).getAll('websites')
}

export async function allKeywords(): Promise<Keyword[]> {
  return (await getDB()).getAll('keywords')
}

export async function allFavorites(): Promise<Favorite[]> {
  return (await getDB()).getAll('favorites')
}

/** 可随备份跨浏览器迁移的配置项（排除临时暂停时间与上次导出时间） */
export type PortableSettings = Pick<
  Settings,
  'excludeDomains' | 'inferWindowMinutes' | 'dailyGoalKeywords' | 'dailyGoalSites'
>

function pickPortableSettings(raw: Partial<Settings> | undefined): PortableSettings | undefined {
  if (!raw) return undefined
  const out: Partial<PortableSettings> = {}
  if (Array.isArray(raw.excludeDomains)) {
    out.excludeDomains = [...new Set(raw.excludeDomains.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim().toLowerCase()))]
  }
  if (typeof raw.inferWindowMinutes === 'number' && Number.isInteger(raw.inferWindowMinutes) && raw.inferWindowMinutes >= 1 && raw.inferWindowMinutes <= 240) {
    out.inferWindowMinutes = raw.inferWindowMinutes
  }
  if (typeof raw.dailyGoalKeywords === 'number' && Number.isInteger(raw.dailyGoalKeywords) && raw.dailyGoalKeywords >= 1 && raw.dailyGoalKeywords <= 500) {
    out.dailyGoalKeywords = raw.dailyGoalKeywords
  }
  if (typeof raw.dailyGoalSites === 'number' && Number.isInteger(raw.dailyGoalSites) && raw.dailyGoalSites >= 1 && raw.dailyGoalSites <= 500) {
    out.dailyGoalSites = raw.dailyGoalSites
  }
  if (
    out.excludeDomains === undefined &&
    out.inferWindowMinutes === undefined &&
    out.dailyGoalKeywords === undefined &&
    out.dailyGoalSites === undefined
  ) {
    return undefined
  }
  return {
    excludeDomains: out.excludeDomains ?? [...DEFAULT_SETTINGS.excludeDomains],
    inferWindowMinutes: out.inferWindowMinutes ?? DEFAULT_SETTINGS.inferWindowMinutes,
    dailyGoalKeywords: out.dailyGoalKeywords ?? DEFAULT_SETTINGS.dailyGoalKeywords,
    dailyGoalSites: out.dailyGoalSites ?? DEFAULT_SETTINGS.dailyGoalSites,
  }
}

async function readLocalSettings(): Promise<Settings | undefined> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return undefined
  const r = await chrome.storage.local.get('settings')
  return { ...DEFAULT_SETTINGS, ...((r.settings as Partial<Settings> | undefined) ?? {}) }
}

/** 全量导出，用于备份 / 跨浏览器迁移（单只读事务保证四表快照一致，并附带可迁移设置） */
export async function exportAll(settingsOverride?: Partial<Settings>) {
  const db = await getDB()
  const tx = db.transaction(['visits', 'websites', 'keywords', 'favorites'], 'readonly')
  const [visits, websites, keywords, favorites] = await Promise.all([
    tx.objectStore('visits').getAll(),
    tx.objectStore('websites').getAll(),
    tx.objectStore('keywords').getAll(),
    tx.objectStore('favorites').getAll(),
    tx.done,
  ])
  const rawSettings = settingsOverride ?? (await readLocalSettings())
  const settings = pickPortableSettings(rawSettings)
  return {
    app: 'signaltrail' as const,
    dbVersion: DB_VERSION,
    exportedAt: new Date().toISOString(),
    visits,
    websites,
    keywords,
    favorites,
    ...(settings ? { settings } : {}),
  }
}

// ---------- 导入 / 清空 ----------

/** 导入用的备份结构（exportAll 的输出） */
export interface Backup {
  app: 'signaltrail'
  dbVersion?: number
  exportedAt?: string
  visits: Visit[]
  websites: Website[]
  keywords: Keyword[]
  favorites: Favorite[]
  settings?: PortableSettings
}

/** merge：与现有数据合并；replace：先清空再导入 */
export type ImportMode = 'merge' | 'replace'

export interface ImportResult {
  visitsAdded: number
  visitsSkipped: number
  websites: number
  keywords: number
  favorites: number
  settingsImported?: boolean
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null

/** 校验并规整备份文件，不合法时抛出中文错误信息 */
export function parseBackup(data: unknown): Backup {
  if (!isObj(data) || data.app !== 'signaltrail') throw new Error('不是 SignalTrail 的备份文件')
  if (typeof data.dbVersion === 'number' && data.dbVersion > DB_VERSION) {
    throw new Error(`备份来自更新的版本（数据库 v${data.dbVersion}），请先升级扩展`)
  }
  const arr = <T>(k: string, ok: (x: Record<string, unknown>) => boolean): T[] => {
    const v = data[k] ?? []
    if (!Array.isArray(v)) throw new Error(`备份中的 ${k} 不是数组`)
    return v.filter((x): x is Record<string, unknown> => isObj(x) && ok(x)) as T[]
  }
  const settings = isObj(data.settings) ? pickPortableSettings(data.settings as Partial<Settings>) : undefined
  return {
    app: 'signaltrail',
    dbVersion: typeof data.dbVersion === 'number' ? data.dbVersion : undefined,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : undefined,
    visits: arr<Visit>('visits', (x) => typeof x.url === 'string' && typeof x.ts === 'number'),
    websites: arr<Website>('websites', (x) => typeof x.domain === 'string'),
    keywords: arr<Keyword>('keywords', (x) => typeof x.key === 'string'),
    favorites: arr<Favorite>('favorites', (x) => typeof x.id === 'string'),
    ...(settings ? { settings } : {}),
  }
}

/** 访问去重键：同一 URL 同一时刻视为同一次访问 */
export const visitKey = (v: Pick<Visit, 'url' | 'ts'>) => `${v.ts}|${v.url}`

const minDef = (a: number | undefined, b: number | undefined) =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b)
const maxDef = (a: number | undefined, b: number | undefined) =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b)

/**
 * 合并网站档案。计数取较大值而不是相加：重复导入同一份备份不会翻倍。
 * 标题优先保留现有的，没有时用导入的。
 */
export function mergeWebsite(cur: Website | undefined, inc: Website): Website {
  if (!cur) return inc
  return {
    ...inc,
    ...cur,
    title: cur.title || inc.title,
    homepageTitle: cur.homepageTitle || inc.homepageTitle,
    firstSeen: minDef(cur.firstSeen, inc.firstSeen)!,
    lastSeen: maxDef(cur.lastSeen, inc.lastSeen)!,
    visitCount: Math.max(cur.visitCount ?? 0, inc.visitCount ?? 0),
    analyzedCount: maxDef(cur.analyzedCount, inc.analyzedCount),
    firstAnalyzed: minDef(cur.firstAnalyzed, inc.firstAnalyzed),
    lastAnalyzed: maxDef(cur.lastAnalyzed, inc.lastAnalyzed),
    analyzedVia: cur.analyzedVia ?? inc.analyzedVia,
  }
}

/** 合并关键词。display / fromDomain / parentKey 跟随更早的首次搜索，计数取较大值 */
export function mergeKeyword(cur: Keyword | undefined, inc: Keyword): Keyword {
  if (!cur) return inc
  const incEarlier = (inc.firstSeen ?? Infinity) < (cur.firstSeen ?? Infinity)
  const first = incEarlier ? inc : cur
  const other = incEarlier ? cur : inc
  return {
    ...other,
    ...first,
    display: first.display || other.display,
    fromDomain: first.fromDomain ?? other.fromDomain,
    parentKey: first.parentKey ?? other.parentKey,
    firstSeen: minDef(cur.firstSeen, inc.firstSeen)!,
    lastSeen: maxDef(cur.lastSeen, inc.lastSeen)!,
    searchCount: Math.max(cur.searchCount ?? 0, inc.searchCount ?? 0),
    toolCount: maxDef(cur.toolCount, inc.toolCount),
    tools: cur.tools || inc.tools ? [...new Set([...(cur.tools ?? []), ...(inc.tools ?? [])])] : undefined,
  }
}

/**
 * 幂等合并机会池收藏条目：
 * - 状态/标题/链接以较新 ts 为准，但不拿空值覆盖已有值
 * - 备注保留较新的非空备注，避免旧备份清空新备注
 * - 标签取去重并集，上下文补齐缺失字段
 */
export function mergeFavorite(cur: Favorite | undefined, inc: Favorite): Favorite {
  if (!cur) return inc
  const incNewer = inc.ts > cur.ts
  const newer = incNewer ? inc : cur
  const older = incNewer ? cur : inc
  const tags = [...new Set([...(cur.tags ?? []), ...(inc.tags ?? [])])]
  const newerNote = newer.note?.trim() ? newer.note : undefined
  const olderNote = older.note?.trim() ? older.note : undefined
  const mergedContext = {
    ...(older.context ?? {}),
    ...(newer.context ?? {}),
    viaQuery: newer.context?.viaQuery ?? older.context?.viaQuery,
    viaConfidence: newer.context?.viaConfidence ?? older.context?.viaConfidence,
    fromDomain: newer.context?.fromDomain ?? older.context?.fromDomain,
  }
  return {
    ...older,
    ...newer,
    ts: Math.max(cur.ts, inc.ts),
    title: newer.title || older.title,
    url: newer.url || older.url,
    status: newer.status ?? older.status,
    note: newerNote ?? olderNote,
    tags: tags.length > 0 ? tags : undefined,
    context: mergedContext,
  }
}

/** 幂等合并可迁移设置：merge 时排除域名取并集，其余字段在当前仍为默认值时采用备份值 */
export function mergeSettings(cur: Settings, inc: PortableSettings, mode: ImportMode): Settings {
  if (mode === 'replace') {
    return {
      ...cur,
      excludeDomains: [...inc.excludeDomains],
      inferWindowMinutes: inc.inferWindowMinutes,
      dailyGoalKeywords: inc.dailyGoalKeywords,
      dailyGoalSites: inc.dailyGoalSites,
    }
  }
  return {
    ...cur,
    excludeDomains: [...new Set([...cur.excludeDomains, ...inc.excludeDomains])],
    inferWindowMinutes:
      cur.inferWindowMinutes === DEFAULT_SETTINGS.inferWindowMinutes ? inc.inferWindowMinutes : cur.inferWindowMinutes,
    dailyGoalKeywords:
      cur.dailyGoalKeywords === DEFAULT_SETTINGS.dailyGoalKeywords ? inc.dailyGoalKeywords : cur.dailyGoalKeywords,
    dailyGoalSites:
      cur.dailyGoalSites === DEFAULT_SETTINGS.dailyGoalSites ? inc.dailyGoalSites : cur.dailyGoalSites,
  }
}

/**
 * 规划要新增的访问：跳过已存在（url+ts 相同）的记录，并给出旧 id → 新 id 的映射需求。
 * 返回按 ts 排序的待插入列表（去掉 id），以及被跳过的旧 id → 现有 id。
 */
export function planVisits(
  existing: Pick<Visit, 'id' | 'url' | 'ts'>[],
  incoming: Visit[],
): { toAdd: Visit[]; skipped: Map<number, number | undefined> } {
  const have = new Map<string, number | undefined>()
  for (const v of existing) have.set(visitKey(v), v.id)
  const toAdd: Visit[] = []
  const skipped = new Map<number, number | undefined>()
  const sorted = [...incoming].sort((a, b) => a.ts - b.ts || (a.id ?? 0) - (b.id ?? 0))
  for (const v of sorted) {
    const k = visitKey(v)
    if (have.has(k)) {
      if (v.id !== undefined) skipped.set(v.id, have.get(k))
      continue
    }
    have.set(k, undefined) // 备份内部重复也只导入一次
    toAdd.push(v)
  }
  return { toAdd, skipped }
}

/**
 * 导入 exportAll 生成的备份。访问会重新分配 id，sourceVisitId 随之重映射（找不到来源时去掉）。
 * merge 模式下全表幂等：重复导入同一份备份不会重复记录、不会翻倍计数、不会覆盖较新的机会池备注/标签。
 */
export async function importAll(data: unknown, mode: ImportMode = 'merge'): Promise<ImportResult> {
  const b = parseBackup(data)
  const db = await getDB()
  const tx = db.transaction(['visits', 'websites', 'keywords', 'favorites'], 'readwrite')
  if (mode === 'replace') {
    await Promise.all([
      tx.objectStore('visits').clear(),
      tx.objectStore('websites').clear(),
      tx.objectStore('keywords').clear(),
      tx.objectStore('favorites').clear(),
    ])
  }

  const visits = tx.objectStore('visits')
  const existing = mode === 'replace' ? [] : await visits.getAll()
  const existingByKey = new Map<string, Visit>()
  for (const v of existing) existingByKey.set(visitKey(v), v)

  const { toAdd, skipped } = planVisits(existing, b.visits)
  const idMap = new Map<number, number | undefined>(skipped)
  const added: { newId: number; v: Visit; oldSource?: number }[] = []
  for (const v of toAdd) {
    const { id: oldId, sourceVisitId, ...rest } = v
    const newId = await visits.add(rest as Visit)
    if (oldId !== undefined) idMap.set(oldId, newId)
    added.push({ newId, v: rest as Visit, oldSource: sourceVisitId })
  }
  for (const a of added) {
    if (a.oldSource === undefined) continue
    const src = idMap.get(a.oldSource)
    if (src !== undefined) await visits.put({ ...a.v, id: a.newId, sourceVisitId: src })
  }

  // 对已存在但被跳过的访问，幂等回填后补齐的 title 与更大的 dwellMs
  if (mode === 'merge') {
    for (const v of b.visits) {
      const cur = existingByKey.get(visitKey(v))
      if (!cur) continue
      const nextTitle = cur.title || v.title
      const nextDwell = maxDef(cur.dwellMs, v.dwellMs)
      if (nextTitle !== cur.title || nextDwell !== cur.dwellMs) {
        const updated = { ...cur, title: nextTitle, dwellMs: nextDwell }
        existingByKey.set(visitKey(v), updated)
        await visits.put(updated)
      }
    }
  }

  const websites = tx.objectStore('websites')
  for (const w of b.websites) await websites.put(mergeWebsite(await websites.get(w.domain), w))
  const keywords = tx.objectStore('keywords')
  for (const k of b.keywords) await keywords.put(mergeKeyword(await keywords.get(k.key), k))

  // 合并导入时按合并后的全量访问记录重算计数下限，避免两台设备合并后计数少于实际访问条数
  if (mode === 'merge' && toAdd.length > 0) {
    const mergedVisits = await visits.getAll()
    const siteVisits = new Map<string, number>()
    const siteAnalyzed = new Map<string, number>()
    const kwSearches = new Map<string, number>()
    const kwTools = new Map<string, number>()
    for (const v of mergedVisits) {
      if (v.tool) {
        if (v.toolDomain) siteAnalyzed.set(v.toolDomain, (siteAnalyzed.get(v.toolDomain) ?? 0) + 1)
        if (v.toolKeyword) kwTools.set(v.toolKeyword, (kwTools.get(v.toolKeyword) ?? 0) + 1)
      } else if (v.query) {
        kwSearches.set(v.query, (kwSearches.get(v.query) ?? 0) + 1)
      } else {
        siteVisits.set(v.domain, (siteVisits.get(v.domain) ?? 0) + 1)
      }
    }
    for (const [domain, count] of siteVisits) {
      const w = await websites.get(domain)
      if (w && w.visitCount < count) await websites.put({ ...w, visitCount: count })
    }
    for (const [domain, count] of siteAnalyzed) {
      const w = await websites.get(domain)
      if (w && (w.analyzedCount ?? 0) < count) await websites.put({ ...w, analyzedCount: count })
    }
    for (const [key, count] of kwSearches) {
      const k = await keywords.get(key)
      if (k && k.searchCount < count) await keywords.put({ ...k, searchCount: count })
    }
    for (const [key, count] of kwTools) {
      const k = await keywords.get(key)
      if (k && (k.toolCount ?? 0) < count) await keywords.put({ ...k, toolCount: count })
    }
  }

  const favorites = tx.objectStore('favorites')
  for (const f of b.favorites) {
    if (mode === 'replace') await favorites.put(f)
    else await favorites.put(mergeFavorite(await favorites.get(f.id), f))
  }
  await tx.done

  let settingsImported = false
  if (b.settings && typeof chrome !== 'undefined' && chrome.storage?.local) {
    const cur = (await readLocalSettings()) ?? { ...DEFAULT_SETTINGS }
    const merged = mergeSettings(cur, b.settings, mode)
    await chrome.storage.local.set({ settings: merged })
    settingsImported = true
  }

  return {
    visitsAdded: toAdd.length,
    visitsSkipped: b.visits.length - toAdd.length,
    websites: b.websites.length,
    keywords: b.keywords.length,
    favorites: b.favorites.length,
    settingsImported,
  }
}

/** 清空全部记录（不含设置） */
export async function clearAll(): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['visits', 'websites', 'keywords', 'favorites'], 'readwrite')
  await Promise.all([
    tx.objectStore('visits').clear(),
    tx.objectStore('websites').clear(),
    tx.objectStore('keywords').clear(),
    tx.objectStore('favorites').clear(),
    tx.done,
  ])
}
