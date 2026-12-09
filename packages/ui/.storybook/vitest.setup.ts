/**
 * Story tests check the screen as it settles: transitions and animations end at once, so a check
 * never lands mid-fade, when an element is still transparent. A story does not start while the
 * preview is showing "No Preview".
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
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
}`
document.head.append(settled)
