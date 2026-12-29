const DOWNLOAD_START_MS = 60_000

export function saveFile(content: Blob, filename: string): void {
  const url = URL.createObjectURL(content)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_START_MS)
}

export function saveBytes(bytes: Uint8Array, filename: string): void {
  saveFile(new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }), filename)
}
