import { crc32, deflateSync } from 'node:zlib'
import { encode } from 'uqr'

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  const check = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  check.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, check])
}

export function createQrCode(text, { width = 800 } = {}) {
  if (typeof text !== 'string' || text === '')
    throw new Error('createQrCode takes the text or URL of the code')
  const { data, size } = encode(text, { ecc: 'M', border: 4 })
  const scale = Math.max(1, Math.round(width / size))
  const side = size * scale
  const rows = data.map((modules) => {
    const row = Buffer.alloc(1 + side, 255)
    row[0] = 0
    modules.forEach((dark, at) => {
      if (dark) row.fill(0, 1 + at * scale, 1 + (at + 1) * scale)
    })
    return row
  })
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side, 0)
  header.writeUInt32BE(side, 4)
  header[8] = 8
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(SIGNATURE),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.concat(rows.flatMap((row) => Array(scale).fill(row))))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  )
}
