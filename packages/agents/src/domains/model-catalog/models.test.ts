import { afterEach, expect, it, vi } from 'vite-plus/test'
import * as cliToken from '../../../cli/token.ts'
import workerConfig from '../../../cloudflare.config.ts'
import {
  resolveDevClockOffsetMs,
  resolveDevExtractIdleDelayMs,
  resolveOpenaiBaseUrl,
} from '../../env.ts'
import { modelResponse } from '../../testing/rpc.ts'
import { createAgentModels } from './models.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('cannot authenticate from provider environment keys', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'sk-ambient-key')
  vi.stubEnv('XAI_API_KEY', 'xai-ambient-key')
  expect(await createAgentModels().checkAuth('openai')).toBeUndefined()
  expect(await createAgentModels().checkAuth('xai')).toBeUndefined()
})

it('derives OpenAI subscription authentication through statically bundled OAuth in workerd', async () => {
  const models = createAgentModels({
    read: async () => ({
      type: 'oauth',
      access: 'subscription-test-access',
      refresh: 'subscription-test-refresh',
      expires: Date.now() + 3600000,
      clientId: 'issued-client',
      scopes: ['chatgpt.tokens.use.direct'],
    }),
    list: async () => [{ providerId: 'openai', type: 'oauth' }],
    modify: async () => {
      throw new Error('Unexpected refresh')
    },
    delete: async () => {
      throw new Error('Unexpected logout')
    },
  })
  expect((await models.getAuth('openai'))?.auth).toEqual({ apiKey: 'subscription-test-access' })
})

it('authenticates through an explicit credential store', async () => {
  const models = createAgentModels({
    read: async () => ({ type: 'api_key', key: 'sk-explicit-key' }),
    list: async () => [{ providerId: 'openai', type: 'api_key' }],
    modify: async () => {
      throw new Error('Not supported')
    },
    delete: async () => {
      throw new Error('Not supported')
    },
  })
  expect(await models.checkAuth('openai')).toEqual({ type: 'api_key', source: 'stored credential' })
})

it('routes OpenAI streams to the configured base URL', async () => {
  const urls: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    urls.push(input instanceof Request ? input.url : String(input))
    return modelResponse()
  })
  const models = createAgentModels(
    {
      read: async () => ({ type: 'api_key', key: 'sk-explicit-key' }),
      list: async () => [{ providerId: 'openai', type: 'api_key' }],
      modify: async () => {
        throw new Error('Not supported')
      },
      delete: async () => {
        throw new Error('Not supported')
      },
    },
    'http://127.0.0.1:4010/v1',
  )
  const model = models.getModel('openai', 'gpt-4o-mini')
  if (!model) throw new Error('Missing test model')
  const stream = models.streamSimple(model, {
    messages: [{ role: 'user', content: 'Summarize', timestamp: Date.now() } as const],
  })
  const events: string[] = []
  for await (const event of stream) events.push(event.type)
  expect(events.at(-1)).toBe('done')
  expect(urls[0]).toContain('127.0.0.1:4010')
})

it('sends GPT-6.3 Astra to the OpenAI Responses endpoint without a base URL override', async () => {
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    return modelResponse()
  })
  const models = createAgentModels({
    read: async () => ({ type: 'api_key', key: 'sk-explicit-key' }),
    list: async () => [{ providerId: 'openai', type: 'api_key' }],
    modify: async () => {
      throw new Error('Not supported')
    },
    delete: async () => {
      throw new Error('Not supported')
    },
  })
  const model = models.getModel('openai', 'gpt-6.3-astra')
  if (!model) throw new Error('Missing GPT-6.3 Astra')
  const stream = models.streamSimple(model, {
    messages: [{ role: 'user', content: 'Summarize', timestamp: Date.now() } as const],
  })
  const events: string[] = []
  for await (const event of stream) events.push(event.type)
  expect(events.at(-1)).toBe('done')
  expect(requests[0]?.url).toBe('https://api.openai.com/v1/responses')
  expect(await requests[0]?.json()).toMatchObject({ model: 'gpt-6.3-astra' })
})

it('ignores the OpenAI base URL override outside dev builds', () => {
  expect(resolveOpenaiBaseUrl('http://127.0.0.1:4010/v1', false)).toBeUndefined()
  expect(resolveOpenaiBaseUrl('http://127.0.0.1:4010/v1', true)).toBe('http://127.0.0.1:4010/v1')
  expect(resolveOpenaiBaseUrl('  ', true)).toBeUndefined()
  expect(resolveOpenaiBaseUrl(undefined, true)).toBeUndefined()
})

it('declares no OpenAI base URL binding in the production config', () => {
  const prod = workerConfig.worker({ mode: 'production', isPreview: false })
  expect(Object.hasOwn(prod.env, 'OPENAI_BASE_URL')).toBe(false)
})

it('binds review status to the UI worker only in production', () => {
  using _token = vi.spyOn(cliToken, 'createLocalToken').mockReturnValue('test-token')
  const prod = workerConfig.worker({ mode: 'production', isPreview: false })
  const dev = workerConfig.worker({ mode: 'development', isPreview: false })
  expect(prod.env.REVIEW_STATUS).toMatchObject({ type: 'worker', worker: 'kodama-ui' })
  expect(Object.hasOwn(dev.env, 'REVIEW_STATUS')).toBe(false)
})

it('resolves the dev clock offset only in dev builds', () => {
  expect(resolveDevClockOffsetMs('90000000', true)).toBe(90_000_000)
  expect(resolveDevClockOffsetMs('  5000  ', true)).toBe(5000)
  expect(resolveDevClockOffsetMs('12.9', true)).toBe(12)
  expect(resolveDevClockOffsetMs('-5', true)).toBe(0)
  expect(resolveDevClockOffsetMs('abc', true)).toBe(0)
  expect(resolveDevClockOffsetMs('', true)).toBe(0)
  expect(resolveDevClockOffsetMs(undefined, true)).toBe(0)
  expect(resolveDevClockOffsetMs('90000000', false)).toBe(0)
})

it('resolves the dev extraction idle delay only in dev builds', () => {
  expect(resolveDevExtractIdleDelayMs('1000', true)).toBe(1000)
  expect(resolveDevExtractIdleDelayMs('0', true)).toBe(0)
  expect(resolveDevExtractIdleDelayMs('-1', true)).toBeUndefined()
  expect(resolveDevExtractIdleDelayMs('abc', true)).toBeUndefined()
  expect(resolveDevExtractIdleDelayMs(undefined, true)).toBeUndefined()
  expect(resolveDevExtractIdleDelayMs('1000', false)).toBeUndefined()
})

it('declares no dev clock or extract bindings in the production config', () => {
  const prod = workerConfig.worker({ mode: 'production', isPreview: false })
  expect(Object.hasOwn(prod.env, 'KODAMA_CLOCK_OFFSET_MS')).toBe(false)
  expect(Object.hasOwn(prod.env, 'KODAMA_EXTRACT_IDLE_DELAY_MS')).toBe(false)
})
