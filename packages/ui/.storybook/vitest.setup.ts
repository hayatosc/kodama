/**
 * Story tests check the screen as it settles: transitions and animations end at once, so a check
 * never lands mid-fade, when an element is still transparent.
 *
 * @module
 */

const settled = document.createElement('style')
settled.textContent = `*, *::before, *::after {
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
}`
document.head.append(settled)
