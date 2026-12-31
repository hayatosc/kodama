const files = import.meta.glob<string>(
  [
    '../../../node_modules/pdfjs-dist/cmaps/*.bcmap',
    '!../../../node_modules/pdfjs-dist/cmaps/*UTF8*',
    '!../../../node_modules/pdfjs-dist/cmaps/*UTF32*',
  ],
  { eager: true, query: '?url&inline', import: 'default' },
)

/** The character tables that Chinese, Japanese and Korean files name without including them. */
export const CMAPS = `export default ${JSON.stringify(
  Object.fromEntries(
    Object.entries(files).map(([path, url]) => [
      path.slice(path.lastIndexOf('/') + 1),
      url.slice(url.indexOf(',') + 1),
    ]),
  ),
)}`
