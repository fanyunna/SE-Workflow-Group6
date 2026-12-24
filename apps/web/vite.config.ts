import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { devServerPort } from '../../scripts/dev-port.js'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))

function lucideLicense(): Plugin {
  return {
    name: 'lucide-license',
    apply: 'build',
    generateBundle() {
      const packageUrl = import.meta.resolve('lucide-react/package.json')
      const source = readFileSync(new URL('LICENSE', packageUrl))
      this.emitFile({ type: 'asset', fileName: 'licenses/lucide-react.txt', source })
    },
  }
}

export default defineConfig(({ command }) => ({
  root,
  base: '/',
  plugins: [react(), lucideLicense()],
  resolve: {
    alias: {
      '@se-workflow/contracts': fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${command === 'serve' ? devServerPort() : 3088}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
}))
