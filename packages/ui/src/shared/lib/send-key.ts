type KeyPress = {
  key: string
  keyCode: number
  isComposing: boolean
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

export function isSendKey(event: KeyPress, touch: boolean): boolean {
  if (event.isComposing || event.keyCode === 229) return false
  if (event.key !== 'Enter' || event.shiftKey) return false
  return !touch || event.ctrlKey || event.metaKey
}
