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

function scalableViewBox(bytes: Uint8Array) {
  const root = new DOMParser().parseFromString(
    new TextDecoder().decode(bytes),
    'image/svg+xml',
  ).documentElement
  if (!(root instanceof SVGSVGElement)) return
  const relative = (axis: 'width' | 'height') => {
    const value = root.getAttribute(axis)?.trim()
    return !value || value === 'auto' || value.endsWith('%')
  }
  if (!relative('width') && !relative('height')) return
  const box = root.viewBox.baseVal
  return box.width > 0 && box.height > 0 ? box : undefined
}

export async function displayImage(bytes: Uint8Array, type: string, thumbnail = false) {
  const original = new Blob([new Uint8Array(bytes)], { type })
  if (!thumbnail && type !== 'image/svg+xml') return original
  const image = new Image()
  image.src = await source(original)
  await image.decode()
  const box = type === 'image/svg+xml' ? scalableViewBox(bytes) : undefined
  const width = box?.width ?? image.naturalWidth
  const height = box?.height ?? image.naturalHeight
  if (!width || !height) throw new Error('Empty image')
  const edge = thumbnail ? 768 : 4096
  const fit = edge / Math.max(width, height)
  const scale = box ? fit : Math.min(1, fit)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image rendering unavailable')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Image encoding failed'))))
  })
}
