export const base = ''
export const assets = ''

export function resolve(route: string, params: Record<string, string> = {}): string {
  return route
    .replace(/\/\([^/]+\)(?=\/|$)/g, '')
    .replace(/\[(?:\.\.\.)?(\w+)(?:=\w+)?\]/g, (_, name: string) => params[name] ?? '')
}

export const asset = (file: string): string => file
