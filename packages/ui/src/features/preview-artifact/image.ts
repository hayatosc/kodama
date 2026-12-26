const SVG = 'image/svg+xml'
const SAVED_EDGE = 2048

function source(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Image decoding failed'))
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

function sizedSvg(bytes: Uint8Array, edge: number) {
  const root = new DOMParser().parseFromString(new TextDecoder().decode(bytes), SVG).documentElement
  if (!(root instanceof SVGSVGElement)) return
  const relative = (axis: 'width' | 'height') => {
    const value = root.getAttribute(axis)?.trim()
    return !value || value === 'auto' || value.endsWith('%')
  }
  if (!relative('width') && !relative('height')) return
  const box = root.viewBox.baseVal
  if (!(box.width > 0 && box.height > 0)) return
  const longest = Math.max(box.width, box.height)
  for (const axis of ['width', 'height'] as const) {
    const size = Math.max(1, Math.round((box[axis] / longest) * edge))
    root.setAttribute(axis, String(size))
    root.style.setProperty(axis, `${size}px`, 'important')
  }
  return new Blob([new XMLSerializer().serializeToString(root)], { type: SVG })
}

export async function displayImage(bytes: Uint8Array, type: string, thumbnail = false) {
  const edge = thumbnail ? 768 : 4096
  const sized = type === SVG ? sizedSvg(bytes, edge) : undefined
  const blob = sized ?? new Blob([new Uint8Array(bytes)], { type })
  if (!thumbnail && type !== SVG) return blob
  return png(blob, (longest) => Math.min(1, edge / longest))
}

export async function svgAsPng(bytes: Uint8Array) {
  const svg = sizedSvg(bytes, SAVED_EDGE) ?? new Blob([new Uint8Array(bytes)], { type: SVG })
  const blob = await png(svg, (longest) => SAVED_EDGE / longest, 'white')
  return new Uint8Array(await blob.arrayBuffer())
}

async function png(blob: Blob, scaleFor: (longest: number) => number, background?: string) {
  const image = new Image()
  image.src = await source(blob)
  await image.decode()
  const { naturalWidth: width, naturalHeight: height } = image
  if (!width || !height) throw new Error('Empty image')
  const scale = scaleFor(Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image rendering unavailable')
  if (background) {
    context.fillStyle = background
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Image encoding failed'))))
  })
}
