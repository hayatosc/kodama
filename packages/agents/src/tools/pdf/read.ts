import pdfjs from 'unpdf/pdfjs?raw'
import * as v from 'valibot'
import { deadline } from '../../lib/deadline.ts'
import isolate from './isolate.js?raw'

const SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]
const READ_MS = 20_000
export const MAX_PDF_PAGES = 1_000
export const MAX_PAGE_CHARACTERS = 200_000

const PdfTextSchema = v.object({ text: v.string(), complete: v.boolean() })
export type PdfText = v.InferOutput<typeof PdfTextSchema>
export type ReadPdf = (
  bytes: Uint8Array,
  minimumBytes: number,
  signal?: AbortSignal,
) => Promise<PdfText>

export function isPdf(bytes: Uint8Array): boolean {
  return SIGNATURE.every((byte, index) => bytes[index] === byte)
}

export function createPdfReader(loader: Pick<WorkerLoader, 'get'>, agentId: string): ReadPdf {
  return async (bytes, minimumBytes, parent) => {
    using budget = deadline(READ_MS, parent)
    budget.signal.throwIfAborted()
    const query = new URLSearchParams({
      bytes: String(minimumBytes),
      pages: String(MAX_PDF_PAGES),
      characters: String(MAX_PAGE_CHARACTERS),
    })
    try {
      const response = await loader
        .get(`read-pdf:${agentId}`, workerCode)
        .getEntrypoint()
        .fetch(`https://pdf.invalid/?${query.toString()}`, {
          method: 'POST',
          body: new Uint8Array(bytes),
          signal: budget.signal,
        })
      if (response.status === 422) throw new Error('unreadable_pdf')
      const body: unknown = await response.json()
      return v.parse(PdfTextSchema, body)
    } catch (error) {
      parent?.throwIfAborted()
      if (error instanceof Error && error.message === 'unreadable_pdf') throw error
      throw new Error('pdf_timeout', { cause: error })
    }
  }
}

function workerCode(): WorkerLoaderWorkerCode {
  return {
    mainModule: 'isolate.js',
    modules: { 'isolate.js': isolate, 'pdfjs.js': pdfjs },
    compatibilityDate: '2026-10-01',
    compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
    globalOutbound: null,
    env: {},
    limits: { cpuMs: READ_MS },
  }
}
