function liveRegion(): HTMLElement {
  const modals = document.querySelectorAll('dialog:modal:not([data-closing])')
  const container = modals.item(modals.length - 1) ?? document.body
  const existing = container.querySelector<HTMLElement>(':scope > [data-slot="announcer"]')
  if (existing) return existing
  const region = document.createElement('div')
  region.dataset.slot = 'announcer'
  region.className = 'sr-only'
  region.setAttribute('aria-live', 'polite')
  container.append(region)
  return region
}

export function announce(message: string): void {
  if (document.ariaNotify) {
    document.ariaNotify(message)
    return
  }
  const region = liveRegion()
  region.textContent = ''
  requestAnimationFrame(() => {
    region.textContent = message
  })
}
