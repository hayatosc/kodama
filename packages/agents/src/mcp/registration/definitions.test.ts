import { describe, expect, it } from 'vite-plus/test'
import { inspectMcpSchema, inspectMcpTool, mcpDigest, validateMcpValue } from './definitions.ts'

const definition = {
  name: 'read',
  description: 'External description, not an instruction.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 3 },
      count: { type: 'integer', minimum: 1, maximum: 3 },
      tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, maxItems: 2 },
    },
    required: ['id'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  annotations: { readOnlyHint: true },
}

describe('MCP definitions', () => {
  it('retains the exact supported schema for both model presentation and runtime validation', async () => {
    const result = await inspectMcpTool(definition)
    expect(result.rejection).toBeNull()
    expect(result.definition).toBe(definition)
    expect(inspectMcpSchema(definition.inputSchema)).toBe(definition.inputSchema)
    expect(() =>
      validateMcpValue(definition.inputSchema, { id: 'x', count: 2, tags: ['a'] }),
    ).not.toThrow()
  })

  it.each([
    {},
    { id: '' },
    { id: 'long' },
    { id: 'x', count: 1.5 },
    { id: 'x', count: 0 },
    { id: 'x', count: 4 },
    { id: 'x', tags: ['other'] },
    { id: 'x', tags: ['a', 'a', 'a'] },
    { id: 'x', additional: true },
  ])('rejects arguments violating the published schema: %j', (value) => {
    expect(() => validateMcpValue(definition.inputSchema, value)).toThrow()
  })

  it.each([
    { type: 'object', $ref: 'https://example.com/schema' },
    { type: 'object', $ref: '#/$defs/local' },
    { type: 'object', $schema: 'unknown' },
    { type: 'object', patternProperties: {} },
    { type: 'object', additionalProperties: { $ref: 'https://example.com/schema' } },
    { type: 'object', $defs: { cycle: { $ref: '#/$defs/cycle' } }, $ref: '#/$defs/cycle' },
    { type: 'array' },
    { type: 'string', minLength: -1 },
    { type: 'object', required: ['id', 'id'] },
  ])('retains unsupported definitions for review without admitting them', async (inputSchema) => {
    const result = await inspectMcpTool({ ...definition, inputSchema })
    expect(result.rejection).toBe('unsupported_definition')
    expect(result.definition.inputSchema).toBe(inputSchema)
  })

  it.each([
    { type: 'object', $ref: '#' },
    { type: 'string' },
    { type: 'array', items: { type: 'invalid' } },
  ])('retains unsupported output schemas without admitting them: %j', async (outputSchema) => {
    const result = await inspectMcpTool({ ...definition, outputSchema })
    expect(result.rejection).toBe('unsupported_definition')
    expect(result.definition.outputSchema).toBe(outputSchema)
  })

  it('validates DeepWiki repository alternatives and the FastMCP output annotation', async () => {
    const repoName = { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }
    const inputSchema = { type: 'object', properties: { repoName }, required: ['repoName'] }
    const outputSchema = {
      type: 'object',
      'x-fastmcp-wrap-result': true,
      properties: { result: { type: 'string' } },
    }
    expect(
      (await inspectMcpTool({ ...definition, inputSchema, outputSchema })).rejection,
    ).toBeNull()
    for (const value of ['owner/repo', ['owner/repo']])
      validateMcpValue(inputSchema, { repoName: value })
    for (const value of [false, [1], {}])
      expect(() => validateMcpValue(inputSchema, { repoName: value })).toThrow('mcp_value_invalid')
    expect(() => validateMcpValue(outputSchema, { result: 1 })).toThrow('mcp_value_invalid')
    const overlapping = inspectMcpSchema({ anyOf: [{ type: 'number' }, { type: 'integer' }] })
    validateMcpValue(overlapping, 1)
    expect(() => validateMcpValue(inspectMcpSchema({ ...repoName, minLength: 1 }), '')).toThrow()
    expect(() => inspectMcpSchema({ anyOf: [{ type: 'string' }, { $ref: '#' }] })).toThrow()
  })

  it('validates GitHub nullable results, header annotations and exclusive object variants', async () => {
    const inputSchema = {
      type: 'object',
      properties: { owner: { type: 'string', 'x-mcp-header': 'owner' } },
    }
    const outputSchema = {
      type: ['null', 'object'],
      oneOf: [
        { type: 'null' },
        { type: 'object', required: ['id'], properties: { id: { type: ['null', 'integer'] } } },
        { type: 'object', required: ['status'], properties: { status: { const: 'pending' } } },
      ],
    }
    expect(
      (await inspectMcpTool({ name: 'add_issue_comment', inputSchema, outputSchema })).rejection,
    ).toBeNull()
    for (const value of [null, { id: 1 }, { id: null }, { status: 'pending' }])
      validateMcpValue(outputSchema, value)
    for (const value of [
      {},
      { id: '1' },
      { id: 1.5 },
      { status: 'wrong' },
      { id: 1, status: 'pending' },
    ])
      expect(() => validateMcpValue(outputSchema, value)).toThrow('mcp_value_invalid')
    expect(() => validateMcpValue(inputSchema, { owner: 1 })).toThrow('mcp_value_invalid')
    expect(() => inspectMcpSchema({ type: ['integer', 'unexpected'] })).toThrow()
    expect(() => inspectMcpSchema({ oneOf: [{ type: 'object' }, { $ref: '#' }] })).toThrow()
  })

  it('supports GitHub object variants with forbidden fields', () => {
    const schema = inspectMcpSchema({
      type: 'object',
      oneOf: [
        { properties: { status: { not: { description: 'Any value.' } } }, required: ['id'] },
        { properties: { id: { not: {} } }, required: ['status'] },
      ],
    })
    validateMcpValue(schema, { id: 1 })
    expect(() => validateMcpValue(schema, { id: 1, status: 'pending' })).toThrow()
  })

  it('validates local definitions, typed maps and arbitrary JSON fields without dereferencing URLs', async () => {
    const outputSchema = {
      type: 'object',
      $defs: {
        entry: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer' }, value: { description: 'Any JSON value' } },
        },
      },
      additionalProperties: { $ref: '#/$defs/entry' },
    }
    expect((await inspectMcpTool({ ...definition, outputSchema })).rejection).toBeNull()
    validateMcpValue(outputSchema, { dynamic: { id: 1, value: [1, null, { nested: true }] } })
    expect(() => validateMcpValue(outputSchema, { dynamic: { id: '1' } })).toThrow(
      'mcp_value_invalid',
    )
    expect(() => validateMcpValue(outputSchema, { dynamic: {} })).toThrow('mcp_value_invalid')
  })

  it('admits structured local references and nested alternatives but not scalar-only references', async () => {
    const $defs = {
      list: { type: 'array', items: { type: 'integer' } },
      scalar: { type: 'string' },
    }
    const ref = { $ref: '#/$defs/list' }
    for (const outputSchema of [
      { $defs, ...ref },
      { $defs, anyOf: [ref, { type: 'null' }] },
    ]) {
      expect((await inspectMcpTool({ ...definition, outputSchema })).rejection).toBeNull()
      validateMcpValue(outputSchema, [1])
      expect(() => validateMcpValue(outputSchema, ['1'])).toThrow('mcp_value_invalid')
    }
    expect(
      (await inspectMcpTool({ ...definition, outputSchema: { $defs, $ref: '#/$defs/scalar' } }))
        .rejection,
    ).toBe('unsupported_definition')
  })

  it('checks JSON own properties and date-time formats without coercion', () => {
    const schema = {
      type: 'object',
      properties: { toString: { type: 'string' }, when: { type: 'string', format: 'date-time' } },
    }
    validateMcpValue(schema, {})
    validateMcpValue(schema, { toString: 'provided', when: '2026-12-19T10:00:00Z' })
    expect(() => validateMcpValue({ ...schema, required: ['toString'] }, {})).toThrow(
      'mcp_value_invalid',
    )
    expect(() => validateMcpValue(schema, { when: 'invalid' })).toThrow('mcp_value_invalid')
  })

  it('bounds expansion of acyclic references', () => {
    const $defs: Record<string, unknown> = { leaf: { type: 'string' } }
    let name = 'leaf'
    for (let index = 0; index < 4; index++) {
      const branch = { $ref: `#/$defs/${name}` }
      name = `level${index}`
      $defs[name] = { anyOf: Array.from({ length: 8 }, () => branch) }
    }
    expect(() => inspectMcpSchema({ $defs, $ref: `#/$defs/${name}` })).toThrow(
      /^mcp_schema_limit$/u,
    )
  })

  it('bounds recursive schema depth', () => {
    let schema: Record<string, unknown> = { type: 'string' }
    for (let i = 0; i < 21; i++) schema = { type: 'array', items: schema }
    expect(() => inspectMcpSchema(schema)).toThrow('mcp_schema_depth')
  })

  it('pins descriptions, schemas and annotations, ignoring only object key ordering', async () => {
    expect(await mcpDigest({ b: 2, a: 1 })).toBe(await mcpDigest({ a: 1, b: 2 }))
    const digest = await mcpDigest(definition)
    for (const changed of [
      { ...definition, description: 'changed' },
      { ...definition, annotations: { readOnlyHint: false } },
      { ...definition, outputSchema: { type: 'string' } },
    ])
      expect(await mcpDigest(changed)).not.toBe(digest)
  })

  it('compares structured enum values structurally and counts Unicode code points', () => {
    expect(() =>
      validateMcpValue({ type: 'object', enum: [{ a: 1, b: 2 }] }, { b: 2, a: 1 }),
    ).not.toThrow()
    expect(() => validateMcpValue({ type: 'string', maxLength: 1 }, '😀')).not.toThrow()
    expect(() => validateMcpValue({ type: 'string', maxLength: 1 }, '😀😀')).toThrow()
  })
})

describe('validateMcpValue failures', () => {
  const nested = {
    type: 'object',
    properties: { filter: { type: 'object' } },
  }
  it.each([[[]], ['text'], [null], [{ filter: [1] }], [{ filter: 'x' }]])(
    'reports a non-object where an object belongs as an invalid value: %j',
    (value) => {
      expect(() => validateMcpValue(nested, value)).toThrow('mcp_value_invalid')
    },
  )
})

it.each([['read'], [null], [[]]])(
  'refuses a catalog entry that is not an object: %j',
  async (value) => {
    await expect(inspectMcpTool(value)).rejects.toThrow(/^mcp_catalog_invalid$/u)
  },
)
