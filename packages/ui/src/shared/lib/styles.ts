/**
 * Reusable Tailwind class presets shared across UI primitives (top-layer surfaces and controls).
 *
 * @module
 */

import { cn } from './utils.js'

/** Shared disabled cursor and dimming for native form controls. */
export const controlDisabled = cn('disabled:cursor-not-allowed disabled:opacity-40')

/**
 * Shared top-layer fade + subtle scale transition for modal dialogs and anchored popovers.
 * Closed is the base state; `shown:` applies while open and not exiting (`data-closing`).
 */
export const topLayerFadeScale = cn(
  'opacity-0 transition-[opacity,scale,display,overlay] transition-discrete duration-150 motion-reduce:duration-100',
  'shown:opacity-100 starting:shown:opacity-0',
  'motion-safe:scale-96 motion-safe:shown:scale-100 motion-safe:starting:shown:scale-96',
)

/** Shared anchor-positioning reset for popovers, menus, and tooltips (with JS fallback). */
export const anchoredBase = cn(
  'anchored:inset-auto',
  'unanchored:fixed unanchored:inset-auto unanchored:m-0',
)
