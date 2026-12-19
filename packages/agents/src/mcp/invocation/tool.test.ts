import { describe, expect, it } from 'vite-plus/test'
import { validateMcpResult } from './tool.ts'

const definition = { outputSchema: { type: 'object', required: ['count'] } }

describe('validateMcpResult', () => {
  it.each([null, false, 1, 'text', []].map((value) => ({ value })))(
    'rejects non-object structured content: $value',
    ({ value }) => {
      const result = { content: [], structuredContent: value }
      expect(() => validateMcpResult({}, result)).toThrow(/^mcp_result_invalid$/u)
      expect(() => validateMcpResult(definition, { ...result, isError: true })).toThrow(
        /^mcp_result_invalid$/u,
      )
    },
  )

  it('extracts text and flags unsupported blocks while validating the result', () => {
    expect(
      validateMcpResult(
        {},
        {
          content: [
            { type: 'text', text: 'first' },
            { type: 'resource', resource: { uri: 'repo://src/file', text: 'file body' } },
            { type: 'resource', resource: { uri: 'repo://image', blob: 'AA==' } },
            { type: 'image' },
            { type: 'text', text: 'last' },
          ],
        },
      ),
    ).toMatchObject({
      text: ['first', 'file body', 'last'],
      unsupportedContent: true,
      unsupportedContentTypes: ['resource', 'image'],
      unsupportedContentCount: 2,
      isError: false,
    })
    expect(() => validateMcpResult({}, { content: [{ type: 'text', text: 42 }] })).toThrow(
      'mcp_result_invalid',
    )
  })

  it('preserves resource links as data without including server metadata', () => {
    const link = { type: 'resource_link', name: 'source.ts', uri: 'repo://fixture/source.ts' }
    const result = validateMcpResult({}, { content: [{ ...link, _meta: { private: true } }] })
    expect(result).toMatchObject({ text: [JSON.stringify(link)], unsupportedContent: false })
    expect(() => validateMcpResult({}, { content: [{ ...link, uri: null }] })).toThrow(
      'mcp_result_invalid',
    )
  })

  it('accepts empty resource text and rejects malformed embedded resources', () => {
    const read = (resource: unknown) =>
      validateMcpResult({}, { content: [{ type: 'resource', resource }] })
    const uri = 'repo://fixture/empty'
    expect(read({ uri, text: '' })).toMatchObject({ text: [''], unsupportedContent: false })
    for (const resource of [
      null,
      { text: 'no URI' },
      { uri, text: 1 },
      { uri, text: '', blob: '' },
    ])
      expect(() => read(resource)).toThrow('mcp_result_invalid')
  })

  it('checks strings and explicit null against declared alternatives, without accepting absent results', () => {
    const definition = {
      outputSchema: {
        anyOf: [{ type: 'object' }, { type: 'string', minLength: 1 }, { type: 'null' }],
      },
    }
    for (const structuredContent of ['ok', null])
      expect(
        validateMcpResult(definition, { content: [], structuredContent }).structuredContent,
      ).toBe(structuredContent)
    expect(() => validateMcpResult(definition, { content: [], structuredContent: '' })).toThrow(
      'mcp_value_invalid',
    )
    expect(() => validateMcpResult(definition, { content: [] })).toThrow('mcp_result_invalid')
  })

  it('accepts nullable arrays only when the declared output schema validates every item', () => {
    const schema = { outputSchema: { type: ['array', 'null'], items: { type: 'integer' } } }
    for (const structuredContent of [null, [], [1, 2]]) {
      const result = { content: [], structuredContent }
      expect(validateMcpResult(schema, result).structuredContent).toBe(structuredContent)
    }
    for (const structuredContent of [{}, [1, 'two'], [false]])
      expect(() => validateMcpResult(schema, { content: [], structuredContent })).toThrow(
        'mcp_value_invalid',
      )
  })

  it('checks all array alternatives and mutually exclusive properties', () => {
    const schema = {
      outputSchema: {
        type: 'array',
        anyOf: [
          {
            type: ['array', 'null'],
            items: { type: 'object', required: ['sha'], not: { required: ['filename'] } },
          },
          {
            type: ['array', 'null'],
            items: { type: 'object', required: ['filename'], not: { required: ['sha'] } },
          },
        ],
      },
    }
    const result = { content: [], structuredContent: [{ filename: 'README.md' }] }
    expect(validateMcpResult(schema, result).structuredContent).toBe(result.structuredContent)
    for (const structuredContent of [
      null,
      [{ sha: 'a' }, { filename: 'b' }],
      [{ sha: 'a', filename: 'b' }],
    ])
      expect(() => validateMcpResult(schema, { content: [], structuredContent })).toThrow(
        'mcp_value_invalid',
      )
  })

  it('requires schema-matching objects for successes, not for remote errors', () => {
    const result = { content: [], structuredContent: { count: 1 } }
    expect(validateMcpResult(definition, result).structuredContent).toBe(result.structuredContent)
    expect(() => validateMcpResult(definition, { content: [] })).toThrow(/^mcp_result_invalid$/u)
    expect(() => validateMcpResult(definition, { content: [], structuredContent: {} })).toThrow()
    expect(() => validateMcpResult(definition, { content: [], isError: true })).not.toThrow()
    expect(() =>
      validateMcpResult(definition, { content: [], isError: true, structuredContent: {} }),
    ).not.toThrow()
  })
})
