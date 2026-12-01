/**
 * Class and prop helpers shared by the shadcn-svelte components.
 *
 * @module
 */

import { createCn } from 'cn/config'
import type { ClassValue } from 'cn'

export type { ClassValue }

/** Joins class values and lets later Tailwind utilities replace conflicting earlier ones. */
export const cn = createCn<'position-area' | 'position-try'>({
  extend: {
    theme: {
      font: ['display'],
      spacing: ['sidebar', 'panel'],
      container: ['message', 'composer', 'conversation', 'dialog'],
      'inset-shadow': ['selected'],
      animate: ['blink', 'running', 'typing', 'caret', 'spinner', 'progress'],
    },
    classGroups: {
      'position-area': [{ 'position-area': ['below-start', 'below', 'below-end', 'above'] }],
      'position-try': ['try-flip', 'try-flip-block'],
      pb: ['pb-safe'],
    },
  },
})

type VariantGroups = Record<string, Record<string, ClassValue>>

type VariantSelection<V extends VariantGroups> = {
  [K in keyof V]?: keyof V[K] & string
}

/** Optional variant props inferred from a `variants(...)` function. */
export type VariantProps<F extends (props?: never) => string> = Parameters<F>[0] extends infer P
  ? Omit<NonNullable<P>, 'class'>
  : never

function readVariantKey(source: object | undefined, key: string): string | undefined {
  if (!source) return undefined
  const value: unknown = Object.getOwnPropertyDescriptor(source, key)?.value
  return typeof value === 'string' ? value : undefined
}

/**
 * Declares a component's base classes, named variant maps, and default choices, returning a
 * function that merges the active variants with an optional caller `class` through `cn`.
 */
export function variants<V extends VariantGroups>(config: {
  base?: ClassValue
  variants: V
  defaultVariants?: { [K in keyof V]?: keyof V[K] & string }
}): (props?: VariantSelection<V> & { class?: ClassValue }) => string {
  return (props) => {
    const selected: ClassValue[] = [config.base]
    for (const [key, group] of Object.entries(config.variants)) {
      const active = readVariantKey(props, key) ?? readVariantKey(config.defaultVariants, key)
      if (active !== undefined) selected.push(group[active])
    }
    selected.push(props?.class)
    return cn(selected)
  }
}

/** Props without bits-ui's `child` snippet, for components that always render their own element. */
export type WithoutChild<T> = T extends { child?: unknown } ? Omit<T, 'child'> : T

/** Props without `children`, for components that render no content of their own. */
export type WithoutChildren<T> = T extends { children?: unknown } ? Omit<T, 'children'> : T

/** Props without either snippet. */
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>

/** Props plus a bindable `ref` to the rendered element. */
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null }
