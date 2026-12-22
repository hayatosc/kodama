import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { optimize } from 'svgo'
import type { Plugin } from 'vite-plus'

const PATH_DATA =
  /(["'`])(\s*M\s*-?[\d.][\d.,\s-]*[LHVCSQTAlhvcsqta][\dMLHVCSQTAZmlhvcsqtaz.,\s-]*)\1/g

function optimizeSvg(svg: string): string {
  return optimize(svg, { multipass: true }).data
}

function optimizePathData(source: string): string {
  return source.replace(PATH_DATA, (literal: string, quote: string, data: string) => {
    const { data: svg } = optimize(
      `<svg xmlns="http://www.w3.org/2000/svg"><path d="${data}" stroke="#000" stroke-linecap="round"/></svg>`,
      { plugins: ['convertPathData'] },
    )
    const optimized = / d="([^"]+)"/.exec(svg)?.[1]
    return optimized !== undefined && optimized.length < data.length
      ? `${quote}${optimized}${quote}`
      : literal
  })
}

export function svgo(): Plugin {
  let cacheDir: string
  return {
    name: 'kodama:svgo',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      cacheDir = path.join(config.cacheDir, 'svgo')
    },
    async resolveId(source, importer, options) {
      if (!source.endsWith('.svg')) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved || resolved.external) return resolved
      const optimized = optimizeSvg(await readFile(resolved.id, 'utf8'))
      const directory = path.join(
        cacheDir,
        createHash('sha256').update(optimized).digest('hex').slice(0, 16),
      )
      const output = path.join(directory, path.basename(resolved.id))
      await mkdir(directory, { recursive: true })
      await writeFile(output, optimized)
      return output
    },
    transform: {
      filter: { id: { include: /\.svelte$/, exclude: /node_modules/ } },
      handler: (code) => ({ code: optimizePathData(code), map: null }),
    },
  }
}
