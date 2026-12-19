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
            { type: 'image' },
            { type: 'text', text: 'last' },
          ],
        },
      ),
    ).toMatchObject({ text: ['first', 'last'], unsupportedContent: true, isError: false })
    expect(() => validateMcpResult({}, { content: [{ type: 'text', text: 42 }] })).toThrow(
      'mcp_result_invalid',
    )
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
