/** Negotiated structured result shapes and error-result compatibility. @module */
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

  it('requires schema-matching objects for successes, not for remote errors', () => {
    const result = { content: [], structuredContent: { count: 1 } }
    expect(validateMcpResult(definition, result)).toBe(result)
    expect(() => validateMcpResult(definition, { content: [] })).toThrow(/^mcp_result_invalid$/u)
    expect(() => validateMcpResult(definition, { content: [], structuredContent: {} })).toThrow()
    expect(() => validateMcpResult(definition, { content: [], isError: true })).not.toThrow()
    expect(() =>
      validateMcpResult(definition, { content: [], isError: true, structuredContent: {} }),
    ).not.toThrow()
  })
})
