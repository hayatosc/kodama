import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { wireHint } from './hint.js'

/** Just enough of the DOM for `wireHint`: unit tests run in Node. */
class FakeNode {
  constructor(readonly textContent: string | null) {}
}
class FakeText extends FakeNode {}
class FakeComment extends FakeNode {}
class FakeElement extends FakeNode {
  readonly attributes = new Map<string, string>()
  constructor(
    readonly childNodes: FakeNode[] = [],
    attributes: Record<string, string> = {},
  ) {
    super(childNodes.map((node) => node.textContent ?? '').join(''))
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value)
  }
  get id(): string {
    return this.getAttribute('id') ?? ''
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
}
class FakeImage extends FakeElement {
  constructor(readonly alt: string) {
    super()
  }
}

function hint(text: string): FakeElement {
  return new FakeElement([new FakeText(text)], { id: 'hint' })
}

function wire(trigger: FakeElement, shown: FakeElement): void {
  // `Element` is the stubbed FakeElement, so the checks narrow without an assertion.
  if (!(trigger instanceof Element) || !(shown instanceof Element))
    throw new Error('DOM not stubbed')
  wireHint(trigger, shown)
}

beforeEach(() => {
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('HTMLImageElement', FakeImage)
  vi.stubGlobal('Text', FakeText)
  vi.stubGlobal('document', { getElementById: () => null })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('wireHint', () => {
  it('names an icon-only trigger by its hint', () => {
    const trigger = new FakeElement([new FakeElement([], { 'aria-hidden': 'true' })])
    const shown = hint('設定')
    wire(trigger, shown)
    expect(trigger.getAttribute('aria-labelledby')).toBe('hint')
    expect(shown.getAttribute('role')).toBe('tooltip')
  })

  it('ignores the comment anchors Svelte leaves in hydrated markup', () => {
    // Hydrated Svelte blocks keep `<!--[-->` and `<!--]-->` around their contents.
    const icon = new FakeElement([
      new FakeComment('['),
      new FakeElement([], { 'aria-hidden': 'true' }),
    ])
    const trigger = new FakeElement([new FakeComment('['), icon, new FakeComment(']')])
    wire(trigger, hint('設定'))
    expect(trigger.getAttribute('aria-labelledby')).toBe('hint')
    expect(trigger.hasAttribute('aria-describedby')).toBe(false)
  })

  it('adds nothing when the hint repeats the name of a hydrated trigger', () => {
    const trigger = new FakeElement([
      new FakeComment('['),
      new FakeText('コピー'),
      new FakeComment(']'),
    ])
    const shown = hint('コピー')
    wire(trigger, shown)
    expect(trigger.hasAttribute('aria-describedby')).toBe(false)
    expect(shown.hasAttribute('role')).toBe(false)
  })

  it('describes a named trigger, counting image alt text in its name', () => {
    const trigger = new FakeElement([new FakeImage('コピー')])
    wire(trigger, hint('クリップボードにリンクをコピーします'))
    expect(trigger.getAttribute('aria-describedby')).toBe('hint')
    expect(trigger.hasAttribute('aria-labelledby')).toBe(false)
  })
})
