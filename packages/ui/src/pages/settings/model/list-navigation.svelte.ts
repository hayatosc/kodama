import type { Attachment } from 'svelte/attachments'

export const PROVIDER_FILTERS = [
  { id: 'all', label: 'すべて' },
  { id: 'connected', label: '接続済み' },
  { id: 'subscription', label: 'サブスクリプション' },
  { id: 'key', label: 'API キー' },
] as const

type Filters = {
  agents: string
  providers: string
  kind: (typeof PROVIDER_FILTERS)[number]['id']
}

export function createListNavigation() {
  const filters: Filters = $state({ agents: '', providers: '', kind: 'all' })
  let returning: { id: string; origin: Element | null } | undefined

  function returnTo(id: string | undefined): void {
    returning = id ? { id, origin: document.activeElement } : undefined
  }

  function item(id: string): Attachment<HTMLElement> {
    return (node) => {
      if (returning?.id !== id) return
      const { origin } = returning
      returning = undefined
      if (document.activeElement !== origin) return
      const control = node.matches('a, button') ? node : node.querySelector('button')
      control?.focus()
    }
  }

  function reset(): void {
    filters.agents = ''
    filters.providers = ''
    filters.kind = 'all'
    returning = undefined
  }

  return { filters, item, returnTo, reset }
}

export type ListNavigation = ReturnType<typeof createListNavigation>
