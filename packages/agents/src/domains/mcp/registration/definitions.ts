import { compile } from '@earendil-works/pi-schema'
import { formats } from '@earendil-works/pi-schema/formats'
import { isRecord } from '../../../shared/record.ts'
import { array, record } from '../../../shared/http/stream.ts'
import { findMcpPreset } from '../presets.ts'

export function declaredMcpAccess(definition: unknown): 'read' | 'write' | 'unknown' {
  if (!isRecord(definition) || !isRecord(definition.annotations)) return 'unknown'
  const { readOnlyHint, destructiveHint } = definition.annotations
  if (readOnlyHint === false || destructiveHint === true) return 'write'
  return readOnlyHint === true && (destructiveHint === undefined || destructiveHint === false)
    ? 'read'
    : 'unknown'
}

export function isReadOnlyMcpTool(
  endpoint: string,
  readOnly: boolean,
  definitionJson: string,
): boolean {
  if (readOnly) return true
  // Only a known preset endpoint can attest to a read-only operation in write-enabled mode.
  if (!findMcpPreset(endpoint)) return false
  return declaredMcpAccess(JSON.parse(definitionJson)) === 'read'
}

const numericBounds = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']
const sizeBounds = ['minLength', 'maxLength', 'minItems', 'maxItems']
const keywords = new Set([
  '$schema',
  '$defs',
  '$ref',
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
  ...numericBounds,
  ...sizeBounds,
])
const types = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

function hasType(schema: Record<string, unknown>, kind: string): boolean {
  return schema.type === kind || (Array.isArray(schema.type) && schema.type.includes(kind))
}

function structuredOutput(schema: Record<string, unknown>, definitions = schema.$defs): boolean {
  if (schema.type !== undefined) return hasType(schema, 'object') || hasType(schema, 'array')
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.slice('#/$defs/'.length)
    if (structuredOutput(record(record(definitions)[name]), definitions)) return true
  }
  return [schema.oneOf, schema.anyOf].some(
    (branches) =>
      Array.isArray(branches) &&
      branches.some((branch) => structuredOutput(record(branch), definitions)),
  )
}

export function inspectMcpSchema(value: unknown): Record<string, unknown> {
  const root = record(value)
  if (JSON.stringify(root).length > 65_536) throw new Error('mcp_schema_limit')
  const definitions = root.$defs === undefined ? {} : record(root.$defs)
  // Count expanded paths, not just unique nodes: a small reference graph can multiply validation work.
  let remaining = 2048
  function inspect(node: unknown, depth: number): void {
    if (depth > 20) throw new Error('mcp_schema_depth')
    if (--remaining < 0) throw new Error('mcp_schema_limit')
    const schema = record(node)
    if (Object.keys(schema).some((key) => !keywords.has(key)))
      throw new Error('mcp_schema_unsupported')
    if (depth > 0 && schema.$defs !== undefined) throw new Error('mcp_schema_unsupported')
    if (schema.$ref !== undefined) {
      const name =
        typeof schema.$ref === 'string' && /^#\/\$defs\/([a-zA-Z0-9_.-]+)$/u.exec(schema.$ref)?.[1]
      if (!name || !Object.hasOwn(definitions, name)) throw new Error('mcp_schema_unsupported')
      inspect(definitions[name], depth + 1)
    }
    if (
      schema.$schema !== undefined &&
      schema.$schema !== 'https://json-schema.org/draft/2020-12/schema'
    )
      throw new Error('mcp_schema_unsupported')
    if (
      schema['x-fastmcp-wrap-result'] !== undefined &&
      typeof schema['x-fastmcp-wrap-result'] !== 'boolean'
    )
      throw new Error('mcp_schema_invalid')
    if (schema.format !== undefined && schema.format !== 'date-time')
      throw new Error('mcp_schema_unsupported')
    for (const key of ['title', 'description', 'x-mcp-header']) {
      const text = schema[key]
      if (text !== undefined && (typeof text !== 'string' || text.length > 8192))
        throw new Error('mcp_schema_invalid')
    }
    if (schema.type !== undefined) {
      const kinds = Array.isArray(schema.type) ? schema.type : [schema.type]
      if (
        !kinds.length ||
        new Set(kinds).size !== kinds.length ||
        kinds.some((kind: unknown) => typeof kind !== 'string' || !types.has(kind))
      )
        throw new Error('mcp_schema_invalid')
    }
    for (const key of numericBounds) {
      const bound = schema[key]
      if (bound !== undefined && (typeof bound !== 'number' || !Number.isFinite(bound)))
        throw new Error('mcp_schema_invalid')
    }
    for (const key of sizeBounds) {
      const bound = schema[key]
      if (
        bound !== undefined &&
        (typeof bound !== 'number' || !Number.isSafeInteger(bound) || bound < 0)
      )
        throw new Error('mcp_schema_invalid')
    }
    if (
      schema.enum !== undefined &&
      (!Array.isArray(schema.enum) || !schema.enum.length || schema.enum.length > 100)
    )
      throw new Error('mcp_schema_invalid')
    if (
      schema.required !== undefined &&
      (!Array.isArray(schema.required) ||
        schema.required.some((key: unknown) => typeof key !== 'string') ||
        new Set(schema.required).size !== schema.required.length)
    )
      throw new Error('mcp_schema_invalid')
    if (schema.properties !== undefined) {
      if (schema.type !== undefined && !hasType(schema, 'object'))
        throw new Error('mcp_schema_invalid')
      for (const child of Object.values(record(schema.properties))) inspect(child, depth + 1)
    }
    if (
      schema.additionalProperties !== undefined &&
      typeof schema.additionalProperties !== 'boolean'
    )
      inspect(schema.additionalProperties, depth + 1)
    if (schema.items !== undefined) {
      if (schema.type !== undefined && !hasType(schema, 'array'))
        throw new Error('mcp_schema_invalid')
      inspect(schema.items, depth + 1)
    }
    if (schema.not !== undefined) inspect(schema.not, depth + 1)
    for (const key of ['anyOf', 'oneOf']) {
      if (schema[key] === undefined) continue
      const branches = array(schema[key])
      if (!branches.length || branches.length > 16) throw new Error('mcp_schema_invalid')
      for (const branch of branches) inspect(branch, depth + 1)
    }
  }
  inspect(root, 0)
  for (const definition of Object.values(definitions)) inspect(definition, 1)
  return root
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

export function validateMcpValue(schema: Record<string, unknown>, value: unknown): void {
  if (!compile(schema, { formats }).check(value)) throw new Error('mcp_value_invalid')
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
      !structuredOutput(inspectMcpSchema(definition.outputSchema))
    )
      throw new Error('mcp_output_not_structured')
  } catch {
    rejection = 'unsupported_definition'
  }
  return { name: definition.name, digest, definition, rejection }
}
