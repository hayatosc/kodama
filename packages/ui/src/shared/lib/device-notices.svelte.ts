import { on } from 'svelte/events'
import { useMount } from './effects/index.js'

export function createDeviceNotices() {
  let permission = $state<NotificationPermission>()

  useMount(() => {
    // Phones only show notifications that a service worker sends.
    if ('Notification' in window && matchMedia('(hover: hover) and (pointer: fine)').matches)
      permission = Notification.permission
  })

  return {
    get askable(): boolean {
      return permission === 'default'
    },
    get wanted(): boolean {
      return permission === 'granted' && !document.hasFocus()
    },
    async ask(): Promise<NotificationPermission> {
      permission = await Notification.requestPermission()
      return permission
    },
    show(title: string, body: string, tag: string, onopen: () => void): void {
      if (!this.wanted) return
      const notice = new Notification(title, { body, tag })
      on(notice, 'click', () => {
        window.focus()
        onopen()
        notice.close()
      })
    },
  }
}
