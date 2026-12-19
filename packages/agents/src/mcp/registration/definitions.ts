import { isRecord } from '../../lib/record.ts'
import { array, record } from '../../tools/web/stream.ts'

const keywords = new Set([
  'type',
  'anyOf',
  'oneOf',
  'not',
  'const',
  'format',
  'x-mcp-header',
  'x-fastmcp-wrap-result',
  'description',
  'title',
  'default',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  '$schema',
])
const types = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const bounds = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
]

function hasType(schema: Record<string, unknown>, kind: string): boolean {
  return schema.type === kind || (Array.isArray(schema.type) && schema.type.includes(kind))
}

function objectOutput(schema: Record<string, unknown>): boolean {
  if (schema.type !== undefined) return hasType(schema, 'object')
  return (
    Array.isArray(schema.oneOf) && schema.oneOf.some((branch) => hasType(record(branch), 'object'))
  )
}

export function inspectMcpSchema(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 20) throw new Error('mcp_schema_depth')
  const schema = record(value)
  if (Object.keys(schema).some((key) => !keywords.has(key)))
    throw new Error('mcp_schema_unsupported')
  if (
    schema['x-fastmcp-wrap-result'] !== undefined &&
    typeof schema['x-fastmcp-wrap-result'] !== 'boolean'
  )
    throw new Error('mcp_schema_invalid')
  if (schema['x-mcp-header'] !== undefined && typeof schema['x-mcp-header'] !== 'string')
    throw new Error('mcp_schema_invalid')
  if (schema.format !== undefined && schema.format !== 'date-time')
    throw new Error('mcp_schema_unsupported')
  if (schema.not !== undefined) {
    // GitHub uses `not: { description: 'Any value.' }` to forbid fields in oneOf branches.
    const excluded = record(schema.not)
    if (
      Object.keys(excluded).some((key) => key !== 'description') ||
      (excluded.description !== undefined &&
        (typeof excluded.description !== 'string' || excluded.description.length > 8192)) ||
      Object.keys(schema).length !== 1
    )
      throw new Error('mcp_schema_unsupported')
    return schema
  }
  if (schema.oneOf !== undefined) {
    const branches = array(schema.oneOf)
    if (!branches.length || branches.length > 16) throw new Error('mcp_schema_invalid')
    for (const branch of branches) inspectMcpSchema(branch, depth + 1)
  }
  if (schema.anyOf !== undefined) {
    // Only disjoint types: choose one branch without backtracking over untrusted arrays.
    if (
      Object.keys(schema).some((key) => !['anyOf', 'description', 'title', 'default'].includes(key))
    )
      throw new Error('mcp_schema_unsupported')
    const alternatives = array(schema.anyOf)
    if (!alternatives.length || alternatives.length > types.size)
      throw new Error('mcp_schema_invalid')
    const seen = new Set<string>()
    for (const alternative of alternatives) {
      const { type } = inspectMcpSchema(alternative, depth + 1)
      if (typeof type !== 'string') throw new Error('mcp_schema_unsupported')
      const kind = type === 'integer' ? 'number' : type
      if (seen.has(kind)) throw new Error('mcp_schema_unsupported')
      seen.add(kind)
    }
  } else if (Array.isArray(schema.type)) {
    if (
      !schema.type.length ||
      new Set(schema.type).size !== schema.type.length ||
      schema.type.some((kind: unknown) => typeof kind !== 'string' || !types.has(kind))
    )
      throw new Error('mcp_schema_invalid')
  } else if (schema.type === undefined) {
    if (
      schema.oneOf === undefined &&
      schema.enum === undefined &&
      schema.const === undefined &&
      schema.properties === undefined
    )
      throw new Error('mcp_schema_unsupported')
  } else if (typeof schema.type !== 'string' || !types.has(schema.type))
    throw new Error('mcp_schema_unsupported')
  if (
    schema.$schema !== undefined &&
    schema.$schema !== 'https://json-schema.org/draft/2020-12/schema'
  )
    throw new Error('mcp_schema_unsupported')
  for (const key of ['title', 'description'])
    if (
      schema[key] !== undefined &&
      (typeof schema[key] !== 'string' || schema[key].length > 8_192)
    )
      throw new Error('mcp_schema_invalid')
  for (const key of bounds) {
    const bound = schema[key]
    if (bound !== undefined && (typeof bound !== 'number' || !Number.isFinite(bound)))
      throw new Error('mcp_schema_invalid')
    if (
      bound !== undefined &&
      ['minLength', 'maxLength', 'minItems', 'maxItems'].includes(key) &&
      (typeof bound !== 'number' || !Number.isSafeInteger(bound) || bound < 0)
    )
      throw new Error('mcp_schema_invalid')
  }
  if (
    schema.enum !== undefined &&
    (!Array.isArray(schema.enum) || schema.enum.length === 0 || schema.enum.length > 100)
  )
    throw new Error('mcp_schema_invalid')
  if (schema.properties !== undefined) {
    if (schema.type !== undefined && !hasType(schema, 'object'))
      throw new Error('mcp_schema_invalid')
    for (const child of Object.values(record(schema.properties))) inspectMcpSchema(child, depth + 1)
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      schema.required.some((name: unknown) => typeof name !== 'string') ||
      new Set(schema.required).size !== schema.required.length)
  )
    throw new Error('mcp_schema_invalid')
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
    throw new Error('mcp_schema_unsupported')
  if (hasType(schema, 'array')) inspectMcpSchema(schema.items, depth + 1)
  else if (schema.items !== undefined) throw new Error('mcp_schema_invalid')
  if (JSON.stringify(schema).length > 65_536) throw new Error('mcp_schema_limit')
  return schema
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const object = record(value)
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
    .join(',')}}`
}

export async function mcpDigest(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function validateMcpValue(schema: Record<string, unknown>, value: unknown, depth = 0): void {
  if (depth > 20) throw new Error('mcp_value_invalid')
  const fail = () => {
    throw new Error('mcp_value_invalid')
  }
  if (
    schema.enum !== undefined &&
    !array(schema.enum).some((item) => canonical(item) === canonical(value))
  )
    fail()
  if (
    schema.not !== undefined ||
    (schema.const !== undefined && canonical(schema.const) !== canonical(value))
  )
    fail()
  if (schema.oneOf !== undefined) {
    let matches = 0
    for (const branch of array(schema.oneOf)) {
      try {
        validateMcpValue(record(branch), value, depth + 1)
        matches++
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'mcp_value_invalid') throw error
      }
    }
    if (matches !== 1) fail()
  }
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  if (schema.anyOf !== undefined) {
    for (const choice of array(schema.anyOf)) {
      const branch = record(choice)
      if (branch.type === kind || (kind === 'number' && branch.type === 'integer'))
        return validateMcpValue(branch, value, depth + 1)
    }
    return fail()
  }
  const type =
    kind === 'number' && !hasType(schema, 'number') && hasType(schema, 'integer') ? 'integer' : kind
  if (schema.type !== undefined && !hasType(schema, type)) fail()
  switch (type) {
    case 'object': {
      if (!isRecord(value)) return fail()
      const object = value
      const properties = schema.properties === undefined ? {} : record(schema.properties)
      if (schema.required !== undefined)
        for (const name of array(schema.required))
          if (typeof name !== 'string' || !Object.hasOwn(object, name)) fail()
      for (const [name, item] of Object.entries(object)) {
        if (Object.hasOwn(properties, name))
          validateMcpValue(record(properties[name]), item, depth + 1)
        else if (schema.additionalProperties === false) fail()
      }
      break
    }
    case 'array': {
      if (!Array.isArray(value)) return fail()
      if (typeof schema.minItems === 'number' && value.length < schema.minItems) fail()
      if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) fail()
      if (schema.items !== undefined)
        for (const item of value) validateMcpValue(record(schema.items), item, depth + 1)
      break
    }
    case 'string': {
      if (typeof value !== 'string') return fail()
      const length = Array.from(value).length
      if (typeof schema.minLength === 'number' && length < schema.minLength) fail()
      if (typeof schema.maxLength === 'number' && length > schema.maxLength) fail()
      break
    }
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail()
      if (type === 'integer' && !Number.isInteger(value)) fail()
      if (typeof schema.minimum === 'number' && value < schema.minimum) fail()
      if (typeof schema.maximum === 'number' && value > schema.maximum) fail()
      if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) fail()
      if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) fail()
      break
    case 'boolean':
      if (typeof value !== 'boolean') fail()
      break
    case 'null':
      if (value !== null) fail()
      break
    default:
      fail()
  }
}

export async function inspectMcpTool(value: unknown) {
  if (!isRecord(value)) throw new Error('mcp_catalog_invalid')
  const definition = value
  const digest = await mcpDigest(definition)
  if (typeof definition.name !== 'string' || !definition.name || definition.name.length > 256)
    throw new Error('mcp_catalog_invalid')
  let rejection: string | null = null
  try {
    if (
      definition.description !== undefined &&
      (typeof definition.description !== 'string' || definition.description.length > 8_192)
    )
      throw new Error('mcp_description_invalid')
    if (inspectMcpSchema(definition.inputSchema).type !== 'object')
      throw new Error('mcp_input_not_object')
    if (
      definition.outputSchema !== undefined &&
      !objectOutput(inspectMcpSchema(definition.outputSchema))
    )
      throw new Error('mcp_output_not_object')
  } catch {
    rejection = 'unsupported_definition'
  }
  return { name: definition.name, digest, definition, rejection }
}
