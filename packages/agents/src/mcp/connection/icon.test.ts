/** Unit tests for MCP serverInfo.icons raster validation and same-origin fetching. @module */
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { detectRasterIconMime, MCP_ICON_MAX_BYTES, resolveMcpServerIcon } from './icon.ts'

const ENDPOINT = 'https://mcp.linear.app/mcp'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
])

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

afterEach(() => vi.unstubAllGlobals())

describe('detectRasterIconMime', () => {
  it('detects PNG, JPEG, and WebP from magic bytes and rejects SVG/text', () => {
    expect(detectRasterIconMime(PNG_BYTES)).toBe('image/png')
    expect(detectRasterIconMime(JPEG_BYTES)).toBe('image/jpeg')
    expect(detectRasterIconMime(WEBP_BYTES)).toBe('image/webp')
    expect(detectRasterIconMime(new TextEncoder().encode('<svg></svg>'))).toBeNull()
    expect(detectRasterIconMime(new Uint8Array([0x89, 0x50]))).toBeNull()
  })
})

describe('resolveMcpServerIcon', () => {
  it('prefers light/default theme and canonicalizes valid data URI icons without network calls', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const darkPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const resolved = await resolveMcpServerIcon(
      ENDPOINT,
      [
        { src: `data:image/png;base64,${toBase64(darkPng)}`, theme: 'dark' },
        { src: `data:application/octet-stream;base64,${toBase64(WEBP_BYTES)}`, theme: 'light' },
      ],
      AbortSignal.timeout(1000),
    )
    expect(fetcher).not.toHaveBeenCalled()
    expect(resolved).toBe(`data:image/webp;base64,${toBase64(WEBP_BYTES)}`)
  })

  it('rejects SVG, HTML, and spoofed image data URIs', async () => {
    const svgData = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"></svg>')}`
    const spoofedPng = `data:image/png;base64,${btoa('<svg onclick="alert(1)"></svg>')}`
    const resolved = await resolveMcpServerIcon(
      ENDPOINT,
      [{ src: svgData }, { src: spoofedPng }],
      AbortSignal.timeout(1000),
    )
    expect(resolved).toBeNull()
  })

  it('fetches same-origin HTTPS raster icons with redirect:error and rejects cross-origin URLs', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(PNG_BYTES, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    )
    vi.stubGlobal('fetch', fetcher)

    const resolved = await resolveMcpServerIcon(
      ENDPOINT,
      [
        { src: 'https://cdn.other.example/evil.png' },
        { src: 'https://mcp.linear.app/assets/icon.png' },
      ],
      AbortSignal.timeout(1000),
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://mcp.linear.app/assets/icon.png')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'GET',
      redirect: 'error',
    })
    expect(resolved).toBe(`data:image/png;base64,${toBase64(PNG_BYTES)}`)
  })

  it('rejects oversized remote icons cleanly and returns null', async () => {
    const oversized = new Uint8Array(MCP_ICON_MAX_BYTES + 16)
    oversized.set(PNG_BYTES, 0)
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(oversized, { status: 200 }))
    vi.stubGlobal('fetch', fetcher)

    const resolved = await resolveMcpServerIcon(
      ENDPOINT,
      [{ src: 'https://mcp.linear.app/assets/huge.png' }],
      AbortSignal.timeout(1000),
    )
    expect(resolved).toBeNull()
  })
})
