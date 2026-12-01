/**
 * Tests for `cn` conflict resolution on custom theme tokens and `variants` selection/merging.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { cn, variants } from './utils.js'

describe('cn', () => {
  it('resolves conflicts across custom design tokens and platform utilities', () => {
    expect(cn('bg-live-soft', 'bg-muted')).toBe('bg-muted')
    expect(cn('font-sans', 'font-display')).toBe('font-display')
    expect(cn('w-dialog', 'w-lg')).toBe('w-lg')
    expect(cn('max-w-message', 'max-w-none')).toBe('max-w-none')
    expect(cn('w-sidebar', 'w-full')).toBe('w-full')
    expect(cn('inset-shadow-selected', 'inset-shadow-none')).toBe('inset-shadow-none')
    expect(cn('animate-running', 'animate-none')).toBe('animate-none')
    expect(cn('anchored:position-area-below-start', 'anchored:position-area-above')).toBe(
      'anchored:position-area-above',
    )
    expect(cn('try-flip', 'try-flip-block')).toBe('try-flip-block')
    expect(cn('pb-safe', 'pb-4')).toBe('pb-4')
  })
})

describe('variants', () => {
  const sampleVariants = variants({
    base: 'inline-flex h-9 rounded-lg px-3',
    variants: {
      tone: {
        primary: 'bg-primary text-primary-foreground',
        ghost: 'bg-transparent',
      },
      size: {
        default: 'h-9 px-3',
        sm: 'h-8 rounded-md px-2 text-sm',
      },
    },
    defaultVariants: {
      tone: 'primary',
      size: 'default',
    },
  })

  it('applies defaultVariants when omitted or explicitly undefined', () => {
    expect(sampleVariants()).toBe(
      'inline-flex rounded-lg bg-primary text-primary-foreground h-9 px-3',
    )
    expect(sampleVariants({ tone: undefined, size: undefined })).toBe(
      'inline-flex rounded-lg bg-primary text-primary-foreground h-9 px-3',
    )
  })

  it('merges selected variants and lets caller class override earlier utilities', () => {
    expect(sampleVariants({ tone: 'ghost', size: 'sm', class: 'px-4' })).toBe(
      'inline-flex bg-transparent h-8 rounded-md text-sm px-4',
    )
  })
})
