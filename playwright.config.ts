import { defineConfig } from 'playwright/test'

/**
 * 前端浏览器 E2E（真实 Fastify + SQLite + 构建后的 React 应用 + Chromium）。
 *
 * 运行：`pnpm run test:browser`（会先构建前端）。
 * 该套件与 `pnpm test`（vitest）分离：`tests/e2e/browser/**` 已在 vitest exclude 中。
 * 首次使用需准备浏览器：`pnpm exec playwright install chromium`（本机已安装）。
 */
const outputRoot = process.env.SEW_E2E_OUTPUT_DIR ?? 'test-results/e2e-artifacts/test-results'
const reportFile = process.env.SEW_E2E_REPORT ?? 'test-results/e2e-artifacts/report.json'

export default defineConfig({
  testDir: './tests/e2e/browser',
  testMatch: /.*\.spec\.ts$/,
  // 以 _ 开头的临时审计/排查脚本不纳入正式套件（如本地探索用 spec）
  testIgnore: '**/_*.spec.ts',
  outputDir: outputRoot,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: false,
  reporter: [['list'], ['json', { outputFile: reportFile }]],
  use: {
    browserName: 'chromium',
    headless: true,
    locale: 'zh-CN',
    timezoneId: 'UTC',
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
})
