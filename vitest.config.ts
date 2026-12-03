import { defineConfig } from 'vitest/config'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * Resolve TS-style `.js` import specifiers to their `.ts` source.
 *
 * The codebase uses `moduleResolution: NodeNext`, so source + tests import siblings with an
 * explicit `.js` extension (e.g. `import { ok } from '../../src/result.js'`). On disk the file
 * is `result.ts`. Vite/vitest does NOT swap `.js`→`.ts` for explicit-extension relative imports
 * by default, so without this plugin every test fails to load with "Cannot find module …/x.js".
 * This plugin rewrites a relative `*.js` specifier to the adjacent `*.ts` when it exists.
 */
function jsToTsResolver() {
  return {
    name: 'specker:js-to-ts',
    enforce: 'pre' as const,
    resolveId(source: string, importer: string | undefined) {
      if (!importer) return null
      const spec = source.split('?')[0] ?? source
      if ((spec.startsWith('./') || spec.startsWith('../')) && spec.endsWith('.js')) {
        const candidate = resolve(dirname(importer), `${spec.slice(0, -3)}.ts`)
        if (existsSync(candidate)) return candidate
      }
      return null
    },
  }
}

export default defineConfig({
  plugins: [jsToTsResolver()],
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: ['src/**/*.ts', 'packages/*/src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/types/**', 'src/**/index.ts'],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 60,
        statements: 70,
      },
    },
  },
})
