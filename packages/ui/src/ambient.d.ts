/**
 * Types the platform has that the installed TypeScript DOM library does not list yet.
 *
 * @module
 */

/**
 * ariaNotify: asks assistive technology to announce a message. Optional because not every
 * supported browser has it; `announce` in shared/lib falls back to a live region.
 */
interface AriaNotifyOptions {
  priority?: 'normal' | 'high'
}

interface Document {
  ariaNotify?(announcement: string, options?: AriaNotifyOptions): void
}

interface Element {
  ariaNotify?(announcement: string, options?: AriaNotifyOptions): void
}

/** The interestfor polyfill registers itself on import and exports nothing. */
declare module 'interestfor'
