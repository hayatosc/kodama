/**
 * Global story setup: the app stylesheet, a light/dark switch on `data-theme`, and no toasts left
 * over from the previous story.
 *
 * @module
 */

import '../src/app/styles/index.css'
import { withThemeByDataAttribute } from '@storybook/addon-themes'
import { waitFor } from 'storybook/test'
import { dismissToast, listToasts } from '#shared/ui/toast/index.js'
import type { Preview } from '@storybook/sveltekit'

const preview: Preview = {
  // The toast list is module state, so it outlives the story that filled it.
  async beforeEach() {
    for (const item of listToasts()) dismissToast(item.id)
    await waitFor(() => {
      if (listToasts().length > 0) throw new Error('Toasts from the previous story remain')
    })
  },
  decorators: [
    withThemeByDataAttribute({
      themes: { light: 'light', dark: 'dark' },
      defaultTheme: 'light',
      attributeName: 'data-theme',
    }),
  ],
  parameters: {
    // The page background comes from the theme tokens, not Storybook's backgrounds addon.
    backgrounds: { disable: true },
    layout: 'centered',
    a11y: { test: 'error' },
    options: {
      storySort: {
        order: ['Introduction', 'Foundations', 'Primitives', 'Patterns', 'Kodama', 'Screens'],
      },
    },
  },
}

export default preview
