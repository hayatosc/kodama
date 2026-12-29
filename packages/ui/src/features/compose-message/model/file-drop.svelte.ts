function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false
}

/** Handlers for a window that takes dropped files, unless a dialog is open over the page. */
export function createFileDrop(accepts: () => boolean, onfiles: (files: FileList) => void) {
  let dragging = $state(false)
  const acceptsDrop = () => accepts() && document.querySelector('dialog[open]') === null

  return {
    get dragging() {
      return dragging
    },
    ondragover(event: DragEvent): void {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragging = acceptsDrop()
      if (event.dataTransfer) event.dataTransfer.dropEffect = dragging ? 'copy' : 'none'
    },
    ondragleave(event: DragEvent): void {
      if (event.relatedTarget === null) dragging = false
    },
    ondrop(event: DragEvent): void {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragging = false
      if (acceptsDrop() && event.dataTransfer?.files.length) onfiles(event.dataTransfer.files)
    },
  }
}

/** Takes the files of a paste, and types the text that came with them. */
export function pasteFiles(
  event: ClipboardEvent & { currentTarget: HTMLTextAreaElement },
  onfiles: (files: FileList) => void,
): void {
  const data = event.clipboardData
  if (!data?.files.length) return
  event.preventDefault()
  const field = event.currentTarget
  const text = data.getData('text/plain')
  if (text) {
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
    field.dispatchEvent(new InputEvent('input', { bubbles: true }))
  }
  onfiles(data.files)
}
