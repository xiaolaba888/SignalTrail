import { defineManifest } from '@crxjs/vite-plugin'
import pkg from './package.json' with { type: 'json' }

// Google 结果页的收藏按钮需要 content script；Chrome 的 match pattern 不支持通配顶级域名，
// 所以这里列出常用的 Google 域名。后台记录不依赖这个列表（任何 google.* 都能识别）。
const GOOGLE_HOSTS = [
  'www.google.com',
  'www.google.com.hk',
  'www.google.com.tw',
  'www.google.com.sg',
  'www.google.co.jp',
  'www.google.co.uk',
  'www.google.de',
  'www.google.fr',
  'www.google.ca',
  'www.google.com.au',
]

// 图标由 scripts/generate-icons.mjs 生成，放在 public/icons/（构建时原样复制到 dist/icons/）
const ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png',
}

export default defineManifest({
  manifest_version: 3,
  name: 'SignalTrail 寻迹',
  description: 'Follow every discovery. 自动记录研究过的网站与 Google 关键词，还原发现路径。',
  version: pkg.version,
  permissions: ['webNavigation', 'tabs', 'storage'],
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  icons: ICONS,
  action: {
    default_popup: 'src/popup/index.html',
    default_title: 'SignalTrail',
    default_icon: ICONS,
  },
  options_page: 'src/options/index.html',
  commands: {
    'quick-favorite': {
      description: '一键将当前网站或关键词收入机会池',
    },
    'quick-drop': {
      description: '一键将当前网站或关键词标记为已放弃',
    },
  },
  content_scripts: [
    {
      matches: GOOGLE_HOSTS.map((h) => `https://${h}/search*`),
      js: ['src/content/serp.ts'],
      run_at: 'document_idle',
    },
    {
      // 研究工具：点击关键词列表里的域名、或复制/选中关键词时记录上下文
      matches: [
        'https://sim.3ue.co/*',
        'https://pro.similarweb.com/*',
        'https://sem.3ue.co/*',
        'https://*.semrush.com/*',
      ],
      js: ['src/content/tool.ts'],
      run_at: 'document_idle',
    },
  ],
})
