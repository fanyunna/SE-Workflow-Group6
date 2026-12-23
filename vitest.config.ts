import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@se-workflow/contracts': r('packages/contracts/src/index.ts'),
      '@se-workflow/core': r('packages/core/src/index.ts'),
      '@se-workflow/llm': r('packages/llm/src/index.ts'),
      '@se-workflow/context': r('packages/context/src/index.ts'),
      '@se-workflow/agents': r('packages/agents/src/index.ts'),
      '@se-workflow/workflow': r('packages/workflow/src/index.ts'),
      '@se-workflow/team': r('packages/team/src/index.ts'),
      '@se-workflow/history': r('packages/history/src/index.ts'),
      '@se-workflow/interaction': r('packages/interaction/src/index.ts'),
      '@se-workflow/workspace': r('packages/workspace/src/index.ts'),
      '@se-workflow/tools': r('packages/tools/src/index.ts'),
      '@se-workflow/storage': r('packages/storage/src/index.ts'),
      '@se-workflow/observability': r('packages/observability/src/index.ts'),
      '@se-workflow/test-support': r('packages/test-support/src/index.ts'),
      '@se-workflow/server': r('apps/server/src/index.ts'),
    },
  },
  test: {
    include: [
      'packages/*/tests/**/*.spec.ts',
      'apps/*/tests/**/*.spec.ts',
      'apps/*/tests/**/*.spec.tsx',
      'tests/**/*.spec.ts',
    ],
    exclude: ['node_modules', '**/dist', 'legacy/**', 'tests/e2e/browser/**'],
    environment: 'node',
    testTimeout: 45_000,
    hookTimeout: 45_000,
    pool: 'forks',
    reporters: ['default'],
  },
})
