import pdfmake from './pdfmake.cjs'
import bold from './noto-sans-jp-bold.bin'
import regular from './noto-sans-jp-regular.bin'

pdfmake.addVirtualFileSystem({
  'regular.ttf': { data: new Uint8Array(regular) },
  'bold.ttf': { data: new Uint8Array(bold) },
})
pdfmake.addFonts({
  NotoSansJP: {
    normal: 'regular.ttf',
    bold: 'bold.ttf',
    italics: 'regular.ttf',
    bolditalics: 'bold.ttf',
  },
})

export async function createPdf(definition) {
  const defaultStyle = { font: 'NotoSansJP', fontSize: 11, lineHeight: 1.4 }
  const document = pdfmake.createPdf({
    ...definition,
    defaultStyle: { ...defaultStyle, ...definition.defaultStyle },
  })
  return new Uint8Array(await document.getBuffer())
}
