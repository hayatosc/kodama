let interestFor: Promise<void> | undefined

export function loadInterestForPolyfill(): Promise<void> {
  if (typeof HTMLButtonElement === 'undefined') return Promise.resolve()
  if ('interestForElement' in HTMLButtonElement.prototype) return Promise.resolve()
  interestFor ??= import('interestfor').then(() => undefined)
  return interestFor
}
