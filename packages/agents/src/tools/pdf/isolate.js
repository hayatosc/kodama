import { crc32, deflateSync } from 'node:zlib'
import { definePDFJSModule, extractImages } from './unpdf.js'
import * as pdfjs from './pdfjs.js'
import { loadDecoder } from './pdfjs-decoders-workerd.mjs'
import cmaps from './cmaps.js'

globalThis[Symbol.for('unpdf.loadImageDecoder')] = loadDecoder
const ready = definePDFJSModule(async () => pdfjs)

class CharacterTables {
  async fetch({ kind, filename }) {
    if (kind !== 'cMapUrl' || !Object.hasOwn(cmaps, filename)) throw new Error('not included')
    return new Uint8Array(Buffer.from(cmaps[filename], 'base64'))
  }
}

export default {
  async fetch(request) {
    await ready
    const { pathname, searchParams } = new URL(request.url)
    const limits = Object.fromEntries(
      Array.from(searchParams, ([name, value]) => [name, Number(value)]),
    )
    const task = pdfjs.getDocument({
      data: new Uint8Array(await request.arrayBuffer()),
      useSystemFonts: true,
      useWasm: false,
      useWorkerFetch: false,
      BinaryDataFactory: CharacterTables,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
      ...(limits.pixels && { maxImageSize: limits.pixels }),
    })
    const stop = () => void task.destroy()
    request.signal.addEventListener('abort', stop, { once: true })
    try {
      const document = await task.promise.catch(() => undefined)
      if (!document) return new Response(null, { status: 422 })
      const read = pathname === '/scans' ? readScans : readPages
      return Response.json(await read(document, limits, request.signal))
    } finally {
      request.signal.removeEventListener('abort', stop)
      await task.destroy()
    }
  },
}

async function readPages(document, limits, signal) {
  const pages = Math.min(document.numPages, limits.pages)
  const encoder = new TextEncoder()
  const parts = []
  let size = 0
  let number = 1
  for (; number <= pages && size <= limits.bytes; number++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    const text = await pageText(document, number, limits.characters, signal)
    if (!text) continue
    const part = `[p. ${number}]\n${text}\n\n`
    parts.push(part)
    size += encoder.encode(part).byteLength
  }
  const complete = number > pages
  if (complete && parts.length > 0 && pages < document.numPages)
    parts.push(`[Pages after ${pages} of ${document.numPages} were not read]\n`)
  return { text: parts.join(''), complete }
}

async function pageText(document, number, characters, signal) {
  const page = await document.getPage(number)
  const reader = page.streamTextContent().getReader()
  let text = ''
  while (text.length <= characters) {
    signal.throwIfAborted()
    const { done, value } = await reader.read()
    if (done) {
      page.cleanup()
      return text.trim()
    }
    for (const item of value.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
  }
  await reader.cancel(new Error('page_text_limit'))
  page.cleanup()
  return `${text.slice(0, characters).trim()}\n[The rest of this page was not read]`
}

async function readScans(document, limits, signal) {
  const pages = Math.min(document.numPages, limits.pages)
  const scans = []
  const unread = []
  let size = 0
  for (let number = 1; number <= pages; number++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    if (await pageText(document, number, limits.characters, signal)) continue
    const page = await document.getPage(number)
    const images = await extractImages(document, number)
    page.cleanup()
    const png = images.length > 0 ? drawPage(page, images, limits.side) : undefined
    if (!png) {
      if (unread.length < limits.unread) unread.push(number)
      continue
    }
    if (scans.length === limits.scans || size + png.byteLength > limits.bytes)
      return { scans, unread, complete: false }
    size += png.byteLength
    scans.push({ page: number, png: png.toString('base64') })
  }
  return { scans, unread, complete: pages === document.numPages }
}

function drawPage(page, images, side) {
  const [left, bottom, right, top] = page.view
  const pageWidth = right - left
  const pageHeight = top - bottom
  const painted = images.filter(({ bounds }) => bounds.width > 0 && bounds.height > 0)
  const covered = painted.reduce((sum, { bounds }) => sum + bounds.width * bounds.height, 0)
  if (covered < pageWidth * pageHeight * 0.05) return undefined
  const density = Math.max(...painted.map((image) => image.width / image.bounds.width))
  const scale = Math.min(density, side / Math.max(pageWidth, pageHeight))
  const width = Math.max(1, Math.round(pageWidth * scale))
  const height = Math.max(1, Math.round(pageHeight * scale))
  const canvas = Buffer.alloc(width * height * 3, 255)
  for (const image of painted) {
    const x = (image.bounds.x - left) * scale
    const y = (top - image.bounds.y - image.bounds.height) * scale
    paint(canvas, width, height, image, {
      x,
      y,
      width: image.bounds.width * scale,
      height: image.bounds.height * scale,
    })
  }
  return encodePng(...turn(canvas, width, height, page.rotate))
}

function paint(canvas, width, height, image, box) {
  const firstX = Math.max(0, Math.round(box.x))
  const lastX = Math.min(width, Math.round(box.x + box.width))
  const firstY = Math.max(0, Math.round(box.y))
  const lastY = Math.min(height, Math.round(box.y + box.height))
  const stepX = image.width / box.width
  const stepY = image.height / box.height
  for (let y = firstY; y < lastY; y++) {
    const [startY, endY] = span((y - box.y) * stepY, stepY, image.height)
    for (let x = firstX; x < lastX; x++) {
      const [startX, endX] = span((x - box.x) * stepX, stepX, image.width)
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 0
      for (let sourceY = startY; sourceY < endY; sourceY++) {
        for (let sourceX = startX; sourceX < endX; sourceX++) {
          const at = (sourceY * image.width + sourceX) * 4
          const opacity = image.data[at + 3]
          red += image.data[at] * opacity
          green += image.data[at + 1] * opacity
          blue += image.data[at + 2] * opacity
          alpha += opacity
        }
      }
      const total = (endY - startY) * (endX - startX) * 255
      const at = (y * width + x) * 3
      canvas[at] = (red + canvas[at] * (total - alpha)) / total
      canvas[at + 1] = (green + canvas[at + 1] * (total - alpha)) / total
      canvas[at + 2] = (blue + canvas[at + 2] * (total - alpha)) / total
    }
  }
}

function span(from, step, limit) {
  const start = Math.min(limit - 1, Math.max(0, Math.floor(from)))
  return [start, Math.min(limit, Math.max(start + 1, Math.floor(from + step)))]
}

function turn(canvas, width, height, degrees) {
  const quarter = (((degrees / 90) % 4) + 4) % 4
  if (quarter === 0) return [canvas, width, height]
  const turnedWidth = quarter === 2 ? width : height
  const turnedHeight = quarter === 2 ? height : width
  const turned = Buffer.alloc(canvas.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const toX = quarter === 1 ? height - 1 - y : quarter === 2 ? width - 1 - x : y
      const toY = quarter === 1 ? x : quarter === 2 ? height - 1 - y : width - 1 - x
      canvas.copy(
        turned,
        (toY * turnedWidth + toX) * 3,
        (y * width + x) * 3,
        (y * width + x) * 3 + 3,
      )
    }
  }
  return [turned, turnedWidth, turnedHeight]
}

function encodePng(canvas, width, height) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++)
    canvas.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(type, 4, 'latin1')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8)
  return chunk
}
