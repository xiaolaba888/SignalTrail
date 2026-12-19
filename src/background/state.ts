import { DEFAULT_SETTINGS, type GlobalState, type Settings, type TabState } from '../lib/types'

/**
 * 运行时状态放在 chrome.storage.session：
 * - Service Worker 休眠 / 重启后仍在（内存变量会丢）
 * - 浏览器关闭后清空（标签 ID 本来也会失效）
 */

const tabKey = (tabId: number) => `tab:${tabId}`

export async function getTab(tabId: number): Promise<TabState> {
  const k = tabKey(tabId)
  const r = await chrome.storage.session.get(k)
  return (r[k] as TabState | undefined) ?? {}
}

export async function setTab(tabId: number, s: TabState): Promise<void> {
  await chrome.storage.session.set({ [tabKey(tabId)]: s })
}

export async function removeTab(tabId: number): Promise<void> {
  await chrome.storage.session.remove(tabKey(tabId))
}

export async function getGlobal(): Promise<GlobalState> {
  const r = await chrome.storage.session.get('global')
  return (r.global as GlobalState | undefined) ?? {}
}

export async function setGlobal(g: GlobalState): Promise<void> {
  await chrome.storage.session.set({ global: g })
}

export async function getSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get('settings')
  return { ...DEFAULT_SETTINGS, ...((r.settings as Partial<Settings> | undefined) ?? {}) }
}
