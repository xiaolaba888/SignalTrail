import { useCallback, useEffect, useState } from 'react'
import { allFavorites, allKeywords, allVisits, allWebsites, visitsBetween } from '../lib/db'
import { nextDay } from '../lib/stats'
import { DEFAULT_SETTINGS, type Favorite, type Keyword, type LinkConfidence, type Settings, type Visit, type Website } from '../lib/types'

export interface AllData {
  websites: Website[]
  keywords: Keyword[]
  favorites: Favorite[]
  keywordMap: Map<string, Keyword>
  favIds: Set<string>
  settings: Settings
}

/** 看板全局数据（档案级，体量小），收藏变化后调用 reload */
export function useAllData() {
  const [data, setData] = useState<AllData | null>(null)
  const reload = useCallback(async () => {
    const [websites, keywords, favorites, rawSet] = await Promise.all([
      allWebsites(),
      allKeywords(),
      allFavorites(),
      chrome.storage.local.get('settings'),
    ])
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      ...((rawSet.settings as Partial<Settings> | undefined) ?? {}),
    }
    setData({
      websites,
      keywords,
      favorites,
      keywordMap: new Map(keywords.map((k) => [k.key, k])),
      favIds: new Set(favorites.map((f) => f.id)),
      settings,
    })
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, reload }
}

export function useDayVisits(dayStart: number) {
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const reload = useCallback(async () => {
    setVisits(await visitsBetween(dayStart, nextDay(dayStart)))
  }, [dayStart])
  useEffect(() => {
    setVisits(null)
    void reload()
  }, [reload])
  return { visits, reload }
}

export function useAllVisits(enabled: boolean) {
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const reload = useCallback(async () => {
    setVisits(await allVisits())
  }, [])
  useEffect(() => {
    if (!enabled) return
    void reload()
  }, [enabled, reload])
  return { visits, reload }
}

export function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(ts)}`
}

export const CONFIDENCE_LABEL: Record<LinkConfidence, string> = {
  confirmed: '确认',
  inferred: '推测',
  none: '未知',
}
