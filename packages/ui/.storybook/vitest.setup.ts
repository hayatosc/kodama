/**
 * Story tests check the screen as it settles: transitions and animations end at once, so a check
 * never lands mid-fade, when an element is still transparent. A story does not start while the
 * preview is still the "No Preview" placeholder.
 *
 * @module
 */
import { beforeEach } from 'vite-plus/test'

beforeEach(async () => {
  const deadline = Date.now() + 10_000
  while (document.querySelector('.sb-nopreview') !== null && Date.now() < deadline)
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
