const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function unescape(text) {
  return text.replaceAll(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
    if (name) return ENTITIES[name] ?? whole
    return String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal))
  })
}

export function* tokens(xml) {
  for (const [, close, name, attributes, empty, text] of xml.matchAll(
    /<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g,
  )) {
    if (text === undefined) yield { name, open: !close, close: Boolean(close || empty), attributes }
    else yield { text: unescape(text) }
  }
}

export function attribute(attributes, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes)
  return match ? unescape(match[1] ?? match[2]) : undefined
}

export function elements(xml, wanted) {
  const found = []
  for (const token of tokens(xml))
    if (token.open && token.name === wanted) found.push(token.attributes)
  return found
}

export function relations(files, part) {
  const [, folder, file] = /^(.*\/)([^/]+)$/.exec(part)
  return new Map(
    elements(files.read(`${folder}_rels/${file}.rels`), 'Relationship').map((attributes) => [
      attribute(attributes, 'Id'),
      {
        type: attribute(attributes, 'Type') ?? '',
        target: new URL(attribute(attributes, 'Target') ?? '', `file:///${folder}`).pathname.slice(
          1,
        ),
      },
    ]),
  )
}
