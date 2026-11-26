import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Until @collidor/ui 3 and @collidor/struct 3 are published, develop against sibling checkouts:
//   locally  ../ui and ../../struct (this repo sits next to ui, struct sits one level up)
//   in CI    .siblings/ui and .siblings/struct (see .github/workflows)
// When none exist, the packages resolve from node_modules as usual.
const first = (...candidates: string[]) =>
  candidates.map((c) => resolve(__dirname, c)).find((c) => existsSync(c))
const ui = first('../ui/src/index.ts', '.siblings/ui/src/index.ts')
const structSrc = first('../../struct/src', '.siblings/struct/src')

const alias = [
  ...(ui
    ? [
        { find: /^@collidor\/ui\/tokens\.css$/, replacement: resolve(ui, '../tokens.css') },
        { find: /^@collidor\/ui$/, replacement: ui },
      ]
    : []),
  ...(structSrc
    ? [
        { find: /^@collidor\/struct\/form$/, replacement: resolve(structSrc, 'form/index.ts') },
        { find: /^@collidor\/struct$/, replacement: resolve(structSrc, 'index.ts') },
      ]
    : []),
]

export default defineConfig({
  // Lit reactive properties are accessors; native class fields would shadow them.
  esbuild: { tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } } },
  resolve: {
    alias,
    // one copy of Lit, whichever package imports it
    dedupe: ['lit', 'lit-html', '@lit/reactive-element'],
  },
  test: {
    environment: 'jsdom',
    // e2e/ holds Playwright specs, run by `pnpm e2e`
    include: ['src/**/*.spec.ts'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'CollidorUIForms',
      fileName: (format) => `index.${format === 'es' ? 'js' : 'cjs'}`,
      formats: ['es', 'cjs'],
    },
    rollupOptions: {
      external: [/^lit/, /^@lit\//, /^@collidor\//],
    },
  },
})
