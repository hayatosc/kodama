import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite-plus'
import { svgo } from './tools/svgo.ts'

export default defineConfig({
  optimizeDeps: { include: ['parse5', 'pdfjs-dist', 'csv-parse/browser/esm/sync'] },
  environments: {
    ssr: {
      optimizeDeps: {
        exclude: [
          'svelte',
          '@sveltejs/kit',
          '@lucide/svelte',
          'bits-ui',
          'svelte-toolbelt',
          'runed',
        ],
      },
    },
  },
  plugins: [
    svgo(),
    tailwindcss(),
    sveltekit({
      adapter: adapter(),
      experimental: { remoteFunctions: true },
      compilerOptions: {
        runes: ({ filename }: { filename: string }) =>
          filename.split(/[/\\]/).includes('node_modules') ? undefined : true,
      },
    }),
  ],
})
