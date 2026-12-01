/** Run UI unit tests in Node; components are exercised in Storybook. @module */
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite-plus'

// Unit tests run in Node; components are exercised in Storybook. The SvelteKit plugin compiles
// rune modules (`*.svelte.ts`) so their logic can be tested here too.
export default defineConfig({
  plugins: [sveltekit()],
  test: { include: ['src/**/*.test.ts'] },
})
