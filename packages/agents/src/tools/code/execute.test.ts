import { rasterMime } from '../../lib/raster.ts'
import { env } from 'cloudflare:workers'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import * as bundler from '@cloudflare/worker-bundler'
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vite-plus/test'
import { createCodeExecutor, createCodeTool } from './execute.ts'
import { createPdfReader } from '../pdf/read.ts'
import type { ArtifactUpload } from '../../contracts.ts'
import { MAX_ARTIFACT_BYTES } from '../../contracts.ts'

function fileStore(inputs: ArtifactUpload[] = []) {
  const outputs: ArtifactUpload[] = []
  return {
    outputs,
    read: vi.fn(async (id: string) => {
      const file = inputs[Number(id.replace('input', ''))]
      if (!file) throw new Error('artifact_unavailable')
      return file
    }),
    text: vi.fn(async (file: ArtifactUpload) =>
      file.mediaType === 'text/csv' ? new TextDecoder().decode(file.bytes) : undefined,
    ),
    check: vi.fn(async (_file: ArtifactUpload) => undefined),
    write: vi.fn(async (file: ArtifactUpload) => {
      outputs.push(file)
      return {
        artifactId: `output${outputs.length}`,
        filename: file.filename,
        mediaType: file.mediaType,
        size: file.bytes.byteLength,
        createdAt: 1,
        expiresAt: 2,
      }
    }),
    remove: vi.fn(async (_id: string) => undefined),
  }
}

declare module 'vitest' {
  interface ProvidedContext {
    codeNpmSmoke: boolean
  }
}

const allow = async () => undefined
function collectingExecutor(...args: Parameters<typeof createCodeExecutor>) {
  const execute = createCodeExecutor(...args)
  return async (
    source: Parameters<typeof execute>[0],
    beforeRun: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<string> => {
    const chunks: Uint8Array<ArrayBuffer>[] = []
    const receipt = await execute(source, beforeRun, signal, (chunk) =>
      chunks.push(new Uint8Array(chunk)),
    )
    return receipt?.text ?? new Blob(chunks).text()
  }
}

let executeCode: ReturnType<typeof collectingExecutor>
beforeEach(() => {
  executeCode = collectingExecutor(env.CODE_LOADER, crypto.randomUUID())
})
afterEach(() => vi.restoreAllMocks())

function trackedLoader() {
  return {
    get: vi.fn<WorkerLoader['get']>((id, getCode) => env.CODE_LOADER.get(id, getCode)),
    load: vi.fn<WorkerLoader['load']>((code) => env.CODE_LOADER.load(code)),
  }
}

describe('worker responses', () => {
  it('forwards output bytes before the worker finishes, including split UTF-8 characters', async () => {
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const bytes = new TextEncoder().encode('"🌳"')
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(bytes.slice(0, 3))
      },
      async pull(stream) {
        waiting.resolve()
        await release.promise
        stream.enqueue(bytes.slice(3))
        stream.close()
      },
    })
    const execute = createCodeExecutor(
      {
        get: () => ({ getEntrypoint: () => ({ fetch: async () => new Response(body) }) }),
      },
      crypto.randomUUID(),
    )
    const output = vi.fn()
    const result = execute({ code: 'export default () => 1' }, allow, undefined, output)
    await waiting.promise
    try {
      await scheduler.wait(0)
      expect(output).toHaveBeenCalledWith(bytes.slice(0, 3))
    } finally {
      release.resolve()
      await result
    }
    expect(output).toHaveBeenLastCalledWith(bytes.slice(3))
    expect(body.locked).toBe(false)
  })

  it('cancels while awaiting worker headers and releases a late response', async () => {
    const controller = new AbortController()
    const started = Promise.withResolvers<void>()
    const headers = Promise.withResolvers<Response>()
    const cancel = vi.fn()
    const execute = createCodeExecutor(
      {
        get: () => ({
          getEntrypoint: () => ({
            fetch: () => {
              started.resolve()
              return headers.promise
            },
          }),
        }),
      },
      crypto.randomUUID(),
    )
    const rejected = vi.fn()
    const output = vi.fn()
    const result = execute(
      { code: 'export default () => 1' },
      allow,
      controller.signal,
      output,
    ).catch(rejected)
    await started.promise
    controller.abort()
    try {
      await scheduler.wait(0)
      expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
    } finally {
      headers.resolve(new Response(new ReadableStream({ cancel })))
      await result
    }
    expect(cancel).toHaveBeenCalledOnce()
    expect(output).not.toHaveBeenCalled()
  })

  it('stops waiting for a queued permission check without compiling', async () => {
    const controller = new AbortController()
    const permission = Promise.withResolvers<void>()
    const rejected = vi.fn()
    const compile = vi.spyOn(bundler, 'createWorker')
    const result = executeCode(
      { code: 'export default () => 1' },
      () => permission.promise,
      controller.signal,
    ).catch(rejected)
    controller.abort()
    try {
      await scheduler.wait(0)
      expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
    } finally {
      permission.resolve()
      await result
    }
    expect(compile).not.toHaveBeenCalled()
  })

  it.each([false, true])('cancels a stalled response body (file mode: %s)', async (fileMode) => {
    const controller = new AbortController()
    const reading = Promise.withResolvers<void>()
    const cancel = vi.fn()
    let close = () => {}
    const body = new ReadableStream<Uint8Array>(
      {
        start(stream) {
          close = () => stream.close()
        },
        pull() {
          reading.resolve()
        },
        cancel,
      },
      { highWaterMark: 0 },
    )
    const store = fileStore()
    const loader = {
      get: () => ({ getEntrypoint: () => ({ fetch: async () => new Response(body) }) }),
    }
    const execute = collectingExecutor(loader, crypto.randomUUID(), store)
    const rejected = vi.fn()
    const result = execute(
      { code: 'export default () => 1', ...(fileMode && { files: [] }) },
      allow,
      controller.signal,
    ).catch(rejected)
    await reading.promise
    controller.abort()
    try {
      await scheduler.wait(0)
      expect(cancel).toHaveBeenCalledOnce()
      expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
      expect(body.locked).toBe(false)
      expect(store.write).not.toHaveBeenCalled()
    } finally {
      if (!cancel.mock.calls.length) close()
      await result
    }
  })
})

describe('binary file execution', () => {
  it.each(['admission', 'read'] as const)(
    'stops loading inputs when cancelled during file %s',
    async (phase) => {
      const file = { filename: 'a', mediaType: 'text/plain', bytes: new Uint8Array([1]) }
      const store = fileStore([file, file])
      const controller = new AbortController()
      if (phase === 'read')
        store.read.mockImplementationOnce(async () => {
          controller.abort()
          return file
        })
      const loader = trackedLoader()
      const execute = collectingExecutor(loader, crypto.randomUUID(), store)
      let checks = 0
      await expect(
        execute(
          { code: 'export default () => ({ files: [] })', files: ['input0', 'input1'] },
          async () => {
            if (++checks === 3 && phase === 'admission') controller.abort()
          },
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(store.read).toHaveBeenCalledTimes(phase === 'read' ? 1 : 0)
      expect(loader.get).not.toHaveBeenCalled()
    },
  )

  it('round trips image and ZIP bytes, selecting only explicitly named inputs', async () => {
    const image = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      ),
      (c) => c.charCodeAt(0),
    )
    const zip = new Uint8Array([80, 75, 5, 6, ...Array.from({ length: 18 }, () => 0)])
    const inputs = [
      { filename: 'pixel.png', mediaType: 'image/png', bytes: image },
      { filename: 'empty.zip', mediaType: 'application/zip', bytes: zip },
      { filename: 'not-selected', mediaType: 'text/plain', bytes: new Uint8Array([99]) },
    ]
    const store = fileStore(inputs)
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const result: unknown = JSON.parse(
      await execute(
        {
          code: 'export default (input, files) => ({ result: input, files })',
          input: { copied: true },
          files: ['input0', 'input1'],
        },
        allow,
      ),
    )
    expect(result).toMatchObject({
      result: { copied: true },
      files: [{ filename: 'pixel.png' }, { filename: 'empty.zip' }],
    })
    expect(store.outputs).toEqual(inputs.slice(0, 2))
    expect(store.read.mock.calls).toEqual([['input0'], ['input1']])
  })

  it('uses fresh file isolates so selected bytes cannot survive in globals or temporary files', async () => {
    const store = fileStore([
      {
        filename: 'secret.bin',
        mediaType: 'application/octet-stream',
        bytes: new Uint8Array([42]),
      },
    ])
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const code = `import { existsSync, readFileSync, writeFileSync } from 'node:fs'
      let previous
      export default (_, files) => {
        const result = {
          global: previous ?? null,
          temporary: existsSync('/tmp/selected.bin') ? [...readFileSync('/tmp/selected.bin')] : null,
        }
        if (files[0]) {
          previous = files[0].bytes[0]
          writeFileSync('/tmp/selected.bin', files[0].bytes)
        }
        return { result, files: [] }
      }`
    const clean = { result: { global: null, temporary: null }, files: [] }
    expect(JSON.parse(await execute({ code, files: ['input0'] }, allow))).toEqual(clean)
    expect(JSON.parse(await execute({ code, files: [] }, allow))).toEqual(clean)
    expect(JSON.parse(await execute({ code, files: [] }, allow))).toEqual(clean)
    expect(store.read.mock.calls).toEqual([['input0']])
    expect(await execute({ code: 'export default () => typeof previous' }, allow)).toBe(
      '"undefined"',
    )
  })

  it('blocks outbound network and exposes no host bindings in file mode', async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const result: unknown = JSON.parse(
      await execute(
        {
          files: [],
          code: `import { env } from 'cloudflare:workers'
      export default async () => {
        let network = false
        try { await fetch('https://example.com') } catch { network = true }
        return { result: { bindings: Object.keys(env), network }, files: [] }
      }`,
        },
        allow,
      ),
    )
    expect(result).toEqual({ result: { bindings: [], network: true }, files: [] })
  })

  it.each([
    ['node:fs', 'writeFileSync', 'readFileSync'],
    ['node:fs/promises', 'writeFile', 'readFile'],
  ])('round trips selected binary bytes through %s temporary IO', async (module, write, read) => {
    const input = {
      filename: 'selected.bin',
      mediaType: 'application/octet-stream',
      bytes: new Uint8Array([0, 128, 255, 42]),
    }
    const store = fileStore([input])
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const result: unknown = JSON.parse(
      await execute(
        {
          files: ['input0'],
          code: `import { ${write} as write, ${read} as read } from '${module}'
        export default async (_, files) => {
          await write('/tmp/selected.bin', files[0].bytes)
          const bytes = await read('/tmp/selected.bin')
          return {result: [...bytes], files: [{...files[0], bytes}]}
        }`,
        },
        allow,
      ),
    )
    expect(result).toMatchObject({
      result: [0, 128, 255, 42],
      files: [{ filename: 'selected.bin' }],
    })
    expect(store.outputs).toEqual([input])
  })

  it('preserves Node-compatible imports in JSON and file calls sharing the same compilation', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), fileStore())
    const source = {
      code: `import { hex } from 'binary-util'; export default (_, files) => files ? {result: hex([1,2,255]), files: []} : hex([1,2,255])`,
      virtualModules: {
        'binary-util': `import { Buffer } from 'node:buffer'; export const hex = bytes => Buffer.from(bytes).toString('hex')`,
      },
    }
    expect(await execute(source, allow)).toBe('"0102ff"')
    expect(JSON.parse(await execute({ ...source, files: [] }, allow))).toEqual({
      result: '0102ff',
      files: [],
    })
    expect(await execute(source, allow)).toBe('"0102ff"')
    expect(compile).toHaveBeenCalledTimes(1)
  })

  it('exposes only the worker virtual filesystem, not parent files or host paths', async () => {
    const path = `/tmp/parent-only-${crypto.randomUUID()}`
    writeFileSync(path, 'parent-private-bytes')
    try {
      const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), fileStore())
      const result: unknown = JSON.parse(
        await execute(
          {
            files: [],
            input: { parent: path },
            code: `import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
          export default input => {
            const refused = path => { try { readFileSync(path); return false } catch { return true } }
            let readOnly = false
            try { writeFileSync('/bundle/bundle.js', 'overwrite') } catch { readOnly = true }
            return {result: {
              root: readdirSync('/').sort(),
              ownBundle: readFileSync('/bundle/bundle.js', 'utf8').includes('own-bundle-marker'),
              readOnly,
              parentRefused: refused(input.parent),
              hostRefused: refused('/etc/passwd'),
            }, files: []}
          }`,
          },
          allow,
        ),
      )
      expect(result).toEqual({
        result: {
          root: ['bundle', 'dev', 'tmp'],
          ownBundle: true,
          readOnly: true,
          parentRefused: true,
          hostRefused: true,
        },
        files: [],
      })
      expect(readFileSync(path, 'utf8')).toBe('parent-private-bytes')
    } finally {
      unlinkSync(path)
    }
  })

  it('refuses missing and duplicate IDs without executing or saving outputs', async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    for (const files of [['input0'], ['input0', 'input0']])
      await expect(
        execute(
          { code: 'export default () => { throw new Error("should_not_run") }', files },
          allow,
        ),
      ).rejects.toThrow(/artifact_unavailable|code_duplicate_input_file/)
    expect(store.write).not.toHaveBeenCalled()
  })

  it('caps aggregate inputs, not only individual files', async () => {
    const store = fileStore(
      Array.from({ length: 2 }, () => ({
        filename: 'large.bin',
        mediaType: 'application/octet-stream',
        bytes: new Uint8Array(MAX_ARTIFACT_BYTES / 2 + 1),
      })),
    )
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    await expect(
      execute({ code: 'export default () => ({ files: [] })', files: ['input0', 'input1'] }, allow),
    ).rejects.toThrow('code_input_byte_limit')
    expect(store.write).not.toHaveBeenCalled()
  })

  it.each([
    [
      'count',
      'Array.from({length:5}, () => ({filename:"x",mediaType:"application/octet-stream",bytes:new Uint8Array()}))',
    ],
    [
      'aggregate',
      `Array.from({length:2}, () => ({filename:"x",mediaType:"application/octet-stream",bytes:new Uint8Array(${MAX_ARTIFACT_BYTES / 2 + 1})}))`,
    ],
    ['filename', '[{filename:"../x",mediaType:"text/plain",bytes:new Uint8Array([1])}]'],
    ['bytes', '[{filename:"x",mediaType:"text/plain",bytes:[1]}]'],
  ])('rejects invalid output %s before persisting any file', async (_, expression) => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    await expect(
      execute(
        { code: `export default () => ({result:null,files:${expression}})`, files: [] },
        allow,
      ),
    ).rejects.toThrow()
    expect(store.write).not.toHaveBeenCalled()
  })

  it('refuses the bytes of a file as a result, which would fill the conversation', async () => {
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), fileStore())
    await expect(
      execute(
        { code: 'export default () => ({ result: new Uint8Array([1, 2]) })', files: [] },
        allow,
      ),
    ).rejects.toThrow('not its bytes alone')
  })

  it('accepts four outputs and exactly 10 MiB of aggregate output bytes', async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    await execute(
      {
        code: `export default () => ({ result: 4, files: Array.from({length:4},(_,i)=>({filename:i+'.bin',mediaType:'application/octet-stream',bytes:new Uint8Array(${MAX_ARTIFACT_BYTES / 4})})) })`,
        files: [],
      },
      allow,
    )
    expect(store.outputs).toHaveLength(4)
    expect(store.outputs.reduce((sum, f) => sum + f.bytes.byteLength, 0)).toBe(MAX_ARTIFACT_BYTES)
  })

  it('rechecks permission after reading inputs and before saving outputs', async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    let checks = 0
    await expect(
      execute(
        {
          code: 'export default () => ({files:[{filename:"x",mediaType:"text/plain",bytes:new Uint8Array()}]})',
          files: [],
        },
        async () => {
          if (++checks === 4) throw new Error('code_disabled')
        },
      ),
    ).rejects.toThrow('code_disabled')
    expect(store.write).not.toHaveBeenCalled()
  })

  it('checks cancellation after output admission before saving bytes', async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const controller = new AbortController()
    let checks = 0
    await expect(
      execute(
        {
          code: 'export default () => ({files:[{filename:"x",mediaType:"text/plain",bytes:new Uint8Array()}]})',
          files: [],
        },
        async () => {
          if (++checks === 4) controller.abort()
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(store.write).not.toHaveBeenCalled()
  })

  it.each([
    ['count', 'Array.from({length:5},()=>({filename:"x",mediaType:"text/plain"}))', '0'],
    [
      'aggregate',
      '[{filename:"x",mediaType:"text/plain"},{filename:"y",mediaType:"text/plain"}]',
      String(MAX_ARTIFACT_BYTES / 2 + 1),
    ],
    ['filename', '[{filename:"../x",mediaType:"text/plain"}]', '0'],
  ])(
    'host validates forged multipart output %s even when code replaces wrapper globals',
    async (_, manifest, size) => {
      const store = fileStore()
      const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
      const code = `const OriginalResponse = Response
      globalThis.Response = function () {
        const form = new FormData()
        const meta = ${manifest}
        form.set('manifest', JSON.stringify(meta))
        form.set('result', 'null')
        meta.forEach((_,i)=>form.set('file'+i,new Blob([new Uint8Array(${size})])))
        return new OriginalResponse(form)
      }
      export default () => ({files:[]})`
      await expect(execute({ code, files: [] }, allow)).rejects.toThrow()
      expect(store.write).not.toHaveBeenCalled()
    },
  )

  it('rolls back already saved outputs when a later output fails', async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    store.write
      .mockResolvedValueOnce({
        artifactId: 'saved',
        filename: 'x',
        mediaType: 'text/plain',
        size: 0,
        createdAt: 1,
        expiresAt: 2,
      })
      .mockRejectedValueOnce(new Error('r2_failure'))
    await expect(
      execute(
        {
          code: 'export default () => ({files:["x","y"].map((filename)=>({filename,mediaType:"text/plain",bytes:new Uint8Array()}))})',
          files: [],
        },
        allow,
      ),
    ).rejects.toThrow('r2_failure')
    expect(store.remove).toHaveBeenCalledWith('saved')
  })
})

describe('code execution', () => {
  it('runs TypeScript with JSON input and async output', async () => {
    expect(
      await executeCode(
        {
          code: 'export default async (input: { values: number[] }) => ({ total: input.values.reduce((a, b) => a + b, 0) })',
          input: { values: [20, 22] },
        },
        allow,
      ),
    ).toBe('{"total":42}')
  })

  it('defaults input to null', async () => {
    expect(await executeCode({ code: 'export default input => input' }, allow)).toBe('null')
  })

  it('exposes no host bindings and blocks outbound fetch', async () => {
    expect(
      await executeCode(
        {
          code: `import { env } from 'cloudflare:workers'
        export default async () => {
          let blocked = false
          try { await fetch('https://example.com') } catch { blocked = true }
          return { bindings: Object.keys(env), blocked }
        }`,
        },
        allow,
      ),
    ).toBe('{"bindings":[],"blocked":true}')
  })

  it('rejects cancelled calls before compilation', async () => {
    await expect(
      executeCode({ code: 'not valid source' }, allow, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each([1, 2])('rechecks cancellation after admission %s', async (cancelAt) => {
    const controller = new AbortController()
    let admissions = 0
    await expect(
      executeCode(
        { code: 'export default () => 1' },
        async () => {
          if (++admissions === cancelAt) controller.abort()
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each([1, 2])(
    'stops when admission %s refuses, before compilation or execution',
    async (refuseAt) => {
      let admissions = 0
      await expect(
        executeCode(
          {
            code:
              refuseAt === 1
                ? 'not valid source'
                : 'export default () => { throw new Error("should not run") }',
          },
          async () => {
            if (++admissions === refuseAt) throw new Error('code_disabled')
          },
        ),
      ).rejects.toThrow('code_disabled')
      expect(admissions).toBe(refuseAt)
    },
  )

  it('propagates compiler and runtime failures', async () => {
    await expect(executeCode({ code: 'export default {' }, allow)).rejects.toThrow()
    await expect(
      executeCode({ code: 'export default () => { throw new Error("program_failed") }' }, allow),
    ).rejects.toThrow('program_failed')
  })

  it('rejects non-success responses instead of returning their bodies as tool output', async () => {
    await expect(
      executeCode(
        {
          code: `Response.json = () => new Response('failure body', { status: 500 })
          export default () => 1`,
        },
        allow,
      ),
    ).rejects.toMatchObject({ message: 'code_execution_failed: HTTP 500' })
  })

  it('marks tool executions unsafe to replay after interruption', () => {
    expect(createCodeTool().replay).toBe('unsafe')
  })
})

describe('code caching', () => {
  it('compiles concurrent identical sources once and sends each input separately', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const loader = trackedLoader()
    const execute = collectingExecutor(loader, crypto.randomUUID())
    const code = 'export default input => input * 2'
    expect(
      await Promise.all([execute({ code, input: 21 }, allow), execute({ code, input: 3 }, allow)]),
    ).toEqual(['42', '6'])
    expect(await execute({ code, input: 5 }, allow)).toBe('10')
    expect(compile).toHaveBeenCalledTimes(1)
    expect(loader.get).toHaveBeenCalledTimes(3)
    expect(new Set(loader.get.mock.calls.map(([id]) => id)).size).toBe(1)
    expect(loader.load).not.toHaveBeenCalled()
  })

  it('normalizes dictionary order, but recompiles when source or aliases change', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const source = {
      code: 'import a from "a"; import b from "b"; export default () => a + b',
      virtualModules: { a: 'export default 1', b: 'export default 2' },
    }
    expect(await executeCode(source, allow)).toBe('3')
    expect(
      await executeCode(
        { ...source, virtualModules: { b: 'export default 2', a: 'export default 1' } },
        allow,
      ),
    ).toBe('3')
    expect(compile).toHaveBeenCalledTimes(1)
    expect(
      await executeCode(
        { ...source, virtualModules: { ...source.virtualModules, a: 'export default 5' } },
        allow,
      ),
    ).toBe('7')
    expect(await executeCode({ ...source, code: 'export default () => 9' }, allow)).toBe('9')
    expect(compile).toHaveBeenCalledTimes(3)
  })

  it('reuses compilation when distinct Unicode aliases are inserted in a different order', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const composed = '\u00e9'
    const decomposed = 'e\u0301'
    const code = `import a from '${composed}'; import b from '${decomposed}'; export default () => a + b`
    const first = { [composed]: 'export default 1', [decomposed]: 'export default 2' }
    const reversed = { [decomposed]: 'export default 2', [composed]: 'export default 1' }
    expect(await executeCode({ code, virtualModules: first }, allow)).toBe('3')
    expect(await executeCode({ code, virtualModules: reversed }, allow)).toBe('3')
    expect(compile).toHaveBeenCalledTimes(1)
  })

  it('keeps Worker identity stable when distinct Unicode modules are inserted in a different order', async () => {
    const entrypoint = { 'index.js': 'export default { fetch() { return Response.json(1) } }' }
    const composed = { '\u00e9.txt': { text: 'first' } }
    const decomposed = { 'e\u0301.txt': { text: 'second' } }
    vi.spyOn(bundler, 'createWorker')
      .mockResolvedValueOnce({
        mainModule: 'index.js',
        modules: { ...entrypoint, ...composed, ...decomposed },
      })
      .mockResolvedValueOnce({
        mainModule: 'index.js',
        modules: { ...entrypoint, ...decomposed, ...composed },
      })
    const loader = trackedLoader()
    const agentId = crypto.randomUUID()
    const source = { code: 'export default () => 1' }
    expect(await collectingExecutor(loader, agentId)(source, allow)).toBe('1')
    expect(await collectingExecutor(loader, agentId)(source, allow)).toBe('1')
    expect(loader.get).toHaveBeenCalledTimes(2)
    expect(loader.get.mock.calls[0]?.[0]).toBe(loader.get.mock.calls[1]?.[0])
  })

  it('checks permissions and cancellation even when compilation is cached', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const loader = trackedLoader()
    const execute = collectingExecutor(loader, crypto.randomUUID())
    const source = { code: 'export default () => 1' }
    await execute(source, allow)
    await expect(
      execute(source, async () => {
        throw new Error('code_disabled')
      }),
    ).rejects.toThrow('code_disabled')
    await expect(execute(source, allow, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    let admissions = 0
    await expect(
      execute(source, async () => {
        if (++admissions === 2) throw new Error('code_disabled')
      }),
    ).rejects.toThrow('code_disabled')
    expect(compile).toHaveBeenCalledTimes(1)
    expect(loader.get).toHaveBeenCalledTimes(1)
  })

  it('uses distinct Worker identities for different agents and shares no globals between them', async () => {
    const loader = trackedLoader()
    const first = collectingExecutor(loader, crypto.randomUUID())
    const second = collectingExecutor(loader, crypto.randomUUID())
    const source = { code: 'let calls = 0; export default () => ++calls' }
    expect(await first(source, allow)).toBe('1')
    expect(await second(source, allow)).toBe('1')
    expect(loader.get.mock.calls[0]?.[0]).not.toBe(loader.get.mock.calls[1]?.[0])
  })

  it('retains only the most recent compilation, but preserves content identities after eviction', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const loader = trackedLoader()
    const execute = collectingExecutor(loader, crypto.randomUUID())
    const first = { code: 'export default () => 1' }
    await execute(first, allow)
    await execute({ code: 'export default () => 2' }, allow)
    await execute(first, allow)
    expect(compile).toHaveBeenCalledTimes(3)
    expect(loader.get.mock.calls[0]?.[0]).toBe(loader.get.mock.calls[2]?.[0])
    expect(loader.get.mock.calls[0]?.[0]).not.toBe(loader.get.mock.calls[1]?.[0])
  })

  it('retries failed compilations instead of caching rejections', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    for (let i = 0; i < 2; i++) {
      await expect(executeCode({ code: 'export default {' }, allow)).rejects.toThrow()
    }
    expect(compile).toHaveBeenCalledTimes(2)
  })

  it('does not let one cancelled caller poison a shared compilation', async () => {
    const original = bundler.createWorker
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const compile = vi.spyOn(bundler, 'createWorker').mockImplementationOnce(async (options) => {
      started.resolve()
      await release.promise
      return original(options)
    })
    const controller = new AbortController()
    const source = { code: 'export default input => input' }
    const rejected = vi.fn()
    const first = executeCode({ ...source, input: 1 }, allow, controller.signal).catch(rejected)
    await started.promise
    const second = executeCode({ ...source, input: 2 }, allow)
    controller.abort()
    try {
      await scheduler.wait(0)
      expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
    } finally {
      release.resolve()
      await first
      await expect(second).resolves.toBe('2')
    }
    expect(compile).toHaveBeenCalledTimes(1)
  })

  it('normalizes dependencies and hashes resolved module bytes, not only version ranges', async () => {
    const compile = vi.spyOn(bundler, 'createWorker')
    const output = (byte: number) => ({
      mainModule: 'index.js',
      modules: {
        'index.js': 'export default { fetch() { return Response.json(1) } }',
        'asset.bin': { data: new Uint8Array([byte]).buffer },
      },
    })
    compile
      .mockResolvedValueOnce(output(1))
      .mockResolvedValueOnce(output(2))
      .mockResolvedValueOnce(output(3))
    const loader = trackedLoader()
    const agentId = crypto.randomUUID()
    const execute = collectingExecutor(loader, agentId)
    const source = { code: 'export default () => 1', dependencies: { a: '^1', b: '^2' } }
    await execute(source, allow)
    await execute({ ...source, dependencies: { b: '^2', a: '^1' } }, allow)
    expect(compile).toHaveBeenCalledTimes(1)
    await execute({ ...source, dependencies: { ...source.dependencies, a: '^3' } }, allow)
    await collectingExecutor(loader, agentId)(source, allow)
    expect(compile).toHaveBeenCalledTimes(3)
    expect(new Set(loader.get.mock.calls.map(([id]) => id)).size).toBe(3)
  })
})

it.skipIf(!inject('codeNpmSmoke'))(
  'resolves an npm dependency through createWorker',
  async () => {
    expect(
      await executeCode(
        {
          code: 'import isNumber from "is-number"; export default input => isNumber(input)',
          dependencies: { 'is-number': '7.0.0' },
          input: 42,
        },
        allow,
      ),
    ).toBe('true')
  },
  180_000,
)

it.skipIf(!inject('codeNpmSmoke'))(
  'makes a PDF whose Japanese text can be read back',
  async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const code = `import { createPdf } from 'pdf-document'
      export default async () => {
        const bytes = await createPdf({
          content: [
            { text: '売上報告書 2026年', bold: true, fontSize: 20 },
            { table: { widths: ['*', 'auto'], body: [['店舗', '売上'], ['駅前店', '168万円']] } },
            '髙橋様、合計は123,456円です。',
            { svg: '<svg viewBox="0 0 90 30"><text x="0" y="20" font-size="12">港店の図</text></svg>' },
          ],
        })
        return { files: [{ filename: 'a.pdf', mediaType: 'application/pdf', bytes }] }
      }`
    await execute({ code }, allow)
    const bytes = store.outputs[0]?.bytes ?? new Uint8Array()
    expect(bytes.byteLength).toBeLessThan(100_000)
    const { text } = await createPdfReader(env.CODE_LOADER, crypto.randomUUID())(bytes, 10_000)
    for (const words of [
      '売上報告書 2026年',
      '168万円',
      '髙橋様、合計は123,456円です。',
      '港店の図',
    ])
      expect(text).toContain(words)
  },
  180_000,
)

it.skipIf(!inject('codeNpmSmoke'))(
  'tightens a PDF to the number of pages asked for, and refuses what cannot fit',
  async () => {
    const store = fileStore()
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
    const code = `import { createPdf } from 'pdf-document'
      export default async ({ rows, pages }) => {
        const definition = { content: [
          { text: 'シフト表', fontSize: 20, margin: [0, 0, 0, 16] },
          { table: { headerRows: 1, widths: [90], body: Array.from({ length: rows }, (_, i) => [String(i + 1) + '日', '佐藤、田中']) } },
        ] }
        const bytes = await createPdf(definition, pages ? { pages } : undefined)
        return { files: [{ filename: 'a.pdf', mediaType: 'application/pdf', bytes }] }
      }`
    const pagesOf = async (input: { rows: number; pages?: number }) => {
      await execute({ code, input }, allow)
      const bytes = store.outputs.at(-1)?.bytes ?? new Uint8Array()
      return (await createPdfReader(env.CODE_LOADER, crypto.randomUUID())(bytes, 10_000)).text
    }
    expect(await pagesOf({ rows: 32 })).toContain('[p. 2]')
    const single = await pagesOf({ rows: 32, pages: 1 })
    expect(single).not.toContain('[p. 2]')
    expect(single).toContain('32日')
    await expect(pagesOf({ rows: 200, pages: 1 })).rejects.toThrow('does not fit on 1 page')
  },
  180_000,
)

it('runs a program that returns from its top level', async () => {
  const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID())
  const code = `import { extname } from 'node:path';
import {
  basename,
} from 'node:path'
const name = basename(input.path)
const ends = [name].map((one) => { return extname(one) })
return { name, ends }`
  expect(await execute({ code, input: { path: '/a/b.txt' } }, allow)).toBe(
    '{"name":"b.txt","ends":[".txt"]}',
  )
})

it('makes a QR code as a picture, even when its import was forgotten', async () => {
  const store = fileStore()
  const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
  const code = `export default () => ({ files: [
    { filename: 'qr.png', mediaType: 'image/png', bytes: createQrCode('https://example.com') },
  ] })`
  await execute({ code }, allow)
  const bytes = store.outputs[0]?.bytes ?? new Uint8Array()
  expect(rasterMime(bytes)).toBe('image/png')
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  expect(view.getUint32(16)).toBe(view.getUint32(20))
  expect(view.getUint32(16)).toBeGreaterThan(700)
})

it('stops before running when a file for making PDFs is not the expected one', async () => {
  vi.spyOn(bundler, 'createWorker').mockResolvedValue({
    mainModule: 'index.js',
    modules: { 'index.js': 'export default { fetch() { return Response.json(1) } }' },
  })
  const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('x'))
  const loader = trackedLoader()
  const execute = collectingExecutor(loader, crypto.randomUUID())
  const code = `import { createPdf } from 'pdf-document'; export default () => 1`
  await expect(execute({ code }, allow)).rejects.toThrow('pdf_document_unavailable')
  expect(loader.get).not.toHaveBeenCalled()
  fetched.mockClear()
  expect(await execute({ code: 'export default () => 1' }, allow)).toBe('1')
  expect(fetched).not.toHaveBeenCalled()
})

describe('results of runs with files', () => {
  const csv = {
    filename: 'sales.csv',
    mediaType: 'text/csv',
    bytes: new TextEncoder().encode('a,1\nb,2'),
  }

  it.each([
    ['a plain object', '({ total: files[0].text.length })', { total: 7 }],
    ['values beside a result', '({ result: 1, difference: 2 })', { result: 1, difference: 2 }],
    ['a number', 'files.length', 1],
    ['nothing', 'undefined', null],
    ['a wrapped value', '({ result: files[0].filename })', 'sales.csv'],
  ])('keeps %s', async (_, expression, result) => {
    const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), fileStore([csv]))
    const output = await execute(
      { code: `export default (input, files) => ${expression}`, files: ['input0'] },
      allow,
    )
    expect(JSON.parse(output)).toEqual({ result, files: [] })
  })
})

it('refuses a text file with a weekday that is not that of the date', async () => {
  const run = async (content: string) =>
    collectingExecutor(
      env.CODE_LOADER,
      crypto.randomUUID(),
      fileStore(),
    )(
      {
        code: `export default (content) => ({ files: [{ filename: 'a.txt', mediaType: 'text/plain', bytes: new TextEncoder().encode(content) }] })`,
        input: content,
        files: [],
      },
      allow,
    )
  await expect(run('2027年1月18日（日）休み')).rejects.toThrow('2027-01-18 is 月, not 日')
  await expect(run('2027/1/18,"日曜"\r\n')).rejects.toThrow('wrong_weekday')
  expect(await run('2027年1月18日（月）、2027-01-19,火\n2027-01-20（日本）')).toContain('a.txt')
})

it('refuses a file that shows a failed calculation, unless the text is about it', async () => {
  const inputs = [
    {
      filename: 'a.txt',
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode('undefined とは'),
    },
  ]
  const run = async (body: string, files: string[] = []) =>
    collectingExecutor(
      env.CODE_LOADER,
      crypto.randomUUID(),
      fileStore(inputs),
    )(
      {
        code: `export default (input, files) => ({ files: [{ filename: 'b.txt', mediaType: 'text/plain', bytes: new TextEncoder().encode(${body}) }] })`,
        files,
      },
      allow,
    )
  await expect(run('`${Number("x")}日 早番`')).rejects.toThrow(
    'failed_value: "b.txt" was not saved. It shows NaN where a value belongs, near "NaN日 早番"',
  )
  await expect(run('`${({}).name}様`')).rejects.toThrow('It shows undefined')
  expect(await run('"JavaScript の NaN とは"')).toContain('b.txt')
  expect(
    await run('files[0].text ?? new TextDecoder().decode(files[0].bytes)', ['input0']),
  ).toContain('b.txt')
  expect(await run('"Nancy, undefinedness"')).toContain('b.txt')
})

it('names the national holidays of Japan', async () => {
  const code = `export default () => ['2027-01-11', '2027-01-12'].map((date) => japaneseHoliday(date) ?? null)`
  for (const line of [
    '',
    `import { japaneseHoliday } from 'japanese-holidays'\n`,
    `const { japaneseHoliday } = await import("japanese-holidays")\n`,
  ])
    expect(JSON.parse(await executeCode({ code: line + code }, allow))).toEqual(['成人の日', null])
})

it('shows the start of the text files made by code, and refuses digits that Excel shortens', async () => {
  const run = async (filename: string, mediaType: string, content: string) =>
    JSON.parse(
      await collectingExecutor(
        env.CODE_LOADER,
        crypto.randomUUID(),
        fileStore(),
      )(
        {
          code: `export default (input) => ({ files: [{ ...input, bytes: new TextEncoder().encode(input.content) }] })`,
          input: { filename, mediaType, content },
          files: [],
        },
        allow,
      ),
    ).written
  const digits = '氏名,電話\r\n青木,"0312345678"\r\n'
  await expect(run('a.csv', 'text/csv', digits)).rejects.toThrow(
    /csv_leading_zero: "a.csv" was not saved.* 0312345678/,
  )
  expect(await run('a.csv', 'text/csv; header=present', digits)).toEqual([
    { filename: 'a.csv', startsWith: digits },
  ])
  expect(await run('b.csv', 'text/csv', '青木,03-1234-5678,0.125,10')).toEqual([
    { filename: 'b.csv', startsWith: '青木,03-1234-5678,0.125,10' },
  ])
  expect((await run('c.txt', 'text/plain', 'あ'.repeat(700)))[0].startsWith).toHaveLength(600)
  expect(await run('d.html', 'text/html', '<p>1</p>')).toBeUndefined()
})

it('marks a CSV file made by code as UTF-8, and leaves another encoding alone', async () => {
  const store = fileStore()
  await collectingExecutor(
    env.CODE_LOADER,
    crypto.randomUUID(),
    store,
  )(
    {
      code: `export default () => ({ files: [
        { filename: 'a.csv', mediaType: 'text/csv', bytes: new TextEncoder().encode('青木,1') },
        { filename: 'b.csv', mediaType: 'text/csv', bytes: new Uint8Array([0x90, 0xc2, 0x96, 0xd8]) },
      ] })`,
      files: [],
    },
    allow,
  )
  const [utf8, shiftJis] = store.write.mock.calls.map(([file]) => file.bytes)
  expect(utf8?.subarray(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]))
  expect(shiftJis).toEqual(new Uint8Array([0x90, 0xc2, 0x96, 0xd8]))
})

it('shows the source around a syntax error in a one-line program', async () => {
  const code = `export default () => { const rows = [f({ cells: [g('備考') }), 2]; return rows }`
  await expect(executeCode({ code }, allow)).rejects.toThrow(
    /code_build_failed\n.*\n {2}line 1: .*g\('備考'\).*<<<HERE>>>/,
  )
})

it('leaves out text that does not fit the budget shared by all input files', async () => {
  const files = ['a.csv', 'b.csv'].map((filename) => ({
    filename,
    mediaType: 'text/csv',
    bytes: new Uint8Array(1),
  }))
  const store = fileStore(files)
  store.text.mockImplementation(async () => 'x'.repeat(MAX_ARTIFACT_BYTES * 0.6))
  const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
  const output = await execute(
    {
      code: 'export default (input, files) => files.map((file) => typeof file.text)',
      files: ['input0', 'input1'],
    },
    allow,
  )
  expect(JSON.parse(output)).toMatchObject({ result: ['string', 'undefined'] })
})

it('saves none of the files when one of them would not open', async () => {
  const store = fileStore()
  store.check.mockImplementation(async (file) => {
    if (file.filename === 'b.docx') throw new TypeError('file_does_not_open')
  })
  const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
  const file = (filename: string) =>
    `{ filename: '${filename}', mediaType: 'text/plain', bytes: new Uint8Array(1) }`
  await expect(
    execute(
      {
        code: `export default () => ({ files: [${file('a.txt')}, ${file('b.docx')}] })`,
        files: [],
      },
      allow,
    ),
  ).rejects.toThrow('file_does_not_open')
  expect(store.write).not.toHaveBeenCalled()
})

it('refuses two output files with one name, which would replace each other in a workspace', async () => {
  const store = fileStore()
  const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
  const file = `{ filename: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array(1) }`
  await expect(
    execute({ code: `export default () => ({ files: [${file}, ${file}] })` }, allow),
  ).rejects.toThrow('Give each output file its own filename')
  expect(store.write).not.toHaveBeenCalled()
})

it('saves returned files even when the call names no input files', async () => {
  const store = fileStore()
  const execute = collectingExecutor(env.CODE_LOADER, crypto.randomUUID(), store)
  const code = `export default () => ({ result: 'made', files: [{ filename: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array([65]) }] })`
  expect(JSON.parse(await execute({ code }, allow))).toMatchObject({
    result: 'made',
    files: [{ filename: 'a.txt' }],
  })
  expect(store.outputs).toHaveLength(1)
  const listing = `export default () => ({ files: ['a.txt'] })`
  expect(JSON.parse(await execute({ code: listing }, allow))).toEqual({ files: ['a.txt'] })
})
