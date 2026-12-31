import { tick } from 'svelte'
import { announce } from '#shared/lib/announce.js'

export type ToastVariant = 'neutral' | 'success' | 'destructive'

export type ToastAction = {
  label: string
  onclick: () => void
}

export type ToastOptions = {
  description?: string
  variant?: ToastVariant
  action?: ToastAction
  duration?: number
}

export type Toast = ToastOptions & {
  readonly id: string
  readonly title: string
  readonly variant: ToastVariant
  readonly origin: Element | null
  host: Element | null
  closing: boolean
}

const EXIT_MS = 200
const SUCCESS_MS = 4000

const toasts = $state<Toast[]>([])
let count = 0

function currentHost(): Element | null {
  const modals = document.querySelectorAll('dialog:modal:not([data-closing])')
  const top = modals.item(modals.length - 1)
  if (top) {
    // Closed child dialogs can precede the active dialog's own toaster in DOM order.
    for (const host of top.querySelectorAll('[data-slot="toaster"]')) {
      if (host.closest('dialog') === top) return host
    }
    return null
  }
  return document.querySelector('[data-slot="toaster"]:not(dialog [data-slot="toaster"])')
}

function isLive(host: Element): boolean {
  const dialog = host.closest('dialog')
  return host.isConnected && (dialog === null || dialog.matches(':modal'))
}

function announceToast(item: Toast): void {
  const parts = [item.title, item.description, item.action ? '操作があります' : undefined]
  announce(parts.filter(Boolean).join('。'))
}

export function listToasts(): readonly Toast[] {
  return toasts
}

export function toast(title: string, options: ToastOptions = {}): string {
  count += 1
  const item: Toast = {
    ...options,
    id: `toast-${count}`,
    title,
    variant: options.variant ?? 'neutral',
    duration: options.duration ?? (options.variant === 'success' ? SUCCESS_MS : undefined),
    origin: document.activeElement,
    host: currentHost(),
    closing: false,
  }
  toasts.push(item)
  if (item.host) announceToast(item)
  else void tick().then(() => rehostToasts())
  return item.id
}

export function rehostToasts(): void {
  const host = currentHost()
  for (const item of toasts) {
    if (item.host && isLive(item.host)) continue
    const held = item.host === null
    item.host = host
    if (held && host) announceToast(item)
  }
}

const exitTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function clearToasts(): void {
  for (const timer of exitTimers.values()) clearTimeout(timer)
  exitTimers.clear()
  toasts.splice(0, toasts.length)
}

export function dismissToast(id: string): void {
  const item = toasts.find((candidate) => candidate.id === id)
  if (!item || item.closing) return
  item.closing = true
  const pending = exitTimers.get(id)
  if (pending !== undefined) clearTimeout(pending)
  exitTimers.set(
    id,
    setTimeout(() => {
      exitTimers.delete(id)
      const index = toasts.findIndex((candidate) => candidate.id === id)
      if (index >= 0) toasts.splice(index, 1)
    }, EXIT_MS),
  )
}
