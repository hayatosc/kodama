import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, it, expect } from 'vite-plus/test'
import { prepareReylo } from './prepare-reylo.ts'

let root: string
let declaration: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kodama-reylo-'))
  declaration = join(root, '.reylo/types/src/read.d.sql.ts')
  mkdirSync(join(root, 'sql'))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'tsconfig.json'), '{}')
  writeFileSync(join(root, 'package.json'), '{}')
  writeFileSync(join(root, '.reylo.yaml'), 'direct_url: file:./.reylo/typecheck.sqlite\n')
  writeFileSync(join(root, 'sql/pi-tables.sql'), 'CREATE TABLE notes (name TEXT NOT NULL);')
  writeFileSync(join(root, 'src/read.sql'), 'SELECT name FROM notes;')
  return () => rmSync(root, { recursive: true, force: true })
})

it('keeps unchanged declarations in place for concurrent readers and removes obsolete queries', async () => {
  const obsolete = join(root, 'src/old.sql')
  const oldType = join(root, '.reylo/types/src/old.d.sql.ts')
  writeFileSync(obsolete, 'SELECT name AS oldName FROM notes;')
  await prepareReylo(root)
  expect(readFileSync(declaration, 'utf8')).toContain('name: string')
  expect(existsSync(oldType)).toBe(true)
  utimesSync(declaration, 1, 1)
  rmSync(obsolete)
  await prepareReylo(root)
  expect(existsSync(oldType)).toBe(false)
  expect(statSync(declaration).mtimeMs).toBe(1000)
})

it('publishes new types only after every query has passed SQL validation', async () => {
  await prepareReylo(root)
  const previous = readFileSync(declaration, 'utf8')
  writeFileSync(join(root, 'src/read.sql'), 'SELECT name AS label FROM notes;')
  writeFileSync(join(root, 'src/wrong.sql'), 'SELECT missing FROM notes;')
  await expect(prepareReylo(root)).rejects.toThrow(/missing/u)
  expect(readFileSync(declaration, 'utf8')).toBe(previous)
  rmSync(join(root, 'src/wrong.sql'))
  await prepareReylo(root)
  expect(readFileSync(declaration, 'utf8')).toContain('label: string')
})

it('preserves the typecheck database if a schema change fails', async () => {
  await prepareReylo(root)
  writeFileSync(join(root, 'sql/pi-tables.sql'), 'CREATE TABLE invalid (')
  await expect(prepareReylo(root)).rejects.toThrow()
  const db = new DatabaseSync(join(root, '.reylo/typecheck.sqlite'), { readOnly: true })
  try {
    expect(db.prepare('SELECT name FROM notes').all()).toEqual([])
  } finally {
    db.close()
  }
})
