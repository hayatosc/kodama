import { deadline } from '../../lib/deadline.ts'
import { sha256Hex } from '../../lib/hash.ts'
import source from './pdf-document.js?raw'

const FETCH_MS = 20_000
const CDN = 'https://cdn.jsdelivr.net/npm'
const FONTS = `${CDN}/@expo-google-fonts/noto-sans-jp@0.4.4`

const ASSETS = [
  {
    module: 'pdfmake.cjs',
    url: `${CDN}/pdfmake@0.3.16/build/pdfmake.min.js`,
    sha256: '28badb36711234eadc7b7e02fbf645de1a33ded496db18fb975fd82d888a35e4',
  },
  {
    module: 'noto-sans-jp-regular.bin',
    url: `${FONTS}/400Regular/NotoSansJP_400Regular.ttf`,
    sha256: '6255ea4692e97ef27330304fb96fd650f9111f868cd585fcf2802d42823930e5',
  },
  {
    module: 'noto-sans-jp-bold.bin',
    url: `${FONTS}/700Bold/NotoSansJP_700Bold.ttf`,
    sha256: '7c03e14d8a03e8f5181dbd130712d51e4ae01ac648cbd59442ae8b16c0951835',
  },
]

export const PDF_DOCUMENT = {
  virtualModules: { 'pdf-document': source },
  externals: ASSETS.map((asset) => `./${asset.module}`),
}

export function usesPdfDocument(code: string): boolean {
  return /['"]pdf-document['"]/.test(code)
}

export async function pdfDocumentModules(
  parent: AbortSignal | undefined,
): Promise<Record<string, WorkerLoaderModule>> {
  using budget = deadline(FETCH_MS, parent)
  const modules = await Promise.all(
    ASSETS.map(async ({ module, url, sha256 }) => {
      const response = await fetch(url, {
        signal: budget.signal,
        cf: { cacheEverything: true, cacheTtl: 31_536_000 },
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`pdf_document_unavailable: HTTP ${response.status}`)
      }
      const data = await response.arrayBuffer()
      if ((await sha256Hex(new Uint8Array(data))) !== sha256)
        throw new Error('pdf_document_unavailable: unexpected content')
      return [
        module,
        module.endsWith('.cjs') ? { cjs: new TextDecoder().decode(data) } : { data },
      ] as const
    }),
  )
  return Object.fromEntries(modules)
}
