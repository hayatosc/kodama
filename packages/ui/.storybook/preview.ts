import '../src/app/styles/fonts.css'
import '../src/app/styles/index.css'
import '../src/app/styles/fonts.css'
import { page } from '$app/state'
import { withThemeByDataAttribute } from '@storybook/addon-themes'
import { goto } from '@storybook/sveltekit/navigation.mock'
import { configure } from 'storybook/test'
import { clearToasts } from '#shared/ui/toast/index.js'
import type { Preview } from '@storybook/sveltekit'

configure({ asyncUtilTimeout: 5_000 })

const preview: Preview = {
  beforeEach({ parameters }) {
    clearToasts()
    const path = parameters['kodamaPath']
    if (typeof path === 'string') {
      page.url = new URL(path, location.href)
      page.state = {}
    }
    goto.mockImplementation(async (url, options) => {
      page.url = new URL(typeof url === 'string' ? url : url.href, location.href)
      page.state = options?.state ?? {}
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
    backgrounds: { disable: true },
    layout: 'centered',
    a11y: { test: 'error' },
  },
}

export default preview
