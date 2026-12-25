import unpdf from 'unpdf?raw'
import pdfjs from 'unpdf/pdfjs?raw'
import * as v from 'valibot'
import { deadline } from '../../lib/deadline.ts'
import decoders from '../../../node_modules/unpdf/dist/pdfjs-decoders-workerd.mjs?raw'
import jbig2 from '../../../node_modules/unpdf/dist/pdfjs-jbig2_nowasm_fallback.mjs?raw'
import decoderLoader from '../../../node_modules/unpdf/dist/pdfjs-loader.mjs?raw'
import openjpeg from '../../../node_modules/unpdf/dist/pdfjs-openjpeg_nowasm_fallback.mjs?raw'
import isolate from './isolate.js?raw'

const SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]
const READ_MS = 20_000
export const MAX_PDF_PAGES = 1_000
export const MAX_PAGE_CHARACTERS = 200_000
export const MAX_SCANS = 8
const MAX_UNREAD_PAGES = 20
const MAX_SCAN_BYTES = 4 * 1024 * 1024
const SCAN_SIDE = 2_000
const MAX_IMAGE_PIXELS = 12_000_000

const PdfTextSchema = v.object({ text: v.string(), complete: v.boolean() })
export type PdfText = v.InferOutput<typeof PdfTextSchema>
const PdfScansSchema = v.object({
  scans: v.array(v.object({ page: v.number(), png: v.string() })),
  unread: v.array(v.number()),
  complete: v.boolean(),
})
export type PdfScans = v.InferOutput<typeof PdfScansSchema>
export type ReadScans = (bytes: Uint8Array, signal?: AbortSignal) => Promise<PdfScans>
export type ReadPdf = (
  bytes: Uint8Array,
  minimumBytes: number,
  signal?: AbortSignal,
) => Promise<PdfText>

export function isPdf(bytes: Uint8Array): boolean {
  return SIGNATURE.every((byte, index) => bytes[index] === byte)
}

type IsolateLoader = Pick<WorkerLoader, 'get'>

export function createPdfReader(loader: IsolateLoader, agentId: string): ReadPdf {
  return async (bytes, minimumBytes, parent) =>
    v.parse(
      PdfTextSchema,
      await inIsolate(loader, agentId, 'text', bytes, parent, {
        bytes: minimumBytes,
        pages: MAX_PDF_PAGES,
        characters: MAX_PAGE_CHARACTERS,
      }),
    )
}

export function createScanReader(loader: IsolateLoader, agentId: string): ReadScans {
  return async (bytes, parent) =>
    v.parse(
      PdfScansSchema,
      await inIsolate(loader, agentId, 'scans', bytes, parent, {
        bytes: MAX_SCAN_BYTES,
        pages: MAX_PDF_PAGES,
        characters: MAX_PAGE_CHARACTERS,
        scans: MAX_SCANS,
        unread: MAX_UNREAD_PAGES,
        side: SCAN_SIDE,
        pixels: MAX_IMAGE_PIXELS,
      }),
    )
}

async function inIsolate(
  loader: IsolateLoader,
  agentId: string,
  operation: 'text' | 'scans',
  bytes: Uint8Array,
  parent: AbortSignal | undefined,
  limits: Record<string, number>,
): Promise<unknown> {
  using budget = deadline(READ_MS, parent)
  budget.signal.throwIfAborted()
  const query = new URLSearchParams(
    Object.entries(limits).map(([name, limit]) => [name, String(limit)]),
  )
  try {
    const response = await loader
      .get(`read-pdf:${agentId}`, workerCode)
      .getEntrypoint()
      .fetch(`https://pdf.invalid/${operation}?${query.toString()}`, {
        method: 'POST',
        body: new Uint8Array(bytes),
        signal: budget.signal,
      })
    if (response.status === 422) throw new Error('unreadable_pdf')
    if (!response.ok) throw new Error(`pdf_isolate_failed: HTTP ${response.status}`)
    return await response.json()
  } catch (error) {
    parent?.throwIfAborted()
    if (error instanceof Error && error.message === 'unreadable_pdf') throw error
    throw new Error('pdf_timeout', { cause: error })
  }
}

function workerCode(): WorkerLoaderWorkerCode {
  return {
    mainModule: 'isolate.js',
    modules: {
      'isolate.js': isolate,
      'pdfjs.js': pdfjs,
      'unpdf.js': unpdf,
      'pdfjs-decoders-workerd.mjs': { js: decoders },
      'pdfjs-loader.mjs': { js: decoderLoader },
      'pdfjs-jbig2_nowasm_fallback.mjs': { js: jbig2 },
      'pdfjs-openjpeg_nowasm_fallback.mjs': { js: openjpeg },
    },
    compatibilityDate: '2026-10-01',
    compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
    globalOutbound: null,
    env: {},
    limits: { cpuMs: READ_MS },
  }
}
