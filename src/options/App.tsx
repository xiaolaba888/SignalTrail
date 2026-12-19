import { useEffect, useRef, useState } from 'react'
import { clearAll, exportAll, importAll, type ImportMode } from '../lib/db'
import { formatDay, NOISE_PRESETS } from '../lib/stats'
import { DEFAULT_SETTINGS, type Settings } from '../lib/types'

const MIN_WINDOW = 1
const MAX_WINDOW = 240

async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get('settings')
  return { ...DEFAULT_SETTINGS, ...((r.settings as Partial<Settings> | undefined) ?? {}) }
}

/** 一行一个域名；去掉协议、路径、端口、前导点，统一小写并去重 */
function parseDomains(text: string): string[] {
  const out = new Set<string>()
  for (const line of text.split(/[\n,，\s]+/)) {
    const d = line
      .trim()
      .toLowerCase()
      .replace(/^[a-z]+:\/\//, '')
      .replace(/[/?#:].*$/, '')
      .replace(/^\.+/, '')
    if (d) out.add(d)
  }
  return [...out]
}

type Status = { kind: 'ok' | 'err'; text: string } | null

export function App() {
  const [saved, setSaved] = useState<Settings | null>(null)
  const [domains, setDomains] = useState('')
  const [win, setWin] = useState('')
  const [goalKw, setGoalKw] = useState('10')
  const [goalSites, setGoalSites] = useState('5')
  const [status, setStatus] = useState<Status>(null)
  const [dataStatus, setDataStatus] = useState<Status>(null)
  const [mode, setMode] = useState<ImportMode>('merge')
  const [busy, setBusy] = useState(false)
  const [cmdKeys, setCmdKeys] = useState<Record<string, string>>({})
  const fileRef = useRef<HTMLInputElement>(null)

  const apply = (s: Settings) => {
    setSaved(s)
    setDomains(s.excludeDomains.join('\n'))
    setWin(String(s.inferWindowMinutes))
    setGoalKw(String(s.dailyGoalKeywords ?? 10))
    setGoalSites(String(s.dailyGoalSites ?? 5))
  }

  useEffect(() => {
    void loadSettings().then(apply)
    void chrome.commands?.getAll?.().then((cmds) => {
      const m: Record<string, string> = {}
      for (const c of cmds) {
        if (c.name) m[c.name] = c.shortcut || '未绑定'
      }
      setCmdKeys(m)
    })
  }, [])

  const winNum = Number(win)
  const goalKwNum = Number(goalKw)
  const goalSitesNum = Number(goalSites)
  const winValid = win.trim() !== '' && Number.isInteger(winNum) && winNum >= MIN_WINDOW && winNum <= MAX_WINDOW
  const goalValid =
    Number.isInteger(goalKwNum) &&
    goalKwNum >= 1 &&
    goalKwNum <= 500 &&
    Number.isInteger(goalSitesNum) &&
    goalSitesNum >= 1 &&
    goalSitesNum <= 500
  const dirty =
    !!saved &&
    (parseDomains(domains).join('\n') !== saved.excludeDomains.join('\n') ||
      winNum !== saved.inferWindowMinutes ||
      goalKwNum !== (saved.dailyGoalKeywords ?? 10) ||
      goalSitesNum !== (saved.dailyGoalSites ?? 5))

  const save = async () => {
    if (!winValid || !goalValid) return
    // 与已存的设置合并，保留本页不管理的字段
    const r = await chrome.storage.local.get('settings')
    const next: Settings = {
      ...DEFAULT_SETTINGS,
      ...((r.settings as Partial<Settings> | undefined) ?? {}),
      excludeDomains: parseDomains(domains),
      inferWindowMinutes: winNum,
      dailyGoalKeywords: goalKwNum,
      dailyGoalSites: goalSitesNum,
    }
    try {
      await chrome.storage.local.set({ settings: next })
      apply(next)
      setStatus({ kind: 'ok', text: '已保存' })
    } catch (e) {
      setStatus({ kind: 'err', text: `保存失败：${(e as Error).message}` })
    }
  }

  const reset = () => {
    setDomains(DEFAULT_SETTINGS.excludeDomains.join('\n'))
    setWin(String(DEFAULT_SETTINGS.inferWindowMinutes))
    setGoalKw(String(DEFAULT_SETTINGS.dailyGoalKeywords ?? 10))
    setGoalSites(String(DEFAULT_SETTINGS.dailyGoalSites ?? 5))
    setStatus(null)
  }

  const appendPreset = (presetDomains: string[]) => {
    const merged = [...new Set([...parseDomains(domains), ...presetDomains])]
    setDomains(merged.join('\n'))
    setStatus(null)
  }

  const onExport = async () => {
    setBusy(true)
    setDataStatus(null)
    try {
      const data = await exportAll()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `signaltrail-${formatDay(Date.now())}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      const r = await chrome.storage.local.get('settings')
      const cur: Settings = { ...DEFAULT_SETTINGS, ...((r.settings as Partial<Settings> | undefined) ?? {}) }
      await chrome.storage.local.set({ settings: { ...cur, lastExportedAt: Date.now() } })
      setDataStatus({
        kind: 'ok',
        text: `已导出 JSON 备份：访问 ${data.visits.length} 条，网站 ${data.websites.length}，关键词 ${data.keywords.length}，机会池 ${data.favorites.length}`,
      })
    } catch (e) {
      setDataStatus({ kind: 'err', text: `导出失败：${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }

  const onFile = async (file: File) => {
    setBusy(true)
    setDataStatus(null)
    try {
      const data: unknown = JSON.parse(await file.text())
      if (mode === 'replace' && !confirm('替换模式会先清空现有全部记录，再导入备份。确定继续？')) return
      const r = await importAll(data, mode)
      if (r.settingsImported) {
        apply(await loadSettings())
      }
      setDataStatus({
        kind: 'ok',
        text: `导入完成：新增访问 ${r.visitsAdded} 条（跳过重复 ${r.visitsSkipped} 条），网站 ${r.websites}，关键词 ${r.keywords}，机会池 ${r.favorites}${r.settingsImported ? '，已合并设置' : ''}`,
      })
    } catch (e) {
      const msg = e instanceof SyntaxError ? '文件不是有效的 JSON' : (e as Error).message
      setDataStatus({ kind: 'err', text: `导入失败：${msg}` })
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const wipe = async () => {
    if (!confirm('确定清空全部记录？访问、网站、关键词和收藏都会被删除，且无法恢复。建议先在看板里导出备份。')) return
    setBusy(true)
    try {
      await clearAll()
      setDataStatus({ kind: 'ok', text: '已清空全部数据' })
    } catch (e) {
      setDataStatus({ kind: 'err', text: `清空失败：${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="options">
      <div className="row" style={{ marginBottom: 14 }}>
        <h1 className="grow" style={{ margin: 0 }}>
          SignalTrail 设置<span className="muted">寻迹</span>
        </h1>
        <button onClick={() => { location.href = chrome.runtime.getURL('src/dashboard/index.html') }}>
          ← 返回看板
        </button>
      </div>

      <section className="card">
        <h2>记录</h2>
        <label htmlFor="exclude">排除域名</label>
        <div className="muted small">一行一个。同时排除其子域名，例如 example.com 也会排除 app.example.com。</div>
        <div className="actions">
          {NOISE_PRESETS.map((p) => (
            <button key={p.id} className="small" title={p.domains.join(', ')} onClick={() => appendPreset(p.domains)}>
              + {p.label}
            </button>
          ))}
        </div>
        <textarea
          id="exclude"
          value={domains}
          spellCheck={false}
          onChange={(e) => {
            setDomains(e.target.value)
            setStatus(null)
          }}
        />

        <label htmlFor="win">推测窗口（分钟）</label>
        <div className="muted small">
          没有观测到明确跳转时，在这段时间内访问的新网站会按时间推测关联到最近一次搜索，界面上标为「推测」。
        </div>
        <input
          id="win"
          type="number"
          min={MIN_WINDOW}
          max={MAX_WINDOW}
          step={1}
          value={win}
          onChange={(e) => {
            setWin(e.target.value)
            setStatus(null)
          }}
        />

        <label>每日研究目标（用于「趋势」目标线与弹窗进度）</label>
        <div className="actions">
          <span className="small muted">每日关键词</span>
          <input type="number" min={1} max={500} step={1} value={goalKw} onChange={(e) => { setGoalKw(e.target.value); setStatus(null) }} />
          <span className="small muted">每日网站</span>
          <input type="number" min={1} max={500} step={1} value={goalSites} onChange={(e) => { setGoalSites(e.target.value); setStatus(null) }} />
        </div>

        <div className="actions">
          <button className="primary" disabled={!saved || !winValid || !goalValid || !dirty} onClick={() => void save()}>
            保存
          </button>
          <button onClick={reset}>恢复默认</button>
          {!winValid || !goalValid ? (
            <span className="small err">
              推测窗口需为 {MIN_WINDOW}–{MAX_WINDOW} 的整数，每日目标需为 1–500 的整数
            </span>
          ) : dirty ? (
            <span className="small muted">有未保存的修改</span>
          ) : status ? (
            <span className={`small ${status.kind}`}>{status.text}</span>
          ) : saved ? (
            <span className="small muted">已是当前设置</span>
          ) : null}
        </div>
      </section>

      <section className="card">
        <h2>快捷键</h2>
        <div className="muted small">为避免与系统或其他插件冲突，全局快捷键默认不占用，点击下方按钮可按你的习惯自由绑定；绑定后在任意网页直接按即可，无需打开弹窗。</div>
        <div className="list small">
          <div className="item row">
            <kbd>{cmdKeys['quick-favorite'] || '未绑定'}</kbd>
            <span className="grow">一键将当前网站或关键词收入「机会池」（高潜候选）</span>
          </div>
          <div className="item row">
            <kbd>{cmdKeys['quick-drop'] || '未绑定'}</kbd>
            <span className="grow">一键将当前网站或关键词标记为「已放弃」</span>
          </div>
          <div className="item row">
            <kbd>/</kbd>
            <span className="grow">在看板页呼出跨天全局搜索</span>
          </div>
          <div className="item row">
            <kbd>Esc</kbd>
            <span className="grow">关闭全局搜索或打卡卡片弹窗</span>
          </div>
        </div>
        <div className="actions">
          <button className="primary" onClick={() => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}>
            去 Chrome 自定义快捷键
          </button>
        </div>
      </section>

      <section className="card">
        <h2>数据</h2>
        <div className="muted small">
          导出包含访问、网站、关键词、机会池及可迁移设置（排除域名、推测窗口、每日目标）。合并模式全表幂等：同一 URL、同一时间的访问跳过并回填标题/停留时长，计数取较大值并重算下限，机会池按较新时间合并且保留备注与标签并集，重复导入不会翻倍或丢数据。
        </div>
        <div className="actions">
          <button disabled={busy} onClick={() => void onExport()}>
            导出 JSON 备份
          </button>
          <select value={mode} onChange={(e) => setMode(e.target.value as ImportMode)} disabled={busy}>
            <option value="merge">合并到现有数据（幂等）</option>
            <option value="replace">替换现有数据</option>
          </select>
          <button className="primary" disabled={busy} onClick={() => fileRef.current?.click()}>
            导入 JSON 备份
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onFile(f)
            }}
          />
          <button className="danger" disabled={busy} onClick={() => void wipe()}>
            清空全部数据
          </button>
        </div>
        {dataStatus && <div className={`small ${dataStatus.kind}`}>{dataStatus.text}</div>}
      </section>
    </div>
  )
}
