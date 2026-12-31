import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

export const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
export const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006'
export const CONTENT = 'application/vnd.openxmlformats-officedocument'
export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

export const escapeXml = (value) =>
  String(value).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  )
export const unescapeXml = (value) =>
  value.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) =>
    name
      ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()]
      : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)),
  )
export const attribute = (tag, name) => {
  const found = new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`).exec(tag)
  return found ? unescapeXml(found[1] ?? found[2]) : undefined
}

function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw new Error('The charts need the bytes of an .xlsx or .docx file')
  const parts = new Map()
  let at = view.getUint32(end + 16, true)
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const data = bytes.subarray(start, start + size)
    parts.set(name, method === 0 ? data : new Uint8Array(inflateRawSync(data)))
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return parts
}

export function writeZip(parts) {
  const locals = []
  const entries = []
  let offset = 0
  for (const [name, content] of parts) {
    const data = typeof content === 'string' ? new TextEncoder().encode(content) : content
    const packed = deflateRawSync(data)
    const file = new TextEncoder().encode(name)
    const fields = new DataView(new ArrayBuffer(26))
    fields.setUint16(0, 20, true)
    fields.setUint16(2, 0x0800, true)
    fields.setUint16(4, 8, true)
    fields.setUint16(8, 0x21, true)
    fields.setUint32(10, crc32(data), true)
    fields.setUint32(14, packed.length, true)
    fields.setUint32(18, data.length, true)
    fields.setUint16(22, file.length, true)
    const shared = new Uint8Array(fields.buffer)
    const tail = new DataView(new ArrayBuffer(14))
    tail.setUint32(10, offset, true)
    locals.push(Uint8Array.of(0x50, 0x4b, 3, 4), shared, file, packed)
    entries.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), shared, new Uint8Array(tail.buffer), file)
    offset += 30 + file.length + packed.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, parts.size, true)
  end.setUint16(10, parts.size, true)
  end.setUint32(
    12,
    entries.reduce((sum, part) => sum + part.length, 0),
    true,
  )
  end.setUint32(16, offset, true)
  return new Uint8Array(Buffer.concat([...locals, ...entries, new Uint8Array(end.buffer)]))
}

export function openPackage(bytes) {
  const parts = readZip(bytes)
  const text = (name) => {
    const part = parts.get(name)
    return part === undefined || typeof part === 'string' ? part : new TextDecoder().decode(part)
  }
  const relsOf = (name) => name.replace(/([^/]+)$/, '_rels/$1.rels')
  return {
    parts,
    text,
    relsOf,
    free(prefix, suffix) {
      let number = 1
      while (parts.has(`${prefix}${number}${suffix}`)) number++
      return `${prefix}${number}${suffix}`
    },
    declare(tag) {
      const name = '[Content_Types].xml'
      const types = text(name)
      if (!types.includes(tag)) parts.set(name, types.replace(/<\/Types>\s*$/, `${tag}</Types>`))
    },
    targets(name) {
      const rels = text(relsOf(name)) ?? ''
      return new Map(
        [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => {
          const target = attribute(tag, 'Target') ?? ''
          return [
            attribute(tag, 'Id'),
            decodeURIComponent(new URL(target, `file:///${name}`).pathname.slice(1)),
          ]
        }),
      )
    },
    remove(name, id, part) {
      const drop = (file, pattern, value) =>
        parts.set(
          file,
          text(file).replace(pattern, (tag) => (attribute(tag, value[0]) === value[1] ? '' : tag)),
        )
      drop(relsOf(name), /<Relationship\b[^>]*\/>/g, ['Id', id])
      drop('[Content_Types].xml', /<Override\b[^>]*\/>/g, ['PartName', `/${part}`])
      parts.delete(part)
      parts.delete(relsOf(part))
    },
    relate(name, type, target) {
      const rels =
        text(relsOf(name)) ?? `${XML}<Relationships xmlns="${PACKAGE_RELS}"></Relationships>`
      let number = 1
      while (rels.includes(`"rIdChart${number}"`)) number++
      const id = `rIdChart${number}`
      const tag = `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`
      parts.set(
        relsOf(name),
        rels
          .replace(/<Relationships\b([^>]*)\/>/, '<Relationships$1></Relationships>')
          .replace(/<\/Relationships>\s*$/, `${tag}</Relationships>`),
      )
      return id
    },
  }
}

export function sheetsOf(office) {
  const workbook = office.text('xl/workbook.xml')
  if (!workbook) throw new Error('This needs the bytes of an .xlsx file')
  const targets = office.targets('xl/workbook.xml')
  return new Map(
    [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) => [
      attribute(tag, 'name'),
      targets.get(attribute(tag, 'r:id')),
    ]),
  )
}
