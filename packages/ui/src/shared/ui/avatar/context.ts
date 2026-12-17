import { createContext } from 'svelte'

type AvatarState = {
  status: 'loading' | 'loaded' | 'error'
  hasImage: boolean
}

export const [getAvatarState, setAvatarState] = createContext<AvatarState>()
