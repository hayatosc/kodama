/**
 * The toasts on screen, shared by `toast()` and the Toaster that shows them. Toasts stay until
 * dismissed unless given a duration (persistent-toast-notifications).
 *
 * @module
 */

import { tick } from 'svelte'
import { announce } from '#shared/lib/announce.js'

/** A toast's look: `success` and `destructive` add an icon in that color. */
export type ToastVariant = 'neutral' | 'success' | 'destructive'

/** A shortcut to an action that is also available elsewhere on the page. */
export type ToastAction = {
  label: string
  onclick: () => void
}

/** How a toast reads and behaves. */
export type ToastOptions = {
  description?: string
  variant?: ToastVariant
  action?: ToastAction
  /** Milliseconds before it dismisses itself, paused while it has focus or the pointer. */
  duration?: number
}

/** A toast as the Toaster renders it. */
export type Toast = ToastOptions & {
  readonly id: string
  readonly title: string
  readonly variant: ToastVariant
  /** Where focus was when the toast appeared, to return to when the last toast closes. */
  readonly origin: Element | null
  /**
   * The Toaster showing it: the one in the topmost modal dialog, or the page's when no modal is
   * open. `null` holds it back while a modal without a Toaster is open, where it would be missed.
   */
  host: Element | null
  closing: boolean
}

/** How long the exit transition runs before a closing toast is removed. */
const EXIT_MS = 200

const toasts = $state<Toast[]>([])
let count = 0

/** The Toaster that toasts appear in now, or `null` while the topmost modal has none. */
function currentHost(): Element | null {
  const modals = document.querySelectorAll('dialog:modal')
  const top = modals.item(modals.length - 1)
  if (top) return top.querySelector('[data-slot="toaster"]')
  return document.querySelector('[data-slot="toaster"]:not(dialog [data-slot="toaster"])')
}

/** Whether `host` can still be seen: on the page, and in no dialog or in an open modal one. */
function isLive(host: Element): boolean {
  const dialog = host.closest('dialog')
  return host.isConnected && (dialog === null || dialog.matches(':modal'))
}

/**
 * Reads a toast to screen readers: only its visible text, and a note when it holds an action,
 * never the names of its buttons.
 */
function announceToast(item: Toast): void {
  const parts = [item.title, item.description, item.action ? '操作があります' : undefined]
  announce(parts.filter(Boolean).join('。'))
}

/** The toasts, oldest first; held toasts are included and marked. */
export function listToasts(): readonly Toast[] {
  return toasts
}

/**
 * Shows a toast in the current Toaster, or holds it until the open modal dialog closes.
 *
 * A dialog torn down by its parent does not fire `close`. A held toast is offered to the next
 * Toaster after the following flush, which is when that dialog has left the document. A dialog
 * that stays open keeps the toast held.
 *
 * @returns The toast's id, for {@link dismissToast}.
 */
export function toast(title: string, options: ToastOptions = {}): string {
  count += 1
  const item: Toast = {
    ...options,
    id: `toast-${count}`,
    title,
    variant: options.variant ?? 'neutral',
    origin: document.activeElement,
    host: currentHost(),
    closing: false,
  }
  toasts.push(item)
  if (item.host) announceToast(item)
  else void tick().then(() => rehostToasts())
  return item.id
}

/**
 * After a dialog closed, moves the toasts whose Toaster closed with it, and the held ones, to the
 * current Toaster, announcing those that were held.
 */
export function rehostToasts(): void {
  const host = currentHost()
  for (const item of toasts) {
    if (item.host && isLive(item.host)) continue
    const held = item.host === null
    item.host = host
    if (held && host) announceToast(item)
  }
}

/** Exit timers, so a story change can cancel one instead of leaving it to fire later. */
const exitTimers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Removes every toast at once and cancels its exit timer. Story navigation drops that timer, so
 * waiting for it leaves the previous toast on screen, and a timer that does fire deletes the next
 * story's toast.
 */
export function clearToasts(): void {
  for (const timer of exitTimers.values()) clearTimeout(timer)
  exitTimers.clear()
  toasts.splice(0, toasts.length)
}

/** Plays a toast's exit, then removes it. */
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
