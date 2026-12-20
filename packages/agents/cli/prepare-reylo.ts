import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as v from 'valibot'

const mapperDiagnosticSchema = v.object({
  messageText: v.string(),
  start: v.optional(v.number()),
  length: v.optional(v.number()),
  code: v.optional(v.number()),
})

const mapperResultSchema = v.object({
  text: v.string(),
  diagnostics: v.optional(v.array(mapperDiagnosticSchema)),
  diagnosticDirectives: v.optional(
    v.object({
      unusedExpectDirectiveDiagnostics: v.array(
        v.object({ messageText: v.string(), code: v.optional(v.number()) }),
      ),
      directives: v.array(v.array(v.number())),
    }),
  ),
})

interface MapperHandlers {
  initialize(params: Record<string, unknown>): Promise<unknown>
  openProject(params: { projectHandle: string; configFileName: string }): Promise<unknown>
  transform(params: { projectHandle: string; fileName: string; content: string }): Promise<unknown>
  closeProject(params: { projectHandle: string }): Promise<unknown>
}

function isMapperHandlers(value: unknown): value is MapperHandlers {
  return (
    typeof value === 'object' &&
    value !== null &&
    'initialize' in value &&
    typeof value.initialize === 'function' &&
    'openProject' in value &&
    typeof value.openProject === 'function' &&
    'transform' in value &&
    typeof value.transform === 'function' &&
    'closeProject' in value &&
    typeof value.closeProject === 'function'
  )
}

function listFiles(dir: string, suffix = '.sql'): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full, suffix))
    else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full)
  }
  return out.sort()
}

function loadSchemaStatements(packageRoot: string): { combined: string; hash: string } {
  const sources = [
    ...listFiles(join(packageRoot, 'sql/memory/migrations')),
    ...listFiles(join(packageRoot, 'sql/management/migrations')),
    ...listFiles(join(packageRoot, 'sql/durable-object/migrations')),
    join(packageRoot, 'sql/pi-tables.sql'),
  ]
  const chunks = sources.map((file) => readFileSync(file, 'utf8'))
  const combined = chunks.join('\n;\n')
  const hash = createHash('sha256').update(combined).digest('hex')
  return { combined, hash }
}

function replaceFile(target: string, write: (temporary: string) => void): void {
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    write(temporary)
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function rebuildTypecheckDb(packageRoot: string, reyloDir: string): boolean {
  const dbPath = join(reyloDir, 'typecheck.sqlite')
  const schemaHashPath = join(reyloDir, 'schema.sha256')
  mkdirSync(reyloDir, { recursive: true })
  const { combined, hash } = loadSchemaStatements(packageRoot)
  const existingHash = existsSync(schemaHashPath) ? readFileSync(schemaHashPath, 'utf8') : undefined
  if (existsSync(dbPath) && existingHash === hash) return false

  replaceFile(dbPath, (temporary) => {
    const db = new DatabaseSync(temporary)
    try {
      db.exec(combined)
    } finally {
      db.close()
    }
  })
  replaceFile(schemaHashPath, (temporary) => writeFileSync(temporary, hash))
  return true
}

interface ToolingModule {
  mapperHandlers(): unknown
  releaseConnections?: () => Promise<unknown>
}

function loadReyloTooling(): { handlers: MapperHandlers; release?: () => Promise<unknown> } {
  const req = createRequire(import.meta.url)
  const requireModule: (id: string) => unknown = req
  const toolingPath = join(dirname(req.resolve('reylo/vite')), 'tooling.js')
  const rawModule = requireModule(toolingPath)
  const mod =
    typeof rawModule === 'object' && rawModule !== null && 'default' in rawModule
      ? rawModule.default
      : rawModule
  if (
    typeof mod !== 'object' ||
    mod === null ||
    !('mapperHandlers' in mod) ||
    typeof mod.mapperHandlers !== 'function'
  ) {
    throw new TypeError('Unexpected reylo tooling module shape')
  }
  const { mapperHandlers } = mod
  const releaseConnections =
    'releaseConnections' in mod && typeof mod.releaseConnections === 'function'
      ? mod.releaseConnections
      : undefined
  const typedMod: ToolingModule = {
    mapperHandlers: () => mapperHandlers(),
    ...(releaseConnections
      ? {
          releaseConnections: async () => {
            await releaseConnections()
          },
        }
      : {}),
  }
  const handlers: unknown = typedMod.mapperHandlers()
  if (!isMapperHandlers(handlers)) {
    throw new TypeError('Unexpected reylo mapperHandlers shape')
  }
  return {
    handlers,
    ...(typedMod.releaseConnections ? { release: typedMod.releaseConnections } : {}),
  }
}

export async function prepareReylo(packageRoot: string): Promise<void> {
  const reyloDir = join(packageRoot, '.reylo')
  const typesRoot = join(reyloDir, 'types')
  const schemaChanged = rebuildTypecheckDb(packageRoot, reyloDir)
  const queryFiles = [
    ...listFiles(join(packageRoot, 'src')),
    ...listFiles(join(packageRoot, 'cli')),
  ]
  if (schemaChanged) {
    rmSync(join(reyloDir, 'queries'), { recursive: true, force: true })
  }
  const declarations = new Map<string, string>()

  const { handlers, release } = loadReyloTooling()
  const projectHandle = 'prepare-reylo'
  await handlers.initialize({})
  await handlers.openProject({
    projectHandle,
    configFileName: resolve(packageRoot, 'tsconfig.json'),
  })
  try {
    const errors: string[] = []
    for (const file of queryFiles) {
      const content = readFileSync(file, 'utf8')
      const raw = await handlers.transform({ projectHandle, fileName: file, content })
      const parsed = v.parse(mapperResultSchema, raw)
      for (const diag of parsed.diagnostics ?? []) {
        errors.push(`${relative(packageRoot, file)}: ${diag.messageText}`)
      }
      const directives = parsed.diagnosticDirectives
      if (directives) {
        for (const [start, length, , , policy, index] of directives.directives) {
          const message = directives.unusedExpectDirectiveDiagnostics[index ?? 0]
          if (policy === 1 && message) {
            errors.push(
              `${relative(packageRoot, file)}:${start ?? 0}:${length ?? 0}: ${message.messageText}`,
            )
          }
        }
      }
      const target = join(typesRoot, relative(packageRoot, file).replace(/\.sql$/u, '.d.sql.ts'))
      declarations.set(target, parsed.text)
    }
    if (errors.length > 0) {
      throw new Error(`Reylo SQL errors:\n${errors.join('\n')}`)
    }
  } finally {
    await handlers.closeProject({ projectHandle })
    await release?.()
  }
  for (const [target, text] of declarations) {
    if (existsSync(target) && readFileSync(target, 'utf8') === text) continue
    mkdirSync(dirname(target), { recursive: true })
    replaceFile(target, (temporary) => writeFileSync(temporary, text))
  }
  for (const file of listFiles(typesRoot, '.d.sql.ts')) {
    if (!declarations.has(file)) rmSync(file, { force: true })
  }
}

if (import.meta.main) await prepareReylo(resolve(import.meta.dirname, '..'))
