import { defineConfig } from 'vitest/config'

// 测试只覆盖纯逻辑（src/lib），不加载 crx 插件
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
