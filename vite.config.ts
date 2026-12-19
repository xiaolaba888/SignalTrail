import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { crx } from '@crxjs/vite-plugin'
import manifest from './manifest.config.ts'

export default defineConfig({
  plugins: [react(), crx({ manifest })],
  build: {
    // 看板页不在 manifest 里引用，需要显式作为入口打包
    rollupOptions: {
      input: {
        dashboard: 'src/dashboard/index.html',
      },
    },
    modulePreload: false,
  },
  server: {
    port: 5173,
    strictPort: true,
    cors: { origin: [/chrome-extension:\/\//] },
  },
})
