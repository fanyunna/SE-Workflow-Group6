import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * 前端构建 + 测试配置（DES-10、DES-12、DES-86）：
 * - 前端源码根：`src/web`（入口 `src/web/index.html`，由前端任务创建）；
 * - 前端产物目录：`dist/web`（由后端同源静态托管，见 src/server/app.ts）；
 * - 路由为哈希路由（`#/admin/login`、`#/books` 等），故 `base: './'` 即可，无需 history 回退配置；
 * - Vitest 根目录固定为项目根（**不是** `src/web`），以发现 `tests/` 下的单测与接口回归（DES-12、DES-86）。
 */
export default defineConfig({
  root: path.resolve(__dirname, 'src', 'web'),
  base: './',
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, 'dist', 'web'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: false,
      },
    },
  },
  test: {
    root: __dirname,
    include: ['tests/**/*.{test,spec}.ts', 'src/**/*.{test,spec}.ts'],
    environment: 'node',
    globals: false,
    testTimeout: 20000,
  },
});
