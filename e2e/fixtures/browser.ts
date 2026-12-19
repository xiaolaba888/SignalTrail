/**
 * 共用的浏览器启动与 IndexedDB 读取工具。每个 spec 文件各自启动一个带扩展的 Chromium（全新 profile）。
 * 全程离线：所有域名都被 --host-resolver-rules 映射到本地 HTTPS 服务，并用 .test 探针确认后才继续。
 */
import { chromium, expect, type BrowserContext, type Page, type Worker } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CANARY_HOST, startServer, type FakeServer } from './server'

export const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist')

export interface Visit {
  id: number
  url: string
  domain: string
  title: string
  query?: string
  viaQuery?: string
  viaConfidence: string
  viaTool?: string
  tool?: string
  toolKeyword?: string
  toolDomain?: string
  sourceVisitId?: number
  dwellMs?: number
  transition: string
  transitionQualifiers: string[]
}

export type StoreName = 'visits' | 'websites' | 'keywords' | 'favorites'

export interface ExtensionEnv {
  server: FakeServer
  context: BrowserContext
  extId: string
  dbPage: Page
  readStore<T>(store: StoreName): Promise<T[]>
  /** 最近一条 url 完全匹配的访问 */
  lastVisit(url: string): Promise<Visit | undefined>
  pollVisit(url: string): Promise<Visit>
  close(): Promise<void>
}

async function waitForWorker(ctx: BrowserContext): Promise<Worker> {
  const existing = ctx.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'))
  return existing ?? ctx.waitForEvent('serviceworker', { predicate: (w) => w.url().startsWith('chrome-extension://') })
}

export async function launchExtension(): Promise<ExtensionEnv> {
  const server = await startServer()
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', // 新版 headless 支持扩展；headless shell 不支持
    headless: !process.env.HEADED,
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      // 所有域名都指向本地假站点，确保不访问真实网络
      `--host-resolver-rules=MAP * 127.0.0.1:${server.port}, EXCLUDE 127.0.0.1`,
      // 系统代理（如 Clash）会绕过 host-resolver-rules，必须关掉
      '--no-proxy-server',
      '--ignore-certificate-errors',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })
  // 先用 .test 探针确认流量到了本地假站点，再访问任何真实域名形式的 URL
  const probe = await context.newPage()
  const res = await probe.goto(`https://${CANARY_HOST}/`)
  if (res?.headers()['x-signaltrail-e2e'] !== '1') {
    await context.close()
    await server.close()
    throw new Error('host mapping not effective; refusing to continue')
  }
  await probe.close()

  const sw = await waitForWorker(context)
  const extId = new URL(sw.url()).host
  const dbPage = await context.newPage()
  await dbPage.goto(`chrome-extension://${extId}/src/dashboard/index.html`)

  const readStore = <T>(store: StoreName): Promise<T[]> =>
    dbPage.evaluate(
      (name) =>
        new Promise<unknown[]>((resolve, reject) => {
          const req = indexedDB.open('signaltrail')
          req.onerror = () => reject(req.error)
          req.onsuccess = () => {
            const db = req.result
            if (!db.objectStoreNames.contains(name)) {
              db.close()
              return resolve([])
            }
            const r = db.transaction(name).objectStore(name).getAll()
            r.onsuccess = () => {
              db.close()
              resolve(r.result)
            }
            r.onerror = () => reject(r.error)
          }
        }),
      store,
    ) as Promise<T[]>

  const lastVisit = async (url: string) => (await readStore<Visit>('visits')).filter((v) => v.url === url).at(-1)

  const pollVisit = async (url: string) => {
    await expect.poll(() => lastVisit(url), { message: `visit ${url} recorded` }).toBeTruthy()
    return (await lastVisit(url))!
  }

  return {
    server,
    context,
    extId,
    dbPage,
    readStore,
    lastVisit,
    pollVisit,
    close: async () => {
      await context.close()
      await server.close()
    },
  }
}

/** 打印访问记录（调试用） */
export function formatVisits(visits: Visit[]): string {
  return visits
    .map(
      (v) =>
        `#${v.id} ${v.url} [${v.transition}${v.transitionQualifiers.length ? '+' + v.transitionQualifiers.join(',') : ''}] ` +
        `query=${v.query ?? '-'} via=${v.viaQuery ?? '-'}/${v.viaConfidence}${v.viaTool ? ' viaTool=' + v.viaTool : ''}` +
        `${v.tool ? ` tool=${v.tool} kw=${v.toolKeyword ?? '-'} site=${v.toolDomain ?? '-'}` : ''} ` +
        `src=${v.sourceVisitId ?? '-'} title=${JSON.stringify(v.title)} dwell=${v.dwellMs ?? '-'}`,
    )
    .join('\n')
}
