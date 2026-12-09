/**
 * Toast in the shape of shadcn-svelte's Sonner: `toast()` adds a notification, and the page's
 * Toaster shows it, or the Toaster inside the open modal dialog when it has one.
 *
 * @module
 */

/**
 * The region that shows toasts; render it once near the end of the layout, and inside a modal
 * dialog that stays open while the operator works in it.
 */
export { default as Toaster } from './Toaster.svelte'
/** Adds, dismisses, clears, and lists toasts. */
export {
  clearToasts,
  dismissToast,
  listToasts,
  toast,
  type Toast,
  type ToastAction,
  type ToastOptions,
  type ToastVariant,
} from './state.svelte.js'
