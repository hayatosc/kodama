import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    projects: ['./vitest.worker.config.ts', './vitest.node.config.ts'],
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts', 'cli/**/*.ts'],
      exclude: ['**/*.test.ts', 'src/testing/**'],
      reporter: ['text', 'html'],
    },
  },
})
