import * as v from 'valibot'
import { type IsolateLoader, READ_MS, readInIsolate } from '../read-isolate.ts'
import isolate from './isolate.js?raw'
import numberFormat from './number-format.js?raw'

const MAX_INFLATED_BYTES = 48 * 1024 * 1024

const OfficeTextSchema = v.object({
  text: v.string(),
  complete: v.boolean(),
  kind: v.optional(v.picklist(['document', 'workbook', 'slides'])),
})
export type OfficeText = v.InferOutput<typeof OfficeTextSchema>
export type ReadOffice = (
  bytes: Uint8Array,
  minimumBytes: number,
  signal?: AbortSignal,
) => Promise<OfficeText>

const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  signature.every((byte, index) => bytes[index] === byte)

export const isZip = (bytes: Uint8Array) => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])

/** The container of .doc, .xls and .ppt files, and of password-protected .docx, .xlsx and .pptx. */
export const isLegacyOffice = (bytes: Uint8Array) =>
  startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

/** `formatted` gives the numbers of a workbook as its cells show them, instead of their values. */
export function createOfficeReader(
  loader: IsolateLoader,
  agentId: string,
  { formatted = false } = {},
): ReadOffice {
  return async (bytes, minimumBytes, signal) =>
    v.parse(
      OfficeTextSchema,
      await readInIsolate(
        loader,
        `read-office:${agentId}`,
        workerCode,
        'text',
        bytes,
        { bytes: minimumBytes, inflated: MAX_INFLATED_BYTES, formatted: Number(formatted) },
        signal,
      ),
    )
}

function workerCode(): WorkerLoaderWorkerCode {
  return {
    mainModule: 'isolate.js',
    modules: { 'isolate.js': isolate, 'number-format.js': numberFormat },
    compatibilityDate: '2026-10-01',
    compatibilityFlags: ['nodejs_compat'],
    globalOutbound: null,
    env: {},
    limits: { cpuMs: READ_MS },
  }
}
