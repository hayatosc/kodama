export function preview(text: string, limit = 100): string {
  let fence = ''
  let containsCode = false
  let heading = ''
  for (const row of text.trim().slice(0, 512).split('\n')) {
    const line = row.trim()
    if (fence) {
      if (line.startsWith(fence)) fence = ''
      continue
    }
    const marker = /^(`{3,}|~{3,})/u.exec(line)?.[1]
    if (marker) {
      fence = marker
      containsCode = true
      continue
    }
    if (!line || /^(?:-{3,}|_{3,}|\*{3,}|\|[-:| ]+\|)$/u.test(line)) continue
    const plain = line
      .replace(/^#{1,6}\s+|^[-*+] (?:\[[ xX]\] )?|^>+\s*/u, '')
      .replace(/!?\[([^[\]]*)\]\([^)]+\)/gu, '$1')
      .replace(/^\|(.+)\|$/u, (_row, cells: string) =>
        cells
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(' '),
      )
      .replaceAll('**', '')
      .replaceAll('`', '')
      .trim()
    if (!plain) continue
    if (/^#{1,6}\s/u.test(line)) {
      heading ||= plain
      continue
    }
    return shortened(plain, limit)
  }
  return heading ? shortened(heading, limit) : containsCode ? 'コード' : ''
}

function shortened(text: string, limit: number): string {
  const characters = Array.from(text)
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('')}…` : text
}
