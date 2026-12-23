import { defaultTreeAdapter, html, parse, serialize, type DefaultTreeAdapterMap } from 'parse5'

const elements = new Set(
  `html head body title style main header footer aside article section nav address h1 h2 h3 h4 h5 h6 hgroup
  div span p hr br wbr a b i u s small strong em del ins mark abbr cite q time data bdi bdo dfn sub sup ruby rt rp
  ul ol li dl dt dd blockquote pre code var kbd samp figure figcaption img picture details summary
  table caption colgroup col thead tbody tfoot tr th td progress meter button label
  svg g defs symbol path rect line circle ellipse polyline polygon text tspan desc clipPath mask pattern
  linearGradient radialGradient stop filter feGaussianBlur feOffset feBlend feColorMatrix feMerge feMergeNode`.split(
    /\s+/,
  ),
)

const blockedAttributes = new Set([
  'href',
  'ping',
  'target',
  'srcset',
  'autofocus',
  'formaction',
  'is',
  'background',
  'dynsrc',
  'lowsrc',
  'longdesc',
  'manifest',
  'cite',
  'itemid',
])

const policy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"

export function previewDocument(source: string): string {
  const document = parse(source)
  function clean(parent: DefaultTreeAdapterMap['parentNode'], depth: number): void {
    parent.childNodes = parent.childNodes.filter((node) => {
      if (!('tagName' in node)) return node.nodeName === '#text'
      if (depth > 100 || !elements.has(node.tagName)) return false
      if (node.tagName === 'style' && node.namespaceURI !== html.NS.HTML) return false
      node.attrs = node.attrs.filter(({ name, value }) => {
        if (node.tagName === 'head' || !/^[a-zA-Z][\w-]*$/.test(name)) return false
        if (name === 'src')
          return (
            node.tagName === 'img' && /^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.test(value)
          )
        return !name.startsWith('on') && !blockedAttributes.has(name)
      })
      clean(node, depth + 1)
      if (node.tagName === 'head') {
        const meta = defaultTreeAdapter.createElement('meta', html.NS.HTML, [
          { name: 'http-equiv', value: 'Content-Security-Policy' },
          { name: 'content', value: policy },
        ])
        node.childNodes.unshift(meta)
      }
      return true
    })
  }
  clean(document, 0)
  return `<!doctype html>${serialize(document)}`
}
