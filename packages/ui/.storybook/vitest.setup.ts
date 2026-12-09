/**
 * Story tests check the settled screen. `transition: none` and `animation: none` keep
 * `@starting-style` from holding a toast at opacity 0, which the query then treats as missing.
 * A story does not start while the preview is showing "No Preview".
 *
 * The placeholder markup stays in the page. Storybook shows it by putting `sb-show-nopreview` on
 * the body, and removes that class once the story is ready. Waiting on the element itself holds
 * every story for the whole deadline.
 *
 * @module
 */
import { beforeEach } from 'vite-plus/test'

beforeEach(async () => {
  const deadline = Date.now() + 10_000
  while (document.body.classList.contains('sb-show-nopreview') && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50))
})

const settled = document.createElement('style')
settled.textContent = `*, *::before, *::after {
  transition: none !important;
  animation: none !important;
}`
document.head.append(settled)
