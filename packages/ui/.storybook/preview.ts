import '../src/app/styles/index.css'
import { withThemeByDataAttribute } from '@storybook/addon-themes'
import { clearToasts } from '#shared/ui/toast/index.js'
import type { Preview } from '@storybook/sveltekit'

const preview: Preview = {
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
