import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsup'

const rootPkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  dependencies?: Record<string, string>
}
const external = Object.keys(rootPkg.dependencies ?? {})

export default defineConfig({
  entry: ['apps/server/src/index.ts'],
  outDir: 'apps/server/dist',
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  splitting: false,
  sourcemap: false,
  clean: true,
  dts: false,
  shims: false,
  external,
  noExternal: [/^@se-workflow\//],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
})
