/**
 * Storybook's stand-in for `$app/paths` (aliased in `.storybook/main.ts`): the app is served from
 * the root, so paths resolve to themselves with their parameters filled in. SvelteKit's own module
 * reads the payload the server renders into the page, which Storybook has none of.
 *
 * @module
 */

export const base = ''
export const assets = ''

export function resolve(route: string, params: Record<string, string> = {}): string {
  return route.replace(/\[(?:\.\.\.)?(\w+)(?:=\w+)?\]/g, (_, name: string) => params[name] ?? '')
}

export const asset = (file: string): string => file
