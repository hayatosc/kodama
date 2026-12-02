/** SvelteKit and Tailwind compilation for the UI Worker and its Storybook. @module */
import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  environments: {
    // The adapter runs SSR in workerd, whose dependency optimizer would bundle these without the
    // Svelte plugin (leaving runes in `.svelte.js` files) and give `@sveltejs/kit` a second copy
    // whose `HttpError` the runtime does not recognize.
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
    tailwindcss(),
    sveltekit({
      // The UI Worker (wrangler.jsonc) with its service binding to the agents Worker.
      adapter: adapter(),
      // Reads and commands the screens call (`*.remote.ts`); streams stay `+server.ts` routes.
      experimental: { remoteFunctions: true },
      compilerOptions: {
        // Runes everywhere except dependencies, which may still use the legacy syntax.
        // The parameter is typed here because @rsvelte/vite-plugin-svelte's types import
        // CompileOptions from @rsvelte/compiler, which does not export it (the type lives in
        // @rsvelte/vite-plugin-svelte-native), so the contextual type is lost.
        runes: ({ filename }: { filename: string }) =>
          filename.split(/[/\\]/).includes('node_modules') ? undefined : true,
      },
    }),
  ],
})
