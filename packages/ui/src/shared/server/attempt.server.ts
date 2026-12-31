import { error } from '@sveltejs/kit'
import { isServiceRefusal } from '#shared/api/failure.js'

export function rejectWith(failure: unknown): never {
  error(
    isServiceRefusal(failure) ? 400 : 502,
    failure instanceof Error ? failure.message : String(failure),
  )
}

export async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    rejectWith(failure)
  }
}
