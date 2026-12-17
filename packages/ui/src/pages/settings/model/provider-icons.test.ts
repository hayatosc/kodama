import { describe, expect, it } from 'vite-plus/test'
import { providerIcon } from './provider-icons.js'

describe('providerIcon', () => {
  it('resolves color icons for multi-color brand providers', () => {
    const google = providerIcon('google')
    expect(google?.kind).toBe('color')
    expect(google?.src).toBeTruthy()

    const bedrock = providerIcon('amazon-bedrock')
    expect(bedrock?.kind).toBe('color')
    expect(bedrock?.src).toBeTruthy()

    expect(providerIcon('cloudflare-ai-gateway')).toEqual(providerIcon('cloudflare-workers-ai'))
  })

  it('resolves mask icons for monochrome brand providers and aliases', () => {
    const openai = providerIcon('openai')
    expect(openai?.kind).toBe('mask')
    expect(openai?.src).toBeTruthy()
    expect(providerIcon('openai-codex')).toEqual(openai)

    expect(providerIcon('anthropic')?.kind).toBe('mask')
    expect(providerIcon('xai')?.kind).toBe('mask')
  })

  it('normalizes case and returns undefined for unknown or custom providers', () => {
    expect(providerIcon(' OpenAI ')).toEqual(providerIcon('openai'))
    expect(providerIcon('radius')).toBeUndefined()
    expect(providerIcon('custom-provider')).toBeUndefined()
    expect(providerIcon('constructor')).toBeUndefined()
  })
})
