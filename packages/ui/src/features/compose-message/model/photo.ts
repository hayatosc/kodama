const PHOTO_TYPE = /^image\/(?:jpeg|png|webp|heic|heif)$/
const READABLE_TYPE = /^image\/(?:jpeg|png|webp)$/
const LONGEST_SIDE = 2_048
const QUALITIES = [0.85, 0.7, 0.55, 0.4]

/** Four photos of this size still fit what a model is shown at once. */
export const PHOTO_BYTES = 1024 * 1024

export function isPhoto(file: Blob): boolean {
  return PHOTO_TYPE.test(file.type)
}

/** Scales a photo to the size models look at. Returns the file itself when it needs no change. */
export async function fitPhoto(file: File, maxBytes = PHOTO_BYTES): Promise<File> {
  if (!isPhoto(file) || (file.size <= maxBytes && READABLE_TYPE.test(file.type))) return file
  const image = await createImageBitmap(file).catch(() => undefined)
  if (image === undefined) return file
  try {
    const scale = Math.min(1, LONGEST_SIDE / Math.max(image.width, image.height))
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
    )
    const context = canvas.getContext('2d')
    if (context === null) return file
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    let fitted: Blob | undefined
    for (const quality of QUALITIES) {
      fitted = await canvas.convertToBlob({ type: 'image/jpeg', quality })
      if (fitted.size <= maxBytes) break
    }
    if (fitted === undefined || (fitted.size >= file.size && READABLE_TYPE.test(file.type)))
      return file
    return new File([fitted], `${file.name.replace(/\.[^.]*$/, '')}.jpg`, { type: 'image/jpeg' })
  } finally {
    image.close()
  }
}
