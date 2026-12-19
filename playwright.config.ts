import { defineConfig } from '@playwright/test'

// 端到端测试：把 dist/ 加载进 Playwright 自带的 Chromium（npm run e2e 会先构建）
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { trace: 'retain-on-failure' },
})
