import { afterEach, beforeEach, expect } from 'vite-plus/test'

beforeEach(async () => {
  const deadline = Date.now() + 10_000
  while (document.body.classList.contains('sb-show-nopreview') && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50))
})

afterEach(() => {
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    const title = dialog.querySelector('h1, h2, h3')?.textContent ?? 'Dialog'
    const fields = Array.from(dialog.querySelectorAll('input, select, textarea')).filter(
      (control) => control.closest('dialog') === dialog && control.checkVisibility(),
    )
    const containers = new Set([dialog])
    for (const field of fields) {
      for (let node = field.parentElement; node && node !== dialog; node = node.parentElement) {
        if (containers.has(node)) break
        containers.add(node)
      }
    }
    const scrollers = new Set<Element>()
    for (const node of containers) {
      const { overflowX, overflowY } = getComputedStyle(node)
      if (node === dialog || overflowX === 'auto' || overflowX === 'scroll') {
        expect(
          node.scrollWidth,
          `${title}: horizontal overflow in ${node.tagName}`,
        ).toBeLessThanOrEqual(node.clientWidth + 1)
      }
      if (
        overflowY === 'scroll' ||
        (overflowY === 'auto' && node.scrollHeight > node.clientHeight + 1)
      ) {
        scrollers.add(node)
      }
    }
    for (const node of scrollers) {
      for (const other of scrollers) {
        if (other !== node)
          expect(node.contains(other), `${title}: nested vertical scrollbars`).toBe(false)
      }
    }
    const controls = fields.map((control) => ({
      name:
        control.getAttribute('name') ||
        control.closest('[data-slot="field"]')?.querySelector('label')?.textContent ||
        control.id,
      rect: control.getBoundingClientRect(),
    }))
    for (const [index, a] of controls.entries()) {
      for (const b of controls.slice(index + 1)) {
        const width = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left)
        const height = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top)
        expect(
          Math.min(width, height),
          `${title}: ${a.name} overlaps ${b.name}`,
        ).toBeLessThanOrEqual(1)
      }
    }
  }
})

const settled = document.createElement('style')
settled.textContent = `*, *::before, *::after {
  transition: none !important;
  animation: none !important;
}`
document.head.append(settled)
