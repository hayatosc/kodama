/**
 * Global story setup: the app stylesheet, a light/dark switch on `data-theme`, and no toasts left
 * over from the previous story.
 *
 * @module
 */

import '../src/app/styles/index.css'
import { withThemeByDataAttribute } from '@storybook/addon-themes'
import { clearToasts } from '#shared/ui/toast/index.js'
import type { Preview } from '@storybook/sveltekit'

const preview: Preview = {
  // The toast list is module state. Waiting on dismissToast's timer fails when navigation drops it.
  beforeEach() {
    clearToasts()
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
