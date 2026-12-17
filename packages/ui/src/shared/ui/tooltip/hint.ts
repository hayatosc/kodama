function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function textWithAlt(element: Element): string {
  const parts: string[] = []
  for (const node of element.childNodes) {
    if (node instanceof Element) {
      if (node.getAttribute('aria-hidden') === 'true') continue
      if (node instanceof HTMLImageElement) parts.push(node.alt)
      else parts.push(textWithAlt(node))
    } else if (node instanceof Text) {
      parts.push(node.textContent ?? '')
    }
  }
  return parts.join(' ')
}

function accessibleName(trigger: Element): string {
  const labelledBy = trigger.getAttribute('aria-labelledby')
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
    if (normalize(text)) return normalize(text)
  }
  const label = normalize(trigger.getAttribute('aria-label') ?? '')
  if (label) return label
  const contents = normalize(textWithAlt(trigger))
  if (contents) return contents
  return normalize(trigger.getAttribute('title') ?? '')
}

export function wireHint(trigger: Element, hint: Element): void {
  const name = accessibleName(trigger)
  if (normalize(hint.textContent ?? '') === name) return
  if (!hint.hasAttribute('role')) hint.setAttribute('role', 'tooltip')
  if (!name) {
    if (!trigger.hasAttribute('aria-labelledby')) trigger.setAttribute('aria-labelledby', hint.id)
    return
  }
  if (!trigger.hasAttribute('aria-describedby')) trigger.setAttribute('aria-describedby', hint.id)
}
