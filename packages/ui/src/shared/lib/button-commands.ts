import { on } from 'svelte/events'

/** Sends the `command` event where the browser does not: Safari before 26.2, Firefox before 144. */
export function sendButtonCommands(): (() => void) | undefined {
  if ('commandForElement' in HTMLButtonElement.prototype) return undefined
  return on(document, 'click', (event) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return
    const source = event.target.closest('button[command][commandfor]')
    const target = document.getElementById(source?.getAttribute('commandfor') ?? '')
    if (!source || !target) return
    const command = source.getAttribute('command')
    target.dispatchEvent(
      Object.assign(new Event('command', { cancelable: true }), { command, source }),
    )
  })
}
